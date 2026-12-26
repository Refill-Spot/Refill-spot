// Read-only: compares stored prices of officially registered branches with their
// official pages. It never writes the database; a person applies any change.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  officialRegistrationPages,
} = require("../lib/official-registration-source.cjs");

const DAY_MS = 24 * 60 * 60 * 1000;
const NOTICE_DAYS = 7;
const seoulDay = (time) =>
  new Date(time + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

function pagePrices(text) {
  const prices = [...text.matchAll(/(?<![\d,.])\d{1,3}(?:,\d{3})+(?![\d,])/g)]
    .map((match) => Number(match[0].replace(/,/g, "")))
    .filter((price) => price >= 5000 && price <= 500000);
  return [...new Set(prices)].sort((left, right) => left - right);
}

// `missing`: a current or upcoming stored price left the page.
// `added`: the page shows a price that was absent when it was last reviewed.
function comparePrices(items, prices, reviewed, now) {
  const today = seoulDay(now);
  const notice = seoulDay(now + NOTICE_DAYS * DAY_MS);
  const stored = items
    .filter((item) => !item.tariff?.until || item.tariff.until >= today)
    .map((item) => item.price_numeric);
  const dated = items.filter((item) => item.tariff);
  const tariffEnding =
    dated.length > 0 &&
    !dated.some(
      ({ tariff }) =>
        tariff.from <= notice && (!tariff.until || tariff.until >= notice),
    );
  if (prices.length === 0) {
    return { status: "unreadable", missing: [], added: [], tariffEnding };
  }
  const missing = [...new Set(stored)].filter((p) => !prices.includes(p));
  const added = prices.filter((p) => !(reviewed ?? prices).includes(p));
  const changed = missing.length > 0 || added.length > 0 || tariffEnding;
  return { status: changed ? "review" : "ok", missing, added, tariffEnding };
}

// Seasonal prices can live on a page of their own.
function priceUrls(items, registeredUrl, now) {
  const urls = items
    .filter(
      ({ tariff }) =>
        tariff && (!tariff.until || tariff.until >= seoulDay(now)),
    )
    .map((item) => item.tariff.sourceUrl);
  return urls.length ? [...new Set(urls)] : [registeredUrl];
}

function readPages(urls) {
  const code = `const task=await createTaskSpace("refill-official-prices-"+Date.now());
try{const page=task.page("p1");
for(const url of ${JSON.stringify(urls)}){let text="";
try{await page.goto(url,{timeout:60000});
for(let i=0;i<8&&!/\\d,\\d{3}/.test(text);i++){await page.waitForTimeout(2500);
text=await page.evaluate(()=>{const body=document.body.cloneNode(true);body.querySelectorAll("script,style").forEach(e=>e.remove());const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);const parts=[];while(walker.nextNode())parts.push(walker.currentNode.data);return parts.join(" ").replace(/\\s+/g," ");});}
}catch{}
console.log("OFFICIAL_PAGE:"+JSON.stringify({url,prices:(text.match(/[\\d,.]*\\d,\\d{3}[\\d,]*/g)||[]).join(" ")}));}
}finally{await task.finish({keep:[]});}`;
  const child = spawnSync("ego-browser", ["nodejs"], {
    input: code,
    encoding: "utf8",
    timeout: 20 * 60 * 1000,
    maxBuffer: 5000000,
    windowsHide: true,
  });
  // ego-browser prints console.log to stderr, so read both streams.
  const pages = new Map();
  for (const line of `${child.stdout}\n${child.stderr}`.split("\n")) {
    if (line.startsWith("OFFICIAL_PAGE:")) {
      const page = JSON.parse(line.slice("OFFICIAL_PAGE:".length));
      pages.set(page.url, pagePrices(page.prices));
    }
  }
  return pages;
}

async function main(argv) {
  const accepted = argv
    .filter((arg) => arg.startsWith("--accept="))
    .flatMap((arg) => arg.slice("--accept=".length).split(",").map(Number));
  if (argv.some((arg) => !/^--accept=\d+(,\d+)*$/.test(arg))) {
    throw Error("Usage: check-official-prices.cjs [--accept=<storeId>,...]");
  }
  process.loadEnvFile(".env");
  const { createClient } = require("@supabase/supabase-js");
  // The anonymous key returns published stores only.
  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false } },
  );
  const pages = new Map(officialRegistrationPages());
  const { data, error } = await db
    .from("stores")
    .select("id,name,refill_items")
    .in("name", [...pages.keys()])
    .order("id");
  if (error || !data.length) throw Error("stores-unavailable");

  const folder = path.join("logs", "official-prices");
  const output = path.join(folder, "last-run.json");
  const previous = fs.existsSync(output)
    ? JSON.parse(fs.readFileSync(output, "utf8")).stores
    : [];
  const now = Date.now();
  const urlsOf = (store) =>
    priceUrls(store.refill_items, pages.get(store.name), now);
  const seen = readPages([...new Set(data.flatMap(urlsOf))]);
  const stores = data.map((store) => {
    const urls = urlsOf(store);
    // One unread page would make its prices look removed.
    const prices = urls.every((url) => seen.get(url)?.length)
      ? [...new Set(urls.flatMap((url) => seen.get(url)))]
      : [];
    const reviewed = accepted.includes(store.id)
      ? undefined
      : previous.find((entry) => entry.storeId === store.id)?.reviewedPrices;
    return {
      storeId: store.id,
      name: store.name,
      urls,
      ...comparePrices(store.refill_items, prices, reviewed, now),
      // Kept until --accept, so an unhandled change is reported every day.
      reviewedPrices: reviewed ?? (prices.length ? prices : undefined),
    };
  });
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    output,
    `${JSON.stringify({ finishedAt: new Date().toISOString(), stores }, null, 2)}\n`,
  );
  for (const { storeId, name, status, ...rest } of stores) {
    if (status !== "ok") {
      const { missing, added, tariffEnding } = rest;
      console.log(
        JSON.stringify({ storeId, name, status, missing, added, tariffEnding }),
      );
    }
  }
  const ok = stores.filter((store) => store.status === "ok").length;
  console.log(`official-prices: ${ok}/${stores.length} ok (${output})`);
}

module.exports = { comparePrices, pagePrices, priceUrls };
if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`official-prices failed: ${error.message}`);
    process.exitCode = 1;
  });
}
