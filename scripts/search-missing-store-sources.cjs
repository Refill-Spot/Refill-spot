const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const input = process.argv[2] || "logs/missing-source-recovery-input.json";
const output = process.argv[3] || "logs/missing-source-recovery-search.json";
if (
  require("node:path").resolve(input) === require("node:path").resolve(output)
)
  throw Error("Input/output must differ");
const rows = JSON.parse(fs.readFileSync(input, "utf8"));
const results = fs.existsSync(output)
  ? JSON.parse(fs.readFileSync(output, "utf8")).records
  : [];
for (const row of rows) {
  if (results.some((x) => x.storeId === row.storeId && x.status === "ok"))
    continue;
  const query = "서울 " + row.name;
  const url =
    "https://www.diningcode.com/list.dc?query=" + encodeURIComponent(query);
  // With no match the site lists nationwide favourites instead; those are not candidates.
  const code = `let task;try{task=await createTaskSpace("refill-spot-recovery-"+Date.now()+"-"+Math.random().toString(36).slice(2,8));const p=task.page("p1");await p.goto(${JSON.stringify(url)});console.log(await p.url(),await p.title());await p.snapshot();console.log('RECOVERY_RESULT:'+JSON.stringify(await p.evaluate(()=>{if(/captcha|access denied|접근 차단|자동 입력 방지/i.test(document.title+' '+document.body.innerText))return {status:'blocked',candidates:[]};if(document.title.startsWith('전국 맛집'))return {status:'ok',candidates:[]};const candidates=Array.from(document.querySelectorAll('h2 a.PoiLink')).filter(a=>a.href.startsWith('https://www.diningcode.com/profile.php?rid=')).slice(0,10).map(a=>({name:a.innerText.replace(/^\\s*\\d+\\.\\s*/,'').trim(),address:a.closest('.Info')?.innerText.match(/주소\\s+([^\\n]+)/)?.[1]??null,url:a.href,sourceId:new URL(a.href).searchParams.get('rid')}));return {status:candidates.length?'ok':'unreadable',candidates};})));}finally{if(task){try{await task.finish({keep:[]});}catch{}}}`;
  const child = spawnSync("ego-browser", ["nodejs"], {
    input: code,
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 2000000,
  });
  // ego-browser prints console.log to stderr, so read both streams.
  const raw =
    !child.error && child.status === 0
      ? `${child.stdout}\n${child.stderr}`
      : "";
  const marker = raw.split("\n").find((x) => x.startsWith("RECOVERY_RESULT:"));
  const data = marker
    ? JSON.parse(marker.slice("RECOVERY_RESULT:".length))
    : { status: "browser_error", candidates: [] };
  const old = results.findIndex((x) => x.storeId === row.storeId);
  if (old >= 0) results.splice(old, 1);
  results.push({
    storeId: row.storeId,
    query,
    observedAt: new Date().toISOString(),
    ...data,
    identityVerified: false,
  });
  fs.writeFileSync(output, JSON.stringify({ records: results }, null, 2));
  console.log(
    JSON.stringify({
      storeId: row.storeId,
      status: data.status,
      candidates: data.candidates.length,
      processed: results.length,
    }),
  );
  if (data.status === "blocked") break;
}
