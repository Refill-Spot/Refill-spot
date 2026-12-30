import { getPublicStore } from "@/lib/public-stores";
import { pageMetadata } from "@/lib/seo";
import { storeUrl } from "@/lib/site-url";
import { serialIdParamSchema } from "@/lib/validations";
import type { Metadata } from "next";
import type { ReactNode } from "react";

const unavailable: Metadata = {
  title: "가게를 찾을 수 없습니다 | Refill Spot",
  robots: { index: false, follow: true },
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const parsedId = serialIdParamSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return unavailable;
  }

  const id = parsedId.data;
  try {
    const store = await getPublicStore(id);
    if (!store) {
      return unavailable;
    }
    return pageMetadata(
      storeUrl(id),
      `${store.name} – 무한리필 매장 정보 | Refill Spot`,
      `${store.address}에 있는 ${store.name}의 메뉴 가격, 영업시간, 위치와 방문자 리뷰를 확인해 보세요.`,
    );
  } catch {
    // A transient metadata failure must not hide a working client page.
    console.error("공개 매장 검색 정보 조회 실패", id);
    return {};
  }
}

export default function StoreLayout({ children }: { children: ReactNode }) {
  return children;
}
