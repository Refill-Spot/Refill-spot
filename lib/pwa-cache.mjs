/** @type {import("serwist").RouteMatchCallback} */
export const isNetworkOnlyRequest = ({ url, request }) =>
  url.pathname === "/api" ||
  url.pathname.startsWith("/api/") ||
  request.mode === "navigate" ||
  request.headers.get("RSC") === "1" ||
  request.destination === "image" ||
  url.pathname === "/_next/image";

/** @param {import("serwist").PrecacheEntry | string} entry */
export function isSafePrecacheEntry(entry) {
  const path = typeof entry === "string" ? entry : entry.url;
  const url = new URL(path, "https://precache.invalid");
  if (url.origin !== "https://precache.invalid" || url.pathname !== path) {
    return false;
  }
  return (
    path === "/offline" ||
    /^\/_next\/static\/.+\.(?:js|css|woff2?|ttf|otf|wasm)$/.test(path)
  );
}

// App Router pages (including /offline) do not load the Pages Router runtime
// or the empty client entries emitted for route handlers. Keep async chunks,
// polyfills and all page assets available, even before the first visit.
/** @param {import("serwist").PrecacheEntry | string} entry */
function isPrecacheAsset(entry) {
  if (!isSafePrecacheEntry(entry)) {
    return false;
  }
  const path = typeof entry === "string" ? entry : entry.url;
  return !(
    /^\/_next\/static\/chunks\/(?:framework|main)-[a-f0-9]+\.js$/.test(path) ||
    /^\/_next\/static\/chunks\/pages\/_(?:app|error)-[a-f0-9]+\.js$/.test(path) ||
    /^\/_next\/static\/[^/]+\/_(?:build|ssg)Manifest\.js$/.test(path) ||
    /^\/_next\/static\/chunks\/app\/.+\/route-[a-f0-9]+\.js$/.test(path)
  );
}

/** @type {NonNullable<import("@serwist/next").PluginOptions["manifestTransforms"]>[number]} */
export const filterSafePrecacheEntries = (entries) => ({
  manifest: entries.filter(isPrecacheAsset),
  warnings: [],
});

export const obsoleteRuntimeCacheNames = [
  "api-stores",
  "api-store-details",
  "api-store-reviews",
  "api-favorites",
  "api-my-reviews",
  "api-announcements",
  "images",
  "start-url",
  // Verified in next-pwa's default routes and frontend navigation worker.
  "pages",
  "pages-rsc",
  "pages-rsc-prefetch",
  "next-data",
];

/** @param {CacheStorage} cacheStorage */
export async function deleteObsoleteRuntimeCaches(cacheStorage) {
  const names = await cacheStorage.keys();
  await Promise.all(
    names
      .filter((name) => obsoleteRuntimeCacheNames.includes(name))
      .map((name) => cacheStorage.delete(name)),
  );
}
