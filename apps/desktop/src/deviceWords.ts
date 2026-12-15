/**
 * A box's state in plain words for people: the status line at the top of its pane, its signal as a word, and
 * the events of its home in sentences. Pure, so the words are tested without a window.
 */
import type { DeviceSummary, HomeEvent } from "@vidar/protocol";
import { faultTitle } from "./DeviceFaults.tsx";
import { t } from "./i18n.tsx";
import { timeAgo } from "./ui.tsx";

/** Good news, bad news, or neither: how a part of the line or an event is coloured. */
export type Tone = "good" | "bad" | "plain";

/** Wi-Fi strength from dBm in a word; "unknown" when the board did not say. */
export function signalWord(rssi: number | undefined): string {
  if (rssi === undefined) return t("Signal unknown");
  if (rssi >= -60) return t("Strong signal");
  if (rssi >= -70) return t("Good signal");
  if (rssi >= -80) return t("Weak signal");
  return t("Very weak signal");
}

/**
 * The status line's parts: online (or offline and when it was last seen), the software version, the signal
 * while online, and its faults: none, the one fault's text, or how many.
 */
export function statusLine(
  device: Pick<DeviceSummary, "online" | "lastSeen" | "info">,
  now = Date.now(),
): { text: string; tone: Tone }[] {
  const info = device.info;
  const parts: { text: string; tone: Tone }[] = [
    device.online
      ? { text: t("Online"), tone: "good" }
      : {
          text: device.lastSeen
            ? t("Offline, last seen {time}", { time: timeAgo(device.lastSeen, now) })
            : t("Offline, never seen"),
          tone: "bad",
        },
  ];
  if (info?.firmware)
    parts.push({ text: t("Software {version}", { version: info.firmware }), tone: "plain" });
  if (device.online)
    parts.push({
      text: signalWord(info?.rssi),
      tone: info?.rssi !== undefined && info.rssi < -80 ? "bad" : "plain",
    });
  const faults = info?.faults ?? [];
  const [first] = faults;
  parts.push(
    first === undefined
      ? { text: t("No faults"), tone: "good" }
      : {
          text: faults.length === 1 ? faultTitle(first) : t("{count} faults", { count: faults.length }),
          tone: "bad",
        },
  );
  return parts;
}

/**
 * The status line as one sentence, for a box's card: offline and when it was last seen; online with what is
 * wrong (its faults, its STM32 silent); else online with its software and signal.
 */
export function statusSentence(
  device: Pick<DeviceSummary, "online" | "lastSeen" | "info">,
  now = Date.now(),
): string {
  const [first, ...rest] = statusLine(device, now);
  if (!device.online || !first) return first?.text ?? "";
  const faults = device.info?.faults ?? [];
  const [fault] = faults;
  if (fault)
    return t("Online, but: {problem}", {
      problem: faults.length === 1 ? faultTitle(fault) : t("{count} faults", { count: faults.length }),
    });
  if (device.info?.status?.stmError) return t("Online, but: {problem}", { problem: t("STM32 silent") });
  return [first, ...rest.filter((part) => part.tone !== "good")].map((part) => part.text).join(" · ");
}

const num = (value: unknown) => (typeof value === "number" ? value : undefined);
const str = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** One event of the box's home in a sentence, a detail line and its tone. */
export function eventText(event: HomeEvent): { text: string; detail?: string; tone: Tone } {
  const data = event.data;
  switch (event.name) {
    case "online": {
      const rssi = num(data.rssi);
      const detail = [
        str(data.ssid),
        rssi === undefined ? undefined : signalWord(rssi),
        str(data.fw) && t("Software {version}", { version: str(data.fw) as string }),
      ]
        .filter(Boolean)
        .join(" · ");
      return { text: t("Came online"), ...(detail ? { detail } : {}), tone: "good" };
    }
    case "offline": {
      const silent = num(data.silentMs);
      return {
        text: t("Went offline"),
        ...(silent === undefined
          ? {}
          : { detail: t("No word for {minutes} min", { minutes: Math.round(silent / 60_000) }) }),
        tone: "bad",
      };
    }
    case "fault": {
      const code = str(data["fault.code"]) ?? "";
      const name = faultTitle({ code, name: str(data["fault.name"]) ?? code });
      const detail = str(data["fault.detail"]);
      return data["fault.active"] === false
        ? { text: t("Fault cleared: {fault}", { fault: name }), tone: "good" }
        : { text: t("Fault: {fault}", { fault: name }), ...(detail ? { detail } : {}), tone: "bad" };
    }
    case "firmware": {
      const what = [str(data.kind)?.toUpperCase(), str(data.version)].filter(Boolean).join(" ");
      const stage = str(data.stage);
      if (data.ok === true) return { text: t("Software updated: {what}", { what }), tone: "good" };
      if (data.ok === false)
        return {
          text: t("Software update failed: {what}", { what }),
          ...(stage ? { detail: stage } : {}),
          tone: "bad",
        };
      return {
        text: t("Software update: {what}", { what }),
        ...(stage ? { detail: stage } : {}),
        tone: "plain",
      };
    }
    case "restart":
    case "stm_restarted": {
      const cause = str(data.cause) ?? str(data.reason);
      return {
        text: event.name === "restart" ? t("The board restarted") : t("The STM32 restarted"),
        ...(cause ? { detail: cause } : {}),
        tone: "plain",
      };
    }
    case "stm_recovery":
      return data["result.ok"] === true
        ? { text: t("The STM32 app was put back"), tone: "good" }
        : {
            text: t("Putting the STM32 app back failed"),
            ...(str(data["result.error"])
              ? { detail: (str(data["result.error"]) as string).replace(/_/g, " ") }
              : {}),
            tone: "bad",
          };
    case "usb_host":
      return { text: data.connected ? t("USB plugged in") : t("USB unplugged"), tone: "plain" };
    case "label":
      return {
        text: t("Labeled {key}: {value}", { key: str(data.key) ?? "?", value: str(data.value) ?? "?" }),
        tone: "plain",
      };
    default:
      return { text: event.name.replace(/_/g, " "), tone: "plain" };
  }
}
