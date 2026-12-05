import React from "react";
import {
  externalRatingLabel,
  type ExternalRatings as Ratings,
} from "@/lib/external-ratings";

export function ExternalRatings({ ratings }: { ratings: Ratings }) {
  return (
    <div
      aria-label="플랫폼별 외부 평점"
      className="text-xs text-muted-foreground"
    >
      <p>외부 평점 자동 연동은 현재 지원되지 않습니다.</p>
      <details className="mt-1">
        <summary className="cursor-pointer py-2 focus-visible:outline focus-visible:outline-2">
          외부 평점 정보 안내
        </summary>
        <ul className="space-y-1">
          <li>네이버 · {externalRatingLabel(ratings.naver)}</li>
          <li>카카오 · {externalRatingLabel(ratings.kakao)}</li>
        </ul>
        <p className="mt-2">
          출처와 확인 시각이 검증되지 않은 저장값은 점수로 표시하지 않습니다.
        </p>
      </details>
    </div>
  );
}
