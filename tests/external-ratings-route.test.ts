import assert from "node:assert/strict";
import { test } from "node:test";
import { GET } from "../app/api/stores/ratings/route";

test("ratings GET reports unavailable providers without caching or fabricated scores", async () => {
  const response = await GET();
  const body = await response.json();

  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(body, {
    success: false,
    error: {
      code: "EXTERNAL_RATINGS_UNAVAILABLE",
      message: "외부 평점 제공 경로가 연결되지 않았습니다.",
    },
    data: {
      naver: { status: "unsupported" },
      kakao: { status: "unsupported" },
    },
  });
});
