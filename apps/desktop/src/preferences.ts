/**
 * The user's preferences (packages/protocol/src/preferences.ts) applied to the page: as data attributes and
 * CSS variables on <html>, which styles.css (and styles/look.css for the glass look) map to tokens. The
 * service owns them; the last ones seen are kept in localStorage only so the first paint before the
 * connection already looks right.
 */
import { DEFAULT_PREFERENCES, Preferences } from "@vidar/protocol";
import { useCallback, useEffect, useState } from "react";
import { applyLook } from "./look.ts";
import { useStore } from "./store.tsx";

const CACHE_KEY = "vidar.preferences";

function cached(): Preferences {
  try {
    const parsed = Preferences.safeParse(JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null"));
    return parsed.success ? parsed.data : DEFAULT_PREFERENCES;
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function useSystemDark(): boolean {
  const query = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = () => setDark(list.matches);
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, []);
  return dark;
}

export function applyPreferences(preferences: Preferences, theme: "light" | "dark"): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.accent = preferences.accent;
  // Crisp stands in for the light palette too, so no palette's own rules (Bone's characters) reach it.
  root.dataset.palette = preferences.look.crisp ? "crisp" : preferences.palette;
  root.dataset.density = preferences.density;
  root.dataset.measure = preferences.lineLength;
  root.dataset.uiFont = preferences.uiFont;
  root.dataset.codeFont = preferences.codeFont;
  root.style.setProperty("--text-scale", String(preferences.textScale));
  applyLook(preferences.look, theme);
}

/** The app shell's hook: applies the preferences and saves changes through the service. */
export function usePreferences() {
  const { workspace, request } = useStore();
  const [fallback] = useState(cached);
  const preferences = workspace?.preferences ?? fallback;
  const systemDark = useSystemDark();
  const theme = preferences.theme === "system" ? (systemDark ? "dark" : "light") : preferences.theme;
  useEffect(() => applyPreferences(preferences, theme), [preferences, theme]);
  useEffect(() => {
    if (workspace) localStorage.setItem(CACHE_KEY, JSON.stringify(workspace.preferences));
  }, [workspace]);
  const save = useCallback(
    (next: Preferences) => request({ type: "preferences_set", preferences: next }),
    [request],
  );
  return { preferences, theme, save };
}
