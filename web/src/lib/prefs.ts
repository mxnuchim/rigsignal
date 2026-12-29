import { useSyncExternalStore } from "react";

export type Theme = "system" | "light" | "dark";
interface Prefs {
  name: string;
  theme: Theme;
}

const KEY = "rigsignal";
const listeners = new Set<() => void>();

function load(): Prefs {
  try {
    return { name: "", theme: "system", ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return { name: "", theme: "system" }; // private browsing, or a damaged value
  }
}
let prefs = load();

export function setPrefs(p: Partial<Prefs>) {
  prefs = { ...prefs, ...p };
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Still applies until the page is closed.
  }
  paint();
  for (const l of listeners) l();
}

const dark = window.matchMedia("(prefers-color-scheme: dark)");
const resolved = () => (prefs.theme === "system" ? (dark.matches ? "dark" : "light") : prefs.theme);

export function paint() {
  document.documentElement.dataset.theme = resolved();
}
dark.addEventListener("change", () => {
  paint();
  for (const l of listeners) l();
});

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const usePrefs = () => useSyncExternalStore(subscribe, () => prefs);
/** The theme on screen, for charts, which cannot read CSS variables while drawing. */
export const useTheme = () => useSyncExternalStore(subscribe, resolved);
