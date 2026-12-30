import { getPublicStoreIds } from "@/lib/public-stores";
import { SITE_ORIGIN, storeUrl } from "@/lib/site-url";
import type { MetadataRoute } from "next";
import { unstable_cache } from "next/cache";

// Resolve at request time. Build and preview checks don't need a live database.
export const dynamic = "force-dynamic";

const cachedStoreIds = unstable_cache(getPublicStoreIds, ["public-store-ids"], {
  revalidate: 300,
});

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const ids = await cachedStoreIds();
  return [
    { url: `${SITE_ORIGIN}/` },
    { url: `${SITE_ORIGIN}/guide` },
    ...ids.map((id) => ({ url: storeUrl(id) })),
  ];
}
