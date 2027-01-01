export const LEGACY_APP_ORIGIN = "https://refill-spot.vercel.app";
export const NEW_APP_HOST = "refill.doranbox.com";
export const NEW_APP_URL = `https://${NEW_APP_HOST}/`;
export const DISMISSAL_KEY = "refill-spot:pwa-migration:v1";
const WEEK = 7 * 24 * 60 * 60 * 1000;

const mapParams = new Set([
  "lat",
  "lng",
  "source",
  "searchLocation",
  "search",
  "q",
  "distance",
  "rating",
  "categories",
]);

export function isMigrationPage(
  origin: string,
  path: string,
  search: URLSearchParams,
  hash: string,
) {
  return (
    origin === LEGACY_APP_ORIGIN &&
    (path === "/" || path === "/map") &&
    !hash &&
    Array.from(search.keys()).every((key) => mapParams.has(key))
  );
}

export function isNoticeDismissed(timestamp: string | null, now: number) {
  if (!timestamp) {
    return false;
  }
  const age = now - Number(timestamp);
  return age >= 0 && age < WEEK;
}
