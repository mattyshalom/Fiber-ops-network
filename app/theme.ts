"use client";

import { useCallback, useSyncExternalStore } from "react";

export type Theme = "light" | "dark";
export const THEME_STORAGE_KEY = "tn-theme";
const THEME_EVENT = "tn-theme-change";

function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function subscribe(callback: () => void) {
  window.addEventListener(THEME_EVENT, callback);
  callback();
  return () => window.removeEventListener(THEME_EVENT, callback);
}

export function useTheme() {
  const theme = useSyncExternalStore<Theme>(subscribe, currentTheme, () => "light");
  const setTheme = useCallback((next: Theme) => {
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* storage unavailable */ }
    window.dispatchEvent(new Event(THEME_EVENT));
  }, []);
  return { theme, setTheme };
}
