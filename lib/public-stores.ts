import type { Database } from "@/types/supabase";
import { createClient } from "@supabase/supabase-js";

// Public metadata must never depend on the visitor's session or admin access.
function publicClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error("Supabase server environment variables not configured");
  }
  return createClient<Database>(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export async function getPublicStore(id: number) {
  const { data, error } = await publicClient()
    .from("stores")
    .select("name,address")
    .eq("publication_status", "published")
    .eq("id", id)
    .abortSignal(AbortSignal.timeout(3000))
    .maybeSingle();
  if (error) {
    throw new Error("Failed to read public store metadata");
  }
  return data;
}

export async function getPublicStoreIds(): Promise<number[]> {
  const client = publicClient();
  const ids: number[] = [];
  const signal = AbortSignal.timeout(10000);
  let cursor = 0;
  // A server-side row limit can be lower than the requested page size.
  // Continue from the last ID until an empty page, even after a short page.
  while (true) {
    const { data, error } = await client
      .from("stores")
      .select("id")
      .eq("publication_status", "published")
      .gt("id", cursor)
      .order("id")
      .limit(1000)
      .abortSignal(signal);
    if (error || !data) {
      throw new Error("Failed to read public store IDs");
    }
    if (data.length === 0) {
      return ids;
    }
    for (const { id } of data) {
      if (!Number.isSafeInteger(id) || id <= cursor) {
        throw new Error("Invalid public store ID sequence");
      }
      ids.push(id);
      cursor = id;
    }
  }
}
