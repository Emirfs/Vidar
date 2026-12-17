/**
 * The look's controls (ADR 0046): Crisp or a glass palette, and for glass its glass, blur and wallpaper; the
 * chat layout, thinking, sidebar, density and corners. `LookControls` sits in the Appearance page;
 * `LookPopover` floats the same controls over the app from a button (the status bar's for now, the tab
 * strip's once the new shell lands). Changes save to the
 * service as preferences; a slider previews at once and saves when it rests.
 */
import {
  BLUR_MAX,
  DEFAULT_PREFERENCES,
  GLASS_MIN,
  LOOK_PALETTES,
  type Look,
  type Preferences,
} from "@vidar/protocol";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { msg, t } from "./i18n.tsx";
import { applyLook, CRISP_COLOURS, LOOK_COLOURS } from "./look.ts";
import { useStore } from "./store.tsx";

const SLIDER_REST_MS = 250;

type Choice<V> = readonly (readonly [V, string])[];

const WALLPAPER: Choice<boolean> = [
  [true, msg("Coloured")],
  [false, msg("Plain")],
];
const CHAT_STYLE: Choice<Look["chatStyle"]> = [
  ["reader", msg("Reader")],
  ["spine", msg("Spine")],
  ["console", msg("Console")],
];
const THINKING: Choice<Look["thinking"]> = [
  ["fold", msg("Folded")],
  ["open", msg("Unfolded")],
  ["hidden", msg("Hidden")],
];
const SIDEBAR: Choice<Look["sidebar"]> = [
  ["full", msg("Full")],
  ["rail", msg("Icons")],
  ["none", msg("Hidden")],
];
const DENSITY: Choice<Preferences["density"]> = [
  ["compact", msg("Compact")],
  ["comfortable", msg("Normal")],
  ["roomy", msg("Roomy")],
];
const CORNERS: Choice<Look["corners"]> = [
  [6, msg("Sharp")],
  [12, msg("Soft")],
  [18, msg("Round")],
];

function Segments<V extends string | number | boolean>({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: V;
  choices: Choice<V>;
  onChange: (value: V) => void;
}) {
  return (
    <fieldset className="look-row">
      <legend className="look-label">{label}</legend>
      <div className="look-seg">
        {choices.map(([choice, text]) => (
          <button
            key={String(choice)}
            type="button"
            aria-pressed={value === choice}
            onClick={() => onChange(choice)}
          >
            {t(text)}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** Every look control, saved as the user's preferences. */
export function LookControls() {
  const { workspace, request } = useStore();
  const preferences = workspace?.preferences ?? DEFAULT_PREFERENCES;
  /** A slider's value while it moves, ahead of the service's copy. */
  const [draft, setDraft] = useState<Look>();
  const timer = useRef<number>(undefined);
  const look = draft ?? preferences.look;
  const dark =
    preferences.theme === "dark" ||
    (preferences.theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);

  // The service's copy moved on (a save landed): drop the draft.
  const [saved, setSaved] = useState(preferences.look);
  if (saved !== preferences.look) {
    setSaved(preferences.look);
    setDraft(undefined);
  }
  useEffect(() => () => clearTimeout(timer.current), []);

  const save = (next: Preferences) => void request({ type: "preferences_set", preferences: next });
  const setLook = (patch: Partial<Look>) => {
    clearTimeout(timer.current);
    save({ ...preferences, look: { ...look, ...patch } });
  };
  /** Previews a slider at once and saves it when it rests. */
  const slide = (patch: Partial<Look>) => {
    const next = { ...look, ...patch };
    setDraft(next);
    applyLook(next, dark ? "dark" : "light");
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => save({ ...preferences, look: next }), SLIDER_REST_MS);
  };

  const crisp = dark ? CRISP_COLOURS.dark : CRISP_COLOURS.light;
  return (
    <div className="look-controls">
      {!dark && !look.crisp && (
        <p className="look-note">
          {t("The glass look shows in the dark theme.")}{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => save({ ...preferences, theme: "dark" })}
          >
            {t("Switch to dark")}
          </button>
        </p>
      )}
      <fieldset className="look-row">
        <legend className="look-label">{t("Colour")}</legend>
        <div className="look-palettes">
          <button
            type="button"
            className="look-crisp"
            aria-pressed={look.crisp}
            style={{
              background: `linear-gradient(90deg, ${crisp.ground} 34%, ${crisp.page} 34%)`,
              color: dark ? "#fff" : "#111113",
            }}
            onClick={() => setLook({ crisp: true })}
          >
            <i className="look-dot" style={{ color: crisp.accent }} />
            {t(CRISP_COLOURS.name)}
          </button>
          {LOOK_PALETTES.map((palette) => {
            const c = LOOK_COLOURS[palette];
            return (
              <button
                key={palette}
                type="button"
                aria-pressed={!look.crisp && look.palette === palette}
                style={{
                  background: `radial-gradient(60px 40px at 20% 20%, ${c.w1}, transparent), radial-gradient(60px 40px at 90% 90%, ${c.w2}, transparent), ${c.ground}`,
                }}
                onClick={() => setLook({ crisp: false, palette })}
              >
                <i className="look-dot" style={{ color: c.accent }} />
                {t(c.name)}
              </button>
            );
          })}
        </div>
      </fieldset>
      {/* Crisp is solid and still: glass, blur and wallpaper belong to the glass palettes. */}
      {!look.crisp && dark && (
        <>
          <label className="look-row">
            <span className="look-label">{t("Glass (more solid to the right)")}</span>
            <input
              type="range"
              min={GLASS_MIN}
              max={1}
              step={0.05}
              value={look.glass}
              onChange={(event) => slide({ glass: Number(event.target.value) })}
            />
          </label>
          <label className="look-row">
            <span className="look-label">
              {look.blur === 0 ? t("Blur: off (lightest on the graphics card)") : t("Blur")}
            </span>
            <input
              type="range"
              min={0}
              max={BLUR_MAX}
              step={2}
              value={look.blur}
              onChange={(event) => slide({ blur: Number(event.target.value) })}
            />
          </label>
          <Segments
            label={t("Background")}
            value={look.wallpaper}
            choices={WALLPAPER}
            onChange={(wallpaper) => setLook({ wallpaper })}
          />
        </>
      )}
      <Segments
        label={t("Chat layout")}
        value={look.chatStyle}
        choices={CHAT_STYLE}
        onChange={(chatStyle) => setLook({ chatStyle })}
      />
      <Segments
        label={t("Thinking")}
        value={look.thinking}
        choices={THINKING}
        onChange={(thinking) => setLook({ thinking })}
      />
      <Segments
        label={t("Sidebar")}
        value={look.sidebar}
        choices={SIDEBAR}
        onChange={(sidebar) => setLook({ sidebar })}
      />
      <Segments
        label={t("Density")}
        value={preferences.density}
        choices={DENSITY}
        onChange={(density) => save({ ...preferences, density })}
      />
      <Segments
        label={t("Corners")}
        value={look.corners}
        choices={CORNERS}
        onChange={(corners) => setLook({ corners })}
      />
    </div>
  );
}

/** The look's controls as a panel over the app; Esc or a click outside closes it. */
export function LookPopover({ onClose }: { onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !(target as Element).closest?.("[data-look-trigger]"))
        onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [onClose]);
  return createPortal(
    <div ref={panel} className="look-popover" role="dialog" aria-label={t("Look")}>
      <h3>
        {t("Look")}
        <button type="button" className="icon-button" aria-label={t("Close")} onClick={onClose}>
          ✕
        </button>
      </h3>
      <LookControls />
    </div>,
    document.body,
  );
}
