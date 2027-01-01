"use client";

import {
  DISMISSAL_KEY,
  isMigrationPage,
  isNoticeDismissed,
  LEGACY_APP_ORIGIN,
  NEW_APP_HOST,
  NEW_APP_URL,
} from "@/lib/pwa-migration";
import { ArrowUpRight } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import styles from "./pwa-migration-notice.module.css";

export function PwaMigrationNotice() {
  const path = usePathname();
  const search = useSearchParams();
  const [canRemember, setCanRemember] = useState(true);
  const [visible, setVisible] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (dismissed || window.origin !== LEGACY_APP_ORIGIN) {
      return;
    }

    // Browser fullscreen alone is not evidence of an installed app.
    const standalone = window.matchMedia("(display-mode: standalone)");
    const ios = (navigator as Navigator & { standalone?: boolean }).standalone;
    const refresh = () => {
      if (
        !(standalone.matches || ios) ||
        !navigator.onLine ||
        !isMigrationPage(window.origin, path, search, window.location.hash)
      ) {
        setVisible(false);
        return;
      }
      try {
        setVisible(
          !isNoticeDismissed(localStorage.getItem(DISMISSAL_KEY), Date.now()),
        );
      } catch {
        setCanRemember(false);
        setVisible(true);
      }
    };

    refresh();
    standalone.addEventListener("change", refresh);
    window.addEventListener("hashchange", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    return () => {
      standalone.removeEventListener("change", refresh);
      window.removeEventListener("hashchange", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
    };
  }, [dismissed, path, search]);

  function dismiss() {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISSAL_KEY, String(Date.now()));
    } catch {
      // The current view can still be dismissed when storage is disabled.
    }
  }

  if (!visible || dismissed) {
    return null;
  }

  return (
    <aside
      className={`${styles.notice} shrink-0 border-b border-border bg-muted text-foreground`}
      aria-labelledby="pwa-migration-heading"
    >
      <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-3 md:flex-row md:items-center md:justify-between md:gap-4 [@media(max-height:43rem)]:py-1.5">
        <div className="space-y-1 break-keep text-sm [@media(max-height:43rem)]:sr-only">
          <h2 id="pwa-migration-heading" className="font-semibold">
            새 주소는 <span className="text-primary">{NEW_APP_HOST}</span>
            입니다
          </h2>
          <p>
            같은 계정으로 로그인한 뒤 홈 화면에 다시 추가해 주세요. 지금 쓰는
            앱도 계속 이용할 수 있어요.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 text-sm font-medium [@media(max-height:43rem)]:w-full [@media(max-height:43rem)]:justify-between">
          <button
            type="button"
            onClick={dismiss}
            className="min-h-11 rounded-md px-3 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {canRemember ? "7일간 닫기" : "닫기"}
          </button>
          <a
            href={NEW_APP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 rounded-md bg-primary px-4 text-primary-foreground hover:bg-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <span>
              새 주소 열기
              <span
                aria-hidden="true"
                className="hidden text-xs [@media(max-height:43rem)]:block"
              >
                {NEW_APP_HOST}
              </span>
            </span>
            <span className="sr-only">(새 창)</span>
            <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          </a>
        </div>
      </div>
    </aside>
  );
}
