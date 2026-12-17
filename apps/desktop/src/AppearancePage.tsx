import {
  ACCENTS,
  DEFAULT_PREFERENCES,
  KeyCombo,
  LANGUAGES,
  Preferences,
  TEXT_SCALE_MAX,
  TEXT_SCALE_MIN,
} from "@vidar/protocol";
import { useEffect, useState } from "react";
import { LANGUAGE_NAMES, msg, t } from "./i18n.tsx";
import { TerminalIcon } from "./icons.tsx";
import { IS_MAC, Keys } from "./keys.tsx";
import { LookControls } from "./LookPopover.tsx";
import { onRail, RAIL_PLACES } from "./railPlaces.ts";
import { combosFor, SHORTCUTS, type ShortcutId, shortcutCapture, takenBy } from "./shortcuts.ts";
import { useStore } from "./store.tsx";

/** Each accent's name; "auto" is the palette's own. */
const ACCENT_LABEL: Record<(typeof ACCENTS)[number], string> = {
  auto: msg("Auto"),
  blue: msg("Blue"),
  green: msg("Green"),
  violet: msg("Violet"),
  orange: msg("Orange"),
  rose: msg("Rose"),
  graphite: msg("Graphite"),
};

const LABELS = {
  theme: { system: msg("Follow the system"), light: msg("Light"), dark: msg("Dark") },
  /** The light theme's colours when the look is not Crisp; the dark theme wears the look's palette. */
  palette: {
    bone: msg("Vidar: calm neutral greys, the design line's colours"),
    graphite: msg("Graphite: neutral greys"),
    slate: msg("Slate: blue-grey with indigo"),
    black: msg("Black: true black, green accent"),
    sand: msg("Sand: warm paper with teal"),
  },
  lineLength: {
    narrow: msg("Narrow (about 62 characters)"),
    medium: msg("Medium (about 72)"),
    wide: msg("Wide (about 92)"),
  },
  uiFont: {
    geist: msg("Geist"),
    system: msg("System"),
    legible: msg("Extra legible (Verdana)"),
    serif: msg("Serif"),
  },
  codeFont: { geist: msg("Geist Mono"), system: msg("System monospace") },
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
            Period: ".",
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

const PREVIEW_CODE = `// App.tsx
import { Sidebar } from "./Sidebar.tsx";`;

/**
 * A few lines of a conversation drawn with the app's own classes (the user's bubble, the agent's narration,
 * a tool row, the answer with code), so every choice above shows here the moment it is made.
 */
function AppearancePreview({ percent }: { percent: number }) {
  return (
    <figure className="appearance-preview">
      <figcaption>{t("Preview at {percent}%", { percent })}</figcaption>
      <ol className="chat-thread" inert>
        <li className="chat-msg chat-msg-user">
          <div className="chat-bubble">{t("Why does the build fail?")}</div>
        </li>
        <li className="chat-msg chat-msg-assistant">
          <div className="markdown">
            <p>{t("Let me look at the last build.")}</p>
          </div>
        </li>
        <li className="chat-event">
          <details className="tool" data-kind="shell" data-state="done">
            <summary>
              <span className="tool-icon" aria-hidden="true">
                <TerminalIcon />
              </span>
              <span className="tool-name">Bash</span>
              <code className="tool-input">bun run build</code>
            </summary>
          </details>
        </li>
        <li className="chat-msg chat-msg-assistant">
          <div className="markdown">
            <p>{t("An import points to a file that was renamed. The fix is one line:")}</p>
            <pre>
              <code>{PREVIEW_CODE}</code>
            </pre>
          </div>
        </li>
      </ol>
    </figure>
  );
}

export function AppearancePage() {
  const { workspace, request } = useStore();
  const [notice, setNotice] = useState("");
  const [capturing, setCapturing] = useState<ShortcutId>();
  const [confirmReset, setConfirmReset] = useState(false);
  const preferences = workspace?.preferences ?? DEFAULT_PREFERENCES;
  const owner = (workspace?.team.me.role ?? "owner") === "owner";

  async function save(next: Preferences, done = "") {
    const ack = await request({ type: "preferences_set", preferences: next });
    setNotice(ack.ok ? done : (ack.error ?? t("Not saved.")));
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
        setNotice(t("Shortcut unchanged."));
        return;
      }
      const combo = comboOf(event);
      if (!combo) return;
      const valid = KeyCombo.safeParse(combo);
      if (!valid.success) {
        setNotice(
          t("Use at least Ctrl, Alt or ⌘ with a letter, digit, arrow, Enter, Tab, \\, [, ] or a period."),
        );
        return;
      }
      const taken = takenBy(combo, preferences.shortcuts, capturing);
      setCapturing(undefined);
      if (taken) {
        setNotice(t("That combo already runs “{command}”. Shortcut unchanged.", { command: t(taken) }));
        return;
      }
      void save(
        { ...preferences, shortcuts: { ...preferences.shortcuts, [capturing]: combo } },
        t("Shortcut saved."),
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
    link.download = "vidar-preferences.json";
    link.click();
    URL.revokeObjectURL(link.href);
  }
  async function importFile(file: File) {
    let parsed: ReturnType<typeof Preferences.safeParse>;
    try {
      parsed = Preferences.safeParse(JSON.parse(await file.text()));
    } catch {
      setNotice(t("That file is not JSON. Nothing changed."));
      return;
    }
    if (!parsed.success) {
      setNotice(
        t("That file is not a Vidar preferences file ({reason}). Nothing changed.", {
          reason: parsed.error.issues[0]?.message ?? "",
        }),
      );
      return;
    }
    await save(parsed.data, t("Preferences imported."));
  }

  const radios = <K extends "theme" | "lineLength">(key: K, legend: string) => (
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
          {t((LABELS[key] as Record<string, string>)[value] as string)}
        </label>
      ))}
    </fieldset>
  );

  return (
    <section className="panel notebook appearance" aria-labelledby="appearance-title">
      <h2 className="panel-title" id="appearance-title">
        {t("Appearance")}
      </h2>
      <p className="muted">
        {t("These choices are yours only and follow you to every window and device you use with this Vidar.")}
      </p>
      <fieldset className="appearance-group">
        <legend>{t("Language")}</legend>
        {LANGUAGES.map((code) => (
          <label key={code} className="check" lang={code}>
            <input
              type="radio"
              name="language"
              checked={preferences.language === code}
              onChange={() => set("language", code)}
            />
            {LANGUAGE_NAMES[code]}
          </label>
        ))}
      </fieldset>
      {radios("theme", t("Theme"))}
      <h3 className="panel-subtitle">{t("Look")}</h3>
      <LookControls />
      <fieldset className="appearance-group">
        <legend>{t("Colours in the light theme")}</legend>
        <label className="check">
          <input
            type="radio"
            name="palette"
            checked={preferences.look.crisp}
            onChange={() => set("look", { ...preferences.look, crisp: true })}
          />
          {t("Crisp: white and near-white, hairlines (the dark theme turns Crisp too)")}
        </label>
        {(Object.keys(LABELS.palette) as Preferences["palette"][]).map((value) => (
          <label key={value} className="check">
            <input
              type="radio"
              name="palette"
              checked={!preferences.look.crisp && preferences.palette === value}
              onChange={() =>
                void save({ ...preferences, palette: value, look: { ...preferences.look, crisp: false } })
              }
            />
            {t(LABELS.palette[value])}
          </label>
        ))}
      </fieldset>
      <fieldset className="appearance-group">
        <legend>{t("Places in the rail")}</legend>
        {RAIL_PLACES.filter((place) => owner || !place.ownerOnly).map((place) => (
          <label key={place.id} className="check">
            <input
              type="checkbox"
              checked={onRail(place.id, preferences.look.places)}
              onChange={(event) =>
                set("look", {
                  ...preferences.look,
                  places: { ...preferences.look.places, [place.id]: event.target.checked },
                })
              }
            />
            {t(place.label)}
          </label>
        ))}
      </fieldset>
      <p className="muted">{t("A place off the rail still opens from Ctrl+K and from links.")}</p>
      <label className="field">
        <span className="field-label">
          {t("Text size: {percent}%", { percent: Math.round(preferences.textScale * 100) })}
        </span>
        <input
          type="range"
          min={TEXT_SCALE_MIN}
          max={TEXT_SCALE_MAX}
          step={0.05}
          value={preferences.textScale}
          onChange={(event) => set("textScale", Number(event.target.value))}
        />
      </label>
      {radios("lineLength", t("Reading width"))}
      <fieldset className="appearance-group">
        <legend>{t("Accent colour")}</legend>
        {ACCENTS.map((accent) => (
          <label key={accent} className="check accent-choice" data-accent-swatch={accent}>
            <input
              type="radio"
              name="accent"
              checked={preferences.accent === accent}
              onChange={() => set("accent", accent)}
            />
            <span className="accent-swatch" aria-hidden="true" />
            {t(ACCENT_LABEL[accent])}
          </label>
        ))}
      </fieldset>
      <div className="field-row">
        <label className="field">
          <span className="field-label">{t("Text font")}</span>
          <select
            value={preferences.uiFont}
            onChange={(event) => set("uiFont", event.target.value as Preferences["uiFont"])}
          >
            {Object.entries(LABELS.uiFont).map(([value, label]) => (
              <option key={value} value={value}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">{t("Code font")}</span>
          <select
            value={preferences.codeFont}
            onChange={(event) => set("codeFont", event.target.value as Preferences["codeFont"])}
          >
            {Object.entries(LABELS.codeFont).map(([value, label]) => (
              <option key={value} value={value}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <AppearancePreview percent={Math.round(preferences.textScale * 100)} />

      <h3 className="panel-subtitle">{t("Shortcuts")}</h3>
      <p className="muted">
        {t(
          "Change replaces all of a command's keys; Esc cancels. Go to tab 1–9 (Alt or Ctrl with a digit) stays fixed.",
        )}
      </p>
      <table className="shortcut-table">
        <thead>
          <tr>
            <th scope="col">{t("Command")}</th>
            <th scope="col">{t("Keys")}</th>
            <th scope="col">
              <span className="sr-only">{t("Actions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {SHORTCUTS.map(({ id, title }) => (
            <tr key={id}>
              <th scope="row">{t(title)}</th>
              <td>
                {capturing === id ? (
                  <span role="status">{t("Press the new keys…")}</span>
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
                  {capturing === id ? t("Cancel") : t("Change")}
                </button>
                {preferences.shortcuts[id] && (
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => {
                      const { [id]: _removed, ...rest } = preferences.shortcuts;
                      void save(
                        { ...preferences, shortcuts: rest },
                        t("{title}: default keys back.", { title: t(title) }),
                      );
                    }}
                  >
                    {t("Use default")}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 className="panel-subtitle">{t("Keep or move your settings")}</h3>
      <div className="row-actions">
        <button type="button" className="button button-secondary" onClick={exportFile}>
          {t("Export to a file")}
        </button>
        <label className="field">
          <span className="field-label">{t("Import from a file")}</span>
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
              ? void save(DEFAULT_PREFERENCES, t("Everything is back to the defaults.")).then(() =>
                  setConfirmReset(false),
                )
              : setConfirmReset(true)
          }
        >
          {confirmReset ? t("Confirm reset to defaults") : t("Reset to defaults")}
        </button>
        {confirmReset && (
          <button type="button" className="button button-secondary" onClick={() => setConfirmReset(false)}>
            {t("Keep my settings")}
          </button>
        )}
      </div>
      <p role="status">{notice}</p>
    </section>
  );
}
