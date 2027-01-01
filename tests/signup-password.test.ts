import assert from "node:assert/strict";
import { test } from "node:test";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { getSignupError, getSignupPasswordRules } from "../lib/signup-password";

function missing(password: string) {
  return getSignupPasswordRules(password)
    .filter((rule) => !rule.met)
    .map((rule) => rule.label);
}

test("가입 전에는 비밀번호 조건 다섯 개를 모두 안내한다", () => {
  assert.deepEqual(missing(""), [
    "6자 이상",
    "영문 대문자",
    "영문 소문자",
    "숫자",
    "특수문자",
  ]);
});

test("가입 최소 길이는 여섯 글자이며 문자 수를 코드 포인트로 센다", () => {
  assert.deepEqual(missing("Aa1!b"), ["6자 이상"]);
  assert.deepEqual(missing("Aa1!😀"), ["6자 이상"]);
  assert.deepEqual(missing("Aa1!bc"), []);
  assert.deepEqual(missing("Aa1!한글"), []);
});

test("빠진 조건만 표시하고 입력을 지우면 다시 계산한다", () => {
  assert.deepEqual(missing("sample1"), ["영문 대문자", "특수문자"]);
  assert.deepEqual(missing("Sample1!"), []);
  assert.deepEqual(missing("Sample1"), ["특수문자"]);
  assert.deepEqual(missing("ABC!12"), ["영문 소문자"]);
  assert.deepEqual(missing("Abcdef!"), ["숫자"]);
});

test("공백, 한글, 이모지는 특수문자에 포함하지 않는다", () => {
  for (const value of [" ", "가", "😀", "。"]) {
    assert.deepEqual(missing("Abc12" + value), ["특수문자"]);
  }
});

test("Supabase에서 허용하는 기호를 인식한다", () => {
  for (const symbol of "!@#$%^&*()_+-=[]{};'\\:\"|<>?,./`~") {
    assert.deepEqual(missing("Abc12" + symbol), [], symbol);
  }
});

test("비밀번호 오류 코드와 이전 영문 응답을 같은 한국어 안내로 처리한다", () => {
  const problem = getSignupError({
    code: "weak_password",
    message: "Rejected",
  });
  assert.equal(problem.field, "password");
  assert.match(problem.message, /다른 비밀번호/);
  for (const message of [
    "Password should contain at least one character of each group",
    "Password should be at least 6 characters.",
  ]) {
    assert.deepEqual(getSignupError({ message }), problem);
  }
});

test("발송 제한과 가입 실패를 구분하고 내부 응답이나 계정 존재 여부를 표시하지 않는다", () => {
  for (const code of [
    "over_email_send_rate_limit",
    "over_request_rate_limit",
  ]) {
    assert.match(
      getSignupError({ code, message: "rate limit" }).message,
      /잠시 후/,
    );
  }
  assert.match(
    getSignupError({ code: "email_address_invalid", message: "Invalid" })
      .message,
    /이메일/,
  );
  const result = getSignupError({
    code: "user_already_exists",
    message: "User already registered",
  });
  assert.equal(result.field, "form");
  assert.deepEqual(result, getSignupError({ message: "Sensitive details" }));
  assert.match(result.message, /가입을 완료하지 못했습니다/);
});

test("응답을 받지 못한 가입 요청은 인터넷 연결을 확인하게 한다", () => {
  const problem = getSignupError(
    new AuthRetryableFetchError("Failed to fetch", 0),
  );
  assert.equal(problem.field, "form");
  assert.match(problem.message, /인터넷 연결/);
  assert.match(
    getSignupError(
      new AuthRetryableFetchError("Error sending confirmation email", 500),
    ).message,
    /가입을 완료하지 못했습니다/,
  );
});
