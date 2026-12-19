import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";

export type StoreVisibility = "visible" | "missing" | "error";

// Row-level security returns only published stores to clients, so a missing
// row means the store does not exist or is hidden.
export async function storeVisibility(
  supabase: SupabaseClient<Database>,
  storeId: number,
): Promise<StoreVisibility> {
  const { data, error } = await supabase
    .from("stores")
    .select("id")
    .eq("id", storeId)
    .maybeSingle();
  if (error) {
    console.error("가게 공개 여부 조회 오류:", error);
    return "error";
  }
  return data ? "visible" : "missing";
}
