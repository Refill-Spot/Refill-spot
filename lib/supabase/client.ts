"use client";

import {
  createBrowserClient,
  parseCookieHeader,
  serializeCookieHeader,
} from "@supabase/ssr";
import {
  keepSessionLifetime,
  SESSION_ONLY_COOKIE,
} from "@/lib/supabase/session-lifetime";
import { Database } from "@/types/supabase";

function readCookies() {
  if (typeof document === "undefined") {
    return [];
  }
  return parseCookieHeader(document.cookie).map(({ name, value }) => ({
    name,
    value: value ?? "",
  }));
}

/** 로그인 직전에 불러 이번 로그인을 브라우저를 닫은 뒤에도 유지할지 정한다. */
export function setRememberLogin(remember: boolean) {
  document.cookie = serializeCookieHeader(
    SESSION_ONLY_COOKIE,
    remember ? "" : "1",
    { path: "/", sameSite: "lax", ...(remember ? { maxAge: 0 } : {}) },
  );
}

export const createBrowserSupabaseClient = () => {
  return createBrowserClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      // OAuth is exchanged by /auth/callback; recovery by the reset page.
      // Automatic URL exchange would race those owners and consume PKCE codes.
      auth: { detectSessionInUrl: false },
      cookies: {
        getAll: readCookies,
        setAll(cookiesToSet) {
          if (typeof document === "undefined") {
            return;
          }
          const sessionOnly = readCookies().some(
            ({ name }) => name === SESSION_ONLY_COOKIE,
          );
          for (const { name, value, options } of cookiesToSet) {
            document.cookie = serializeCookieHeader(
              name,
              value,
              keepSessionLifetime(options, sessionOnly),
            );
          }
        },
      },
    },
  );
};

// 간편하게 사용할 수 있는 브라우저 클라이언트 인스턴스
export const supabaseBrowser = createBrowserSupabaseClient();
