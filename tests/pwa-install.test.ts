import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import manifest from "../app/manifest";
import {
  isMigrationPage,
  isNoticeDismissed,
  NEW_APP_URL,
} from "../lib/pwa-migration";

const legacy = "https://refill-spot.vercel.app";
const current = "https://refill.doranbox.com";

test("existing installations keep the same root identity on both origins", () => {
  const app = manifest();
  for (const origin of [legacy, current]) {
    const url = origin + "/manifest.webmanifest";
    assert.equal(new URL(app.start_url!, url).href, origin + "/");
    assert.equal(new URL(app.id!, url).href, origin + "/");
    assert.equal(new URL(app.scope!, url).href, origin + "/");
  }
  assert.equal(app.display, "standalone");
  assert.equal(app.orientation, "portrait-primary");
});

test("PWA icons have real PNGs matching their purpose and declared dimensions", () => {
  const icons = manifest().icons!;
  for (const [side, purpose] of [
    [192, "any"],
    [512, "any"],
    [512, "maskable"],
  ] as const) {
    const icon = icons.find(
      (i) => i.sizes === `${side}x${side}` && i.purpose === purpose,
    );
    assert.ok(icon);
    assert.equal(icon.type, "image/png");
    const bytes = readFileSync("public" + icon.src);
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(bytes.readUInt32BE(16), side);
    assert.equal(bytes.readUInt32BE(20), side);
  }
  assert.ok(icons.some((i) => i.src === "/apple-icon"));
  assert.ok(icons.some((i) => i.src === "/icon"));
});

test("distinct mobile and desktop screenshots replace the placeholder", () => {
  const shots = manifest().screenshots!;
  assert.deepEqual(
    new Set(shots.map((item) => item.form_factor)),
    new Set(["narrow", "wide"]),
  );
  assert.equal(new Set(shots.map((item) => item.src)).size, shots.length);
  for (const shot of shots) {
    assert.match(shot.src, /^\/pwa\/screenshots\//);
    assert.equal(shot.type, "image/jpeg");
    assert.ok(shot.label?.trim());
    const jpeg = readFileSync("public" + shot.src);
    assert.equal(jpeg.readUInt16BE(0), 0xffd8);
    assert.equal(jpeg.readUInt16BE(jpeg.length - 2), 0xffd9);
    const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
    assert.ok(frame > 0);
    const width = jpeg.readUInt16BE(frame + 7);
    const height = jpeg.readUInt16BE(frame + 5);
    assert.equal(shot.sizes, `${width}x${height}`);
    assert.equal(width > height, shot.form_factor === "wide");
  }
});

function eligible(url: string) {
  const { origin, pathname, searchParams, hash } = new URL(url);
  return isMigrationPage(origin, pathname, searchParams, hash);
}

test("only the old home and map are eligible and the destination has no visitor data", () => {
  assert.ok(eligible(legacy + "/"));
  assert.ok(eligible(legacy + "/map?lat=37&lng=127&categories=1&q=test"));
  assert.equal(NEW_APP_URL, current + "/");
  for (const url of [
    current,
    current + "/map",
    "http://refill-spot.vercel.app",
    legacy + ".example.org",
    "http://localhost:3100/",
  ]) {
    assert.equal(eligible(url), false, url);
  }
});

test("auth, private pages, unknown params, and fragments never show a migration prompt", () => {
  for (const path of [
    "/login",
    "/auth/callback",
    "/forgot-password",
    "/reset-password",
    "/favorites",
    "/admin",
    "/store/12",
    "/offline",
    "/?code=test",
    "/map?returnUrl=/login",
    "/#access_token=test",
    "/map?next=/reset-password",
  ]) {
    assert.equal(eligible(legacy + path), false, path);
  }
});

test("the toast viewport uses the notice's bottom edge as its positioning origin", () => {
  const toaster = readFileSync("components/ui/toaster.tsx", "utf8");
  const css = readFileSync(
    "components/pwa-migration-notice.module.css",
    "utf8",
  );
  assert.match(
    toaster,
    /data-toast-anchor>[\s\S]*<ToastViewport data-toast-viewport/,
  );
  assert.match(css, /\.notice ~ :global\(main\)\s*\{[^}]*order:\s*1/);
  assert.match(
    css,
    /\.notice ~ \[data-toast-anchor\]\s*\{[^}]*position:\s*relative/,
  );
  assert.match(css, /\[data-toast-viewport\]\s*\{[^}]*position:\s*absolute/);
});

test("map controls can fit the short map left by a banner and search filters", () => {
  const page = readFileSync("app/map/page.tsx", "utf8");
  const map = readFileSync("components/kakao-map.tsx", "utf8");
  const css = readFileSync("app/globals.css", "utf8");
  assert.match(page, /className="map-surface [^"]*"[^>]*>\s*<KakaoMap/);
  assert.match(map, /className="map-controls /);
  assert.match(
    css,
    /\.map-surface\s*\{[^}]*container:\s*store-map\s*\/\s*size/,
  );
  assert.match(
    css,
    /@container store-map \(max-height: [^)]+\)\s*\{\s*\.map-surface \.map-controls\s*\{[^}]*flex-row/,
  );
});

test("short landscape maps leave a full row for search and the account button", () => {
  const header = readFileSync("components/header/mobile-header.tsx", "utf8");
  const css = readFileSync("app/globals.css", "utf8");
  assert.match(header, /className="mobile-header-search /);
  assert.match(css, /\.map-page \.mobile-header\s*\{[^}]*padding-right: 5rem/);
  assert.match(
    css,
    /\.map-page \.mobile-header-search\s*\{[^}]*grid-column: auto/,
  );
});

test("legacy map search links allow the notice without forwarding visitor data", () => {
  for (const path of ["/", "/map"]) {
    const query = "?search=스시&lat=37.5&lng=127&q=리필";
    assert.ok(eligible(legacy + path + query));
    assert.equal(eligible(current + path + query), false);
    for (const extra of ["&code=test", "&unknown=1", "#access_token=test"]) {
      assert.equal(eligible(legacy + path + query + extra), false);
    }
  }
  assert.equal(eligible(legacy + "/search?search=스시"), false);
  assert.equal(NEW_APP_URL, current + "/");
});

test("dismissal lasts seven days and ignores invalid or future timestamps", () => {
  const now = Date.UTC(2026, 11, 30);
  const week = 7 * 86400000;
  assert.equal(isNoticeDismissed(String(now), now), true);
  assert.equal(isNoticeDismissed(String(now - week + 1), now), true);
  assert.equal(isNoticeDismissed(String(now - week), now), false);
  for (const value of [null, "", "invalid", "Infinity", String(now + 1)]) {
    assert.equal(isNoticeDismissed(value, now), false);
  }
});
