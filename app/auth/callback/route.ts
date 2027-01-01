import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import {
  keepSessionLifetime,
  SESSION_ONLY_COOKIE,
} from "@/lib/supabase/session-lifetime";
import {
  EXCHANGE_ALREADY_CLAIMED,
  exchangeOnceFetch,
} from "@/lib/auth-callback";
import { getSafeReturnUrl } from "@/lib/utils";

const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};

function redirect(path: string) {
  return new Response(null, {
    status: 307,
    headers: { ...privateHeaders, Location: path },
  });
}

// A navigation may arrive twice (browser preload and service worker). Only
// the document the browser actually displays can start the exchange.
export function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  if (!code) {
    return redirect("/");
  }

  const next = getSafeReturnUrl(url.searchParams.get("next"), "/", url.origin);
  if (
    new URL(next, url.origin).pathname === "/reset-password" ||
    url.searchParams.get("type") === "recovery"
  ) {
    const params = new URLSearchParams({ code });
    const flowId = url.searchParams.get("sb_flow_id");
    if (flowId) {
      params.set("sb_flow_id", flowId);
    }
    return redirect(`/reset-password?${params}`);
  }

  // No app layout, analytics, or user-controlled values in this document.
  return new Response(
    `<!doctype html>
<html lang="ko"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>로그인 확인 · Refill Spot</title>
<link rel="modulepreload" href="/auth-claim.mjs">
<script type="module" src="/auth-callback.js"></script>
</head><body>
<main><p role="status">로그인을 확인하고 있습니다.</p>
<noscript>로그인을 완료하려면 자바스크립트를 허용해 주세요.</noscript>
<a href="/login">로그인으로 돌아가기</a></main>
</body></html>`,
    {
      headers: {
        ...privateHeaders,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      },
    },
  );
}

function failure(status: number) {
  return new NextResponse(null, { status, headers: privateHeaders });
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  if (
    origin !== `${url.protocol}//${host}` ||
    (site && site !== "same-origin") ||
    request.headers.get("x-refill-callback") !== "1" ||
    request.headers.get("content-type")?.split(";")[0] !==
      "application/x-www-form-urlencoded"
  ) {
    return failure(403);
  }

  if (Number(request.headers.get("content-length")) > 16_384) {
    return failure(413);
  }
  const params = new URLSearchParams(await request.text());
  const code = params.get("code");
  if (!code || params.getAll("code").length !== 1 || code.length > 2048) {
    return failure(400);
  }
  const flowId = params.get("sb_flow_id");
  const returnUrl = params.get("returnUrl");
  const next = getSafeReturnUrl(params.get("next"), "/", origin);
  const target = new URL(next, origin);
  if (
    target.pathname === "/reset-password" ||
    params.get("type") === "recovery"
  ) {
    return failure(400);
  }

  const destination = returnUrl
    ? `/login?returnUrl=${encodeURIComponent(getSafeReturnUrl(returnUrl, "/", origin))}`
    : getSafeReturnUrl(
        target.pathname + target.search + target.hash,
        "/",
        origin,
      );
  const response = NextResponse.json(
    { destination },
    { headers: privateHeaders },
  );
  const sessionOnly = request.cookies.has(SESSION_ONLY_COOKIE);
  let exchanged = false;
  try {
    const supabase = createServerClient(
      process.env.SUPABASE_URL!,
      process.env.SUPABASE_ANON_KEY!,
      {
        global: { fetch: exchangeOnceFetch },
        cookies: {
          getAll: () => request.cookies.getAll(),
          setAll(cookiesToSet, headers) {
            for (const { name, value, options } of cookiesToSet) {
              request.cookies.set(name, value);
              response.cookies.set(
                name,
                value,
                keepSessionLifetime(options, sessionOnly),
              );
            }
            for (const [name, value] of Object.entries(headers)) {
              response.headers.set(name, value);
            }
          },
        },
      },
    );

    const { data, error } = await supabase.auth.exchangeCodeForSession(
      code,
      flowId ? { flowId } : undefined,
    );

    if (error?.code === EXCHANGE_ALREADY_CLAIMED) {
      return failure(409);
    }
    // Never copy a failed exchange's cookie deletions onto a successful login.
    if (error || !data.user?.id || data.session?.user?.id !== data.user.id) {
      return failure(
        error && (!error.status || error.status >= 500) ? 503 : 401,
      );
    }

    exchanged = true;
    const { error: profileError } = await supabase
      .from("profiles")
      .select("username")
      .eq("id", data.user.id)
      .single();

    if (profileError?.code === "PGRST116") {
      const { error: insertError } = await supabase.from("profiles").insert({
        id: data.user.id,
        username:
          data.user.email?.split("@")[0] ||
          `user_${Math.random().toString(36).substring(2, 10)}`,
      });
      if (insertError) {
        console.error("프로필을 생성하지 못했습니다.");
      }
    }
    return response;
  } catch {
    // A profile lookup failure must not discard an already-issued session.
    return exchanged ? response : failure(500);
  }
}
