import {
  ACCENTS,
  DEFAULT_PREFERENCES,
  KeyCombo,
  Preferences,
  TEXT_SCALE_MAX,
  TEXT_SCALE_MIN,
} from "@cockpit/protocol";
import { useEffect, useState } from "react";
import { IS_MAC, Keys } from "./keys.tsx";
import { combosFor, SHORTCUTS, type ShortcutId, shortcutCapture, takenBy } from "./shortcuts.ts";
import { useStore } from "./store.tsx";

const LABELS = {
  theme: { system: "Follow the system", light: "Light", dark: "Dark" },
  palette: {
    graphite: "Graphite: neutral greys",
    slate: "Slate: blue-grey with indigo",
    black: "Black: true black, green accent",
    sand: "Sand: warm paper with teal",
  },
  density: { comfortable: "Comfortable", compact: "Compact" },
  lineLength: {
    narrow: "Narrow (about 62 characters)",
    medium: "Medium (about 72)",
    wide: "Wide (about 92)",
  },
  uiFont: { geist: "Geist", system: "System", legible: "Extra legible (Verdana)", serif: "Serif" },
  codeFont: { geist: "Geist Mono", system: "System monospace" },
} as const;

/** The combo a key press makes, as `keys.tsx` writes it; undefined while only modifiers are down. */
function comboOf(event: KeyboardEvent): string | undefined {
  const { code } = event;
  const key = /^Key[A-Z]$/.test(code)
    ? code.slice(3).toLowerCase()
    : /^Digit[0-9]$/.test(code)
      ? code.slice(5)
      : (
          {
            Backslash: "\\",
            BracketLeft: "[",
            BracketRight: "]",
            Enter: "enter",
            Tab: "tab",
            ArrowLeft: "arrowleft",
            ArrowRight: "arrowright",
            ArrowUp: "arrowup",
            ArrowDown: "arrowdown",
          } as Record<string, string>
        )[code];
  if (!key) return undefined;
  const mod = IS_MAC ? event.metaKey : event.ctrlKey;
  return [
    ...(mod ? ["mod"] : []),
    ...(IS_MAC && event.ctrlKey ? ["ctrl"] : []),
    ...(event.altKey ? ["alt"] : []),
    ...(event.shiftKey ? ["shift"] : []),
    key,
  ].join("+");
}

