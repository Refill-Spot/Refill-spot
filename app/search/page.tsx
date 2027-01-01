import ClientSearchPage from "@/components/client-search-page";
import { pageMetadata } from "@/lib/seo";
import { SITE_ORIGIN } from "@/lib/site-url";
import type { Metadata } from "next";

export const metadata: Metadata = {
  ...pageMetadata(
    `${SITE_ORIGIN}/search`,
    "무한리필 가게 검색 | Refill Spot",
    "내 주변 무한리필 맛집을 가격, 평점, 거리별로 찾아보세요.",
  ),
  keywords: ["무한리필", "맛집", "검색", "필터", "지도", "음식점"],
  robots: { index: false, follow: true },
};

export default function SearchPage() {
  return <ClientSearchPage />;
}
