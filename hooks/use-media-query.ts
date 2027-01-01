"use client";

import { useEffect, useState } from "react";

export function useMediaQuery(query: string, onChange?: () => void): boolean {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(query);
    setMatches(media.matches);

    const listener = () => {
      setMatches(media.matches);
      onChange?.();
    };
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, [query, onChange]);

  return matches;
}
