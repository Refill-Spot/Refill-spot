import type { Metadata } from "next";
import { SITE_ORIGIN } from "./site-url";

export const SITE_NAME = "Refill Spot";
export const HOME_TITLE = "내 주변 무한리필 맛집 찾기 | Refill Spot";
export const HOME_DESCRIPTION =
  "지도에서 가까운 무한리필 가게를 찾고 메뉴 가격, 영업시간, 방문자 리뷰를 비교해 보세요.";

export function pageMetadata(
  url: string,
  title: string,
  description: string,
): Metadata {
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "website",
      locale: "ko_KR",
      siteName: SITE_NAME,
      url,
      title,
      description,
      images: [
        {
          url: `${SITE_ORIGIN}/opengraph-image`,
          width: 1200,
          height: 630,
          alt: SITE_NAME,
        },
      ],
    },
  };
}

// The root page renders the same map. Never inherit this URL on other pages.
export const homeMetadata = pageMetadata(
  `${SITE_ORIGIN}/`,
  HOME_TITLE,
  HOME_DESCRIPTION,
);
