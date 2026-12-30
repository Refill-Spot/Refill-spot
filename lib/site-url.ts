// Public links only. Authentication must return to the requesting origin.
export const SITE_ORIGIN = "https://refill.doranbox.com";

export function storeUrl(id: number): string {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new RangeError("Invalid public store ID");
  }
  return `${SITE_ORIGIN}/store/${id}`;
}
