import type { Store } from "@/types/store";
import { create } from "zustand";

type FavoriteId = { store_id: number };
type FavoritePage<T> = { data: T[]; nextCursor: number | null };

function validId(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 2147483647
  );
}

function validRow(view: "ids" | "cards", row: unknown) {
  if (!row || typeof row !== "object") {
    return false;
  }
  if (view === "ids") {
    return "store_id" in row && validId(row.store_id);
  }
  return (
    "id" in row &&
    validId(row.id) &&
    "name" in row &&
    typeof row.name === "string" &&
    "categories" in row &&
    Array.isArray(row.categories) &&
    "rating" in row &&
    Boolean(row.rating) &&
    (!("avgRating" in row) || typeof row.avgRating === "number")
  );
}

export function getFavoritePage(
  view: "ids",
  owner: string,
  before: number | null,
  signal: AbortSignal,
): Promise<FavoritePage<FavoriteId>>;
export function getFavoritePage(
  view: "cards",
  owner: string,
  before: number | null,
  signal: AbortSignal,
): Promise<FavoritePage<Store>>;
export async function getFavoritePage(
  view: "ids" | "cards",
  owner: string,
  before: number | null,
  signal: AbortSignal,
) {
  const cursor = before === null ? "" : `&before=${before}`;
  const response = await fetch(`/api/favorites?view=${view}${cursor}`, {
    cache: "no-store",
    signal,
    headers: { "X-Favorites-Owner": owner },
  });
  if (!response.ok) {
    throw new Error("즐겨찾기 목록을 불러올 수 없습니다.");
  }
  const page = await response.json();
  const next = page?.nextCursor;
  if (
    page?.success !== true ||
    !Array.isArray(page.data) ||
    (next !== null &&
      (!validId(next) || (before !== null && next >= before))) ||
    !page.data.every((row: unknown) => validRow(view, row))
  ) {
    throw new Error("즐겨찾기 응답을 확인할 수 없습니다.");
  }
  return { data: page.data, nextCursor: next };
}

export async function deleteFavorite(storeId: number, ownerId: string) {
  const response = await fetch(`/api/favorites?store_id=${storeId}`, {
    method: "DELETE",
    headers: { "X-Favorites-Owner": ownerId },
  });
  if (!response.ok || (await response.json())?.success !== true) {
    throw new Error("즐겨찾기 삭제에 실패했습니다.");
  }
}

interface FavoriteIdsState {
  ownerId: string | null;
  storeIds: ReadonlySet<number>;
}

// The auth store also resets this cache when no heart buttons are mounted.
export const useFavoriteIds = create<FavoriteIdsState>(() => ({
  ownerId: null,
  storeIds: new Set(),
}));

function newSession() {
  return {
    loadedAt: 0,
    load: null as null | {
      controller: AbortController;
      promise: Promise<void>;
    },
    changed: new Set<number>(),
    pending: new Set<number>(),
  };
}

let session = newSession();

export function setFavoriteIdsOwner(ownerId: string | null) {
  if (useFavoriteIds.getState().ownerId !== ownerId) {
    session.load?.controller.abort();
    session = newSession();
    useFavoriteIds.setState({ ownerId, storeIds: new Set() });
  }
}

export function invalidateFavorites() {
  session.loadedAt = 0;
  session.load?.controller.abort();
  session.load = null;
}

export function setSaved(ownerId: string, storeId: number, saved: boolean) {
  const state = useFavoriteIds.getState();
  if (state.ownerId !== ownerId) {
    return;
  }
  if (session.load) {
    session.changed.add(storeId);
  }
  if (state.storeIds.has(storeId) === saved) {
    return;
  }
  const storeIds = new Set(state.storeIds);
  if (saved) {
    storeIds.add(storeId);
  } else {
    storeIds.delete(storeId);
  }
  useFavoriteIds.setState({ storeIds });
}

export function beginFavoriteChange(ownerId: string, storeId: number) {
  const current = session;
  if (
    useFavoriteIds.getState().ownerId !== ownerId ||
    current.pending.has(storeId)
  ) {
    return null;
  }
  current.pending.add(storeId);
  return {
    active: () => current === session,
    finish: () => current.pending.delete(storeId),
  };
}

export function loadFavoriteIds(ownerId: string): Promise<void> {
  // Only the auth store may switch the owner, never a stale effect.
  if (useFavoriteIds.getState().ownerId !== ownerId) {
    return Promise.resolve();
  }
  if (session.load) {
    return session.load.promise;
  }
  if (Date.now() - session.loadedAt < 30000) {
    return Promise.resolve();
  }

  const load = {
    controller: new AbortController(),
    promise: Promise.resolve(),
  };
  session.changed.clear();
  session.load = load;
  load.promise = (async () => {
    const storeIds = new Set<number>();
    let cursor: number | null = null;
    do {
      const page: FavoritePage<FavoriteId> = await getFavoritePage(
        "ids",
        ownerId,
        cursor,
        load.controller.signal,
      );
      if (session.load !== load) {
        return;
      }
      for (const row of page.data) {
        storeIds.add(row.store_id);
      }
      cursor = page.nextCursor;
    } while (cursor !== null);

    const local = useFavoriteIds.getState().storeIds;
    for (const storeId of [...session.changed, ...session.pending]) {
      if (local.has(storeId)) {
        storeIds.add(storeId);
      } else {
        storeIds.delete(storeId);
      }
    }
    session.loadedAt = Date.now();
    useFavoriteIds.setState({ storeIds });
  })().finally(() => {
    if (session.load === load) {
      session.load = null;
    }
  });
  return load.promise;
}
