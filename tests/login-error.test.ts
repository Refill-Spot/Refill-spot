import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AuthApiError,
  AuthError,
  AuthRetryableFetchError,
} from "@supabase/supabase-js";
import { getLoginErrorMessage } from "../lib/login-error";

const message = (code: string, text: string, status = 400) =>
  getLoginErrorMessage(new AuthApiError(text, status, code));

test("로그인 실패 원인을 구분해 한국어로 안내한다", () => {
  assert.match(
    message("invalid_credentials", "Invalid login credentials"),
    /이메일 또는 비밀번호가 맞지 않습니다.*Google이나 카카오/,
  );
  assert.match(
    message("email_not_confirmed", "Email not confirmed"),
    /이메일 인증/,
  );
  assert.match(
    message("over_request_rate_limit", "Request rate limit reached", 429),
    /잠시 후/,
  );
  assert.match(message("user_banned", "User is banned"), /이용이 제한된 계정/);
  assert.match(
    getLoginErrorMessage(new AuthRetryableFetchError("Failed to fetch", 0)),
    /연결/,
  );
});

test("모르는 오류의 영문 응답은 화면에 내보내지 않는다", () => {
  for (const error of [
    new AuthApiError("Unsupported request", 400, "validation_failed"),
    new AuthRetryableFetchError("Database error querying schema", 500),
    new AuthError("Unexpected token"),
  ]) {
    assert.equal(
      getLoginErrorMessage(error),
      "로그인하지 못했습니다. 잠시 후 다시 시도해 주세요.",
    );
  }
});
