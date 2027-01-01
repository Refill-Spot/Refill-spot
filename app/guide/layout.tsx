import { pageMetadata } from "@/lib/seo";
import { SITE_ORIGIN } from "@/lib/site-url";
import type { ReactNode } from "react";

export const metadata = pageMetadata(
  `${SITE_ORIGIN}/guide`,
  "무한리필 완벽 가이드 | Refill Spot",
  "무한리필 가게의 이용 방식부터 시간 제한, 추가 요금, 음식 주문 요령까지 방문 전에 확인해 보세요.",
);

export default function GuideLayout({ children }: { children: ReactNode }) {
  return children;
}
