// '로그인 상태 유지'를 끈 브라우저에만 있는 표시. 이 쿠키도 브라우저를 닫으면 사라진다.
export const SESSION_ONLY_COOKIE = "refill-session-only";

/**
 * 로그인 유지를 끈 경우 세션 쿠키에서 만료 시간을 빼 브라우저를 닫을 때 사라지게 한다.
 * 쿠키를 지우는 요청(maxAge 0)은 그대로 둔다.
 */
export function keepSessionLifetime<
  T extends { maxAge?: number; expires?: Date },
>(options: T, sessionOnly: boolean): T {
  if (!sessionOnly || options.maxAge === 0) {
    return options;
  }
  const sessionOptions = { ...options };
  delete sessionOptions.maxAge;
  delete sessionOptions.expires;
  return sessionOptions;
}