export function AppearancePage() {
  const { workspace, request } = useStore();
  const [notice, setNotice] = useState("");
  const [capturing, setCapturing] = useState<ShortcutId>();
  const [confirmReset, setConfirmReset] = useState(false);
  const preferences = workspace?.preferences ?? DEFAULT_PREFERENCES;

  async function save(next: Preferences, done = "") {
    const ack = await request({ type: "preferences_set", preferences: next });
    setNotice(ack.ok ? done : (ack.error ?? "Not saved."));
    return ack.ok;
  }
  const set = <K extends keyof Preferences>(key: K, value: Preferences[K]) =>
    void save({ ...preferences, [key]: value });

  useEffect(() => {
    if (!capturing) return;
    shortcutCapture.active = true;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setCapturing(undefined);
        setNotice("Shortcut unchanged.");
        return;
      }
      const combo = comboOf(event);
      if (!combo) return;
      const valid = KeyCombo.safeParse(combo);
      if (!valid.success) {
        setNotice("Use at least Ctrl, Alt or ⌘ with a letter, digit, arrow, Enter, Tab, \\, [ or ].");
        return;
      }
      const taken = takenBy(combo, preferences.shortcuts, capturing);
      setCapturing(undefined);
      if (taken) {
        setNotice(`That combo already runs "${taken}". Shortcut unchanged.`);
        return;
      }
      void save(
        { ...preferences, shortcuts: { ...preferences.shortcuts, [capturing]: combo } },
        "Shortcut saved.",
      );
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      shortcutCapture.active = false;
      window.removeEventListener("keydown", onKey, true);
    };
  });

  function exportFile() {
    const blob = new Blob([`${JSON.stringify(preferences, null, 2)}\n`], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "cockpit-preferences.json";
    link.click();
    URL.revokeObjectURL(link.href);
  }
  async function importFile(file: File) {
    let parsed: ReturnType<typeof Preferences.safeParse>;
    try {
      parsed = Preferences.safeParse(JSON.parse(await file.text()));
    } catch {
      setNotice("That file is not JSON. Nothing changed.");
      return;
    }
    if (!parsed.success) {
      setNotice(
        `That file is not a cockpit preferences file (${parsed.error.issues[0]?.message}). Nothing changed.`,
      );
      return;
    }
    await save(parsed.data, "Preferences imported.");
  }

  const radios = <K extends "theme" | "palette" | "density" | "lineLength">(key: K, legend: string) => (
    <fieldset className="appearance-group">
      <legend>{legend}</legend>
      {(Object.keys(LABELS[key]) as Preferences[K][]).map((value) => (
        <label key={value} className="check">
          <input
            type="radio"
            name={key}
            checked={preferences[key] === value}
            onChange={() => set(key, value)}
          />
          {(LABELS[key] as Record<string, string>)[value]}
        </label>
      ))}
    </fieldset>
  );

  return (
    <section className="panel notebook appearance" aria-labelledby="appearance-title">
      <h2 className="panel-title" id="appearance-title">
        Appearance
      </h2>
      <p className="muted">
        These choices are yours only and follow you to every window and device you use with this cockpit.
      </p>
      {radios("theme", "Theme")}
      {radios("palette", "Colours")}
      <label className="field">
        <span className="field-label">Text size: {Math.round(preferences.textScale * 100)}%</span>
        <input
          type="range"
          min={TEXT_SCALE_MIN}
          max={TEXT_SCALE_MAX}
          step={0.05}
          value={preferences.textScale}
          onChange={(event) => set("textScale", Number(event.target.value))}
        />
      </label>
      {radios("density", "Density")}
      {radios("lineLength", "Reading width")}
      <fieldset className="appearance-group">
        <legend>Accent colour</legend>
        {ACCENTS.map((accent) => (
          <label key={accent} className="check accent-choice" data-accent-swatch={accent}>
            <input
              type="radio"
              name="accent"
              checked={preferences.accent === accent}
              onChange={() => set("accent", accent)}
            />
            <span className="accent-swatch" aria-hidden="true" />
            {accent[0]?.toUpperCase()}
            {accent.slice(1)}
          </label>
        ))}
      </fieldset>
      <div className="field-row">
        <label className="field">
          <span className="field-label">Text font</span>
          <select
            value={preferences.uiFont}
            onChange={(event) => set("uiFont", event.target.value as Preferences["uiFont"])}
          >
            {Object.entries(LABELS.uiFont).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Code font</span>
          <select
            value={preferences.codeFont}
            onChange={(event) => set("codeFont", event.target.value as Preferences["codeFont"])}
          >
            {Object.entries(LABELS.codeFont).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="appearance-sample">
        The quick brown fox reads <code>run_start</code> at {Math.round(preferences.textScale * 100)}%.
      </p>

      <h3 className="panel-subtitle">Shortcuts</h3>
      <p className="muted">
        Change replaces all of a command's keys; Esc cancels. Go to tab 1–9 (Alt or Ctrl with a digit) stays
        fixed.
      </p>
      <table className="shortcut-table">
        <thead>
          <tr>
            <th scope="col">Command</th>
            <th scope="col">Keys</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {SHORTCUTS.map(({ id, title }) => (
            <tr key={id}>
              <th scope="row">{title}</th>
              <td>
                {capturing === id ? (
                  <span role="status">Press the new keys…</span>
                ) : (
                  combosFor(id, preferences.shortcuts).map((combo) => <Keys key={combo} combo={combo} />)
                )}
              </td>
              <td className="row-actions">
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={() => setCapturing(capturing === id ? undefined : id)}
                >
                  {capturing === id ? "Cancel" : "Change"}
                </button>
                {preferences.shortcuts[id] && (
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => {
                      const { [id]: _removed, ...rest } = preferences.shortcuts;
                      void save({ ...preferences, shortcuts: rest }, `${title}: default keys back.`);
                    }}
                  >
                    Use default
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 className="panel-subtitle">Keep or move your settings</h3>
      <div className="row-actions">
        <button type="button" className="button button-secondary" onClick={exportFile}>
          Export to a file
        </button>
        <label className="field">
          <span className="field-label">Import from a file</span>
          <input
            type="file"
            accept="application/json,.json"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importFile(file);
            }}
          />
        </label>
        <button
          type="button"
          className="button button-secondary"
          onClick={() =>
            confirmReset
              ? void save(DEFAULT_PREFERENCES, "Everything is back to the defaults.").then(() =>
                  setConfirmReset(false),
                )
              : setConfirmReset(true)
          }
        >
          {confirmReset ? "Confirm reset to defaults" : "Reset to defaults"}
        </button>
        {confirmReset && (
          <button type="button" className="button button-secondary" onClick={() => setConfirmReset(false)}>
            Keep my settings
          </button>
        )}
      </div>
      <p role="status">{notice}</p>
    </section>
  );
}
