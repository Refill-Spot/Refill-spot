import { claimCallback } from "./auth-claim.mjs";

const duplicate =
  "이미 연 인증 링크입니다. 먼저 연 탭에서 로그인 결과를 확인해 주세요.";
const unavailable =
  "브라우저에서 중복 요청을 확인할 수 없어 로그인을 중단했습니다. 사이트 데이터 저장을 허용한 뒤 처음 요청한 브라우저에서 다시 로그인해 주세요.";
const uncertain =
  "로그인 결과를 확인하지 못했습니다. 먼저 로그인 상태를 확인한 뒤 필요한 경우에만 다시 로그인해 주세요.";

async function completeLogin(page) {
  const status = page.document.querySelector('[role="status"]');
  const params = new URLSearchParams(page.location.search);
  const code = params.get("code");
  try {
    page.history.replaceState(null, "", page.location.pathname);
    if (!code || params.getAll("code").length !== 1 || code.length > 2048) {
      status.textContent = "올바른 인증 링크가 아닙니다. 다시 로그인해 주세요.";
      return;
    }
    if (!(await claimCallback(code, page))) {
      status.textContent = duplicate;
      return;
    }
  } catch {
    status.textContent = unavailable;
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await page.fetch("/auth/callback", {
      method: "POST",
      headers: { "X-Refill-Callback": "1" },
      body: params,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "same-origin",
      signal: controller.signal,
    });
    if (response.status === 409) {
      status.textContent = duplicate;
      return;
    }
    if (response.status === 401) {
      status.textContent =
        "로그인 인증을 완료하지 못했습니다. 가입 메일을 확인했다면 다시 가입하지 말고 처음 요청한 브라우저에서 로그인해 주세요.";
      return;
    }
    if (!response.ok) {
      throw new Error();
    }
    const { destination } = await response.json();
    const url = new URL(destination, page.location.origin);
    if (url.origin !== page.location.origin) {
      throw new Error();
    }
    page.location.replace(url.href);
  } catch {
    // A lost response can hide an issued session. Never retry this code.
    status.textContent = uncertain;
  } finally {
    clearTimeout(timeout);
  }
}

export function startCallback(page) {
  if (page.document.prerendering) {
    page.document.addEventListener(
      "prerenderingchange",
      () => completeLogin(page),
      { once: true },
    );
  } else {
    return completeLogin(page);
  }
}

if (typeof window !== "undefined") {
  startCallback(window);
}
