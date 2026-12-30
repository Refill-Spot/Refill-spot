import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";
import { mapStoreFromDb } from "./stores";
import { getStoreReviewSummaries } from "./store-review-summary";

type FavoriteQuery = {
  view: "ids" | "cards";
  limit: number;
  before?: number;
};

export function parseFavoriteQuery(
  params: URLSearchParams,
): FavoriteQuery | null {
  const view = params.get("view");
  if (view !== "ids" && view !== "cards") {
    return null;
  }
  if (
    ["view", "limit", "before"].some((key) => params.getAll(key).length > 1)
  ) {
    return null;
  }

  // Reserve one row for detecting the next page within the Data API row cap.
  const max = view === "ids" ? 999 : 100;
  const limit = params.get("limit") ?? String(max);
  const before = params.get("before");
  if (
    !/^[1-9]\d*$/.test(limit) ||
    Number(limit) > max ||
    (before !== null &&
      (!/^[1-9]\d*$/.test(before) || Number(before) > 2147483647))
  ) {
    return null;
  }
  return {
    view,
    limit: Number(limit),
    before: before === null ? undefined : Number(before),
  };
}

const idsSelect = "id,store_id,stores!inner(id)";
const cardsSelect = `
  id,store_id,
  stores!inner(
    id,name,address,position_lat,position_lng,position_x,position_y,
    naver_rating,kakao_rating,naver_place_id,kakao_place_id,image_urls,
    business_hours,hours_verified_at,refill_items,menu_verified_at,
    phone_number,created_at,updated_at,
    categories:store_categories(category:categories(name))
  )
`;

export async function readFavoritePage(
  supabase: SupabaseClient<Database>,
  userId: string,
  { view, limit, before }: FavoriteQuery,
  signal: AbortSignal,
) {
  // Page by the unique favorite ID, so new saves/deletions cannot shift offsets.
  // The inner join excludes hidden stores before applying the limit.
  const query = supabase
    .from("favorites")
    .select(view === "ids" ? idsSelect : cardsSelect)
    .eq("user_id", userId)
    .eq("stores.publication_status", "published")
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (before !== undefined) {
    query.lt("id", before);
  }
  const { data, error } = await query.abortSignal(signal);
  if (error || !Array.isArray(data)) {
    throw error ?? new Error("Invalid favorites result");
  }

  const page = data.slice(0, limit);
  const nextCursor = data.length > limit ? page[limit - 1].id : null;
  const visible = page.filter((row) => row.stores?.id === row.store_id);
  if (view === "ids") {
    return { data: visible.map(({ store_id }) => ({ store_id })), nextCursor };
  }

  const summaries = await getStoreReviewSummaries(
    supabase,
    visible.map(({ store_id }) => store_id),
    signal,
  );
  const cards = visible.map(({ stores, store_id }) => {
    if (!("name" in stores)) {
      throw new Error("Missing favorite store fields");
    }
    const summary = summaries.get(store_id);
    return mapStoreFromDb(
      stores,
      null,
      summary?.avgRating,
      summary?.reviewCount,
    );
  });
  return { data: cards, nextCursor };
}
