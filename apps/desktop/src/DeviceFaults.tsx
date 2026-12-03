/**
 * A box's own fault codes (ESP 0.7.0+, `@vidar/devices` FAULTS) and the ESP's view of its STM32, for the
 * device pane: what is wrong now, since when, what it means and where to look first.
 */
import type { DeviceFault, DeviceSummary } from "@vidar/protocol";
import { msg, t } from "./i18n.tsx";
import { timeAgo, useNow } from "./ui.tsx";

/**
 * The catalog's texts, marked for translation here (DeviceFaults.test.ts keeps them equal to
 * `@vidar/devices` FAULTS, where the service and the agent read them).
 */
export const FAULT_TEXT: Readonly<Record<string, { title: string; hint: string }>> = {
  F01: {
    title: msg("The STM32 does not answer"),
    hint: msg(
      "Its supply (does it come from the air conditioner?) and the ESP IO4/IO5 to STM UART wires. The ESP tries one NRST pulse every 30 min.",
    ),
  },
  F02: {
    title: msg("The STM32 waits in its bootloader with no bootable app"),
    hint: msg(
      "The last update probably failed. The ESP puts its last good app back by itself (see F03/F04).",
    ),
  },
  F03: {
    title: msg("The ESP could not put the last good STM app back"),
    hint: msg(
      "The detail names the step: enter → the NRST wire, write/commit → the UART, health → the app itself.",
    ),
  },
  F04: {
    title: msg("No last good STM app stored on the ESP"),
    hint: msg("Install an STM app from Vidar: every confirmed update is kept on the ESP as its good copy."),
  },
  F05: {
    title: msg("The STM app hung and its watchdog restarted it"),
    hint: msg("If it repeats, a firmware bug: look at what was sent just before."),
  },
  F06: {
    title: msg("Corrupted lines between the ESP and the STM32"),
    hint: msg("Cable length, noise, a shared ground."),
  },
  F07: {
    title: msg("The ESP does not know its STM board"),
    hint: msg("STM updates are refused until it is set; Vidar sets it from the device's board kind."),
  },
  F08: {
    title: msg("The STM app is for another board than the one set"),
    hint: msg("A wrong board setting or a wrong image. STM updates are refused meanwhile."),
  },
  F09: {
    title: msg("A new ESP image failed and the previous one runs again"),
    hint: msg("The detail says which version went back."),
  },
  F10: {
    title: msg("The ESP restarted after a crash"),
    hint: msg("The detail gives the reason; brownout means the supply dipped."),
  },
  F11: {
    title: msg("Weak Wi-Fi for 5 minutes"),
    hint: msg("Antenna direction, where the box sits, a closer access point."),
  },
};

const CRITICAL = new Set(["F01", "F02", "F03", "F08"]);

export function faultTitle(fault: DeviceFault): string {
  const text = FAULT_TEXT[fault.code];
  return text ? t(text.title) : fault.name.replace(/_/g, " ");
}

/** A chip for the pane's header: how many faults are active. */
export function FaultChip({ device }: { device: DeviceSummary }) {
  const faults = device.info?.faults ?? [];
  if (faults.length === 0) return null;
  return (
    <span className="dp-chip" data-warn title={faults.map((f) => `${f.code} ${faultTitle(f)}`).join("\n")}>
      {faults.length === 1 ? faults[0]?.code : t("{count} faults", { count: faults.length })}
    </span>
  );
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** The STM32 as the ESP last saw it: app version and whether it answers, its board and its stored good copy. */
export function StmTile({ device }: { device: DeviceSummary }) {
  const stm = device.info?.stm;
  if (!stm) return null;
  const bootloader = typeof stm.bootloader === "object" && stm.bootloader !== null;
  const value = bootloader
    ? t("bootloader")
    : stm.alive === true
      ? (text(stm.version) ?? t("answers"))
      : t("silent");
  const note = [
    text(stm.board) ?? t("board not set"),
    text(stm.good_version) && t("good copy {version}", { version: String(stm.good_version) }),
    stm.watch === false && t("watch off"),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="dp-tile" data-weak={stm.alive !== true ? true : undefined}>
      <span className="dp-tile-name">STM32</span>
      <span className="dp-tile-value">{value}</span>
      <span
        className="dp-tile-note muted"
        title={
          text(stm.reset_cause) ? t("last reset: {cause}", { cause: String(stm.reset_cause) }) : undefined
        }
      >
        {note}
      </span>
    </div>
  );
}

/** The active faults, worst first, each with its detail, since when, and where to look. */
export function FaultList({ device }: { device: DeviceSummary }) {
  const now = useNow(30_000);
  const faults = [...(device.info?.faults ?? [])].sort(
    (a, b) => Number(CRITICAL.has(b.code)) - Number(CRITICAL.has(a.code)) || a.code.localeCompare(b.code),
  );
  if (faults.length === 0) return null;
  return (
    <section className="dp-faults" aria-label={t("Faults")}>
      {faults.map((fault) => {
        const hint = FAULT_TEXT[fault.code]?.hint;
        return (
          <div
            className="dp-fault"
            key={fault.code}
            data-critical={CRITICAL.has(fault.code) || undefined}
            title={hint ? t(hint) : undefined}
          >
            <span className="dp-fault-code mono">{fault.code}</span>
            <div className="dp-fault-body">
              <span className="dp-fault-title">
                {faultTitle(fault)}
                {fault.detail ? <span className="muted"> · {fault.detail}</span> : null}
              </span>
              {hint && <span className="dp-fault-hint muted">{t(hint)}</span>}
            </div>
            {fault.since && <span className="dp-fault-since muted">{timeAgo(fault.since, now)}</span>}
          </div>
        );
      })}
    </section>
  );
}
