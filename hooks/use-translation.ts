"use client";

import { useEffect, useState } from "react";

export type SupportedLocale = "ko" | "en";

type Translations = Record<string, string>;

// 한 문서에서 언어별로 진행 중인 요청과 성공한 번역만 공유한다.
const requests = new Map<SupportedLocale, Promise<Translations>>();

async function fetchTranslations(
  locale: SupportedLocale,
): Promise<Translations> {
  const response = await fetch(`/locales/${locale}.json`);
  if (!response.ok) {
    throw new Error(`Failed to load translations for ${locale}`);
  }
  return response.json();
}

function loadTranslations(locale: SupportedLocale): Promise<Translations> {
  const existing = requests.get(locale);
  if (existing) return existing;

  const request = fetchTranslations(locale).catch((error) => {
    // 대체 번역을 원래 언어의 성공 결과로 저장하지 않는다.
    requests.delete(locale);
    console.error(`Error loading translations for ${locale}:`, error);
    return locale === "ko" ? {} : loadTranslations("ko");
  });
  requests.set(locale, request);
  return request;
}

export function useTranslation() {
  const [selection, setSelection] = useState<{ locale: SupportedLocale }>();
  const [browserLocale, setBrowserLocale] = useState<SupportedLocale>("ko");
  const [translations, setTranslations] = useState<Translations>({});
  const [isLoading, setIsLoading] = useState(true);

  const locale = selection?.locale ?? browserLocale;

  useEffect(() => {
    const target =
      selection?.locale ??
      (navigator.language.split("-")[0].toLowerCase() === "en" ? "en" : "ko");
    let ignore = false;
    if (!selection) setBrowserLocale(target);
    setIsLoading(true);

    loadTranslations(target).then((loaded) => {
      if (ignore) return;
      setTranslations(loaded);
      setIsLoading(false);
    });

    return () => {
      ignore = true;
    };
  }, [selection]);

  const t = (key: string, params?: Record<string, string>) => {
    let translation = translations[key] || key;
    if (params) {
      Object.entries(params).forEach(([param, value]) => {
        translation = translation.replace(`{${param}}`, value);
      });
    }
    return translation;
  };

  const changeLocale = (newLocale: SupportedLocale) => {
    if (newLocale !== locale || (!isLoading && !requests.has(newLocale))) {
      setSelection({ locale: newLocale });
    }
  };

  return {
    t,
    locale,
    changeLocale,
    isLoading,
  };
}
