/**
 * Small helpers of the preview pane (ADR 0026): addresses typed in its bar, the page a pin belongs to, the
 * proxy's addresses as the upstream's, and an element's short name. The pins themselves are the service's
 * (`apps/service/src/ui-pins.ts`), which also writes the message Send to the agent sends.
 */
import type { UiElement, UiFlowStep, UiTweak } from "@vidar/protocol";

/** An element the owner picked in the page, as the bridge (`apps/service/src/ui-bridge.ts`) describes it. */
export type PickedElement = UiElement;

/** The pane's widths: the pane's own, a desktop's (scaled down to fit), a tablet's and a phone's. */
export type PreviewWidth = "full" | "desktop" | "tablet" | "phone";
export const WIDTH_PX: Record<PreviewWidth, number | undefined> = {
  full: undefined,
  desktop: 1280,
  tablet: 768,
  phone: 390,
};

/** A device the pane draws the page in, like an emulator: its kind (for its frame) and its viewport. */
export interface PreviewDevice {
  kind: Exclude<PreviewWidth, "full">;
  width: number;
  height: number;
}

/** The viewport each device width stands for: the desktop app's window, a tablet and a phone upright. */
export const DEVICE_HEIGHT: Record<PreviewDevice["kind"], number> = {
  desktop: 800,
  tablet: 1024,
  phone: 844,
};

/**
 * The device to draw for a width choice, or for a width the agent tries (`forced`): undefined for the pane's
 * own width. A tried width takes the frame and height of the nearest device.
 */
export function previewDevice(choice: PreviewWidth, forced?: number): PreviewDevice | undefined {
  if (forced !== undefined) {
    const kind = forced >= 1024 ? "desktop" : forced >= 600 ? "tablet" : "phone";
    return { kind, width: forced, height: DEVICE_HEIGHT[kind] };
  }
  const width = WIDTH_PX[choice];
  return choice === "full" || width === undefined
    ? undefined
    : { kind: choice, width, height: DEVICE_HEIGHT[choice] };
}

/** Room around the device on the stage, and under it for its caption. */
export const STAGE_GAP = 20;
export const CAPTION_HEIGHT = 26;
/** What each device's frame adds around its viewport: a bezel on each side and a title bar on top. */
export const DEVICE_CHROME: Record<PreviewDevice["kind"], { bezel: number; bar: number }> = {
  desktop: { bezel: 1, bar: 32 },
  tablet: { bezel: 12, bar: 0 },
  phone: { bezel: 10, bar: 0 },
};

/**
 * The device's frame size and the scale that fits it whole on a stage of `stage` pixels (never above 1), so
 * the page keeps the device's shape instead of the pane's.
 */
export function fitDevice(
  device: PreviewDevice,
  stage: { width: number; height: number } | undefined,
): { width: number; height: number; scale: number } {
  const { bezel, bar } = DEVICE_CHROME[device.kind];
  const width = device.width + 2 * bezel;
  const height = device.height + 2 * bezel + bar;
  if (!stage || stage.width <= 0 || stage.height <= 0) return { width, height, scale: 1 };
  const room = {
    width: Math.max(1, stage.width - 2 * STAGE_GAP),
    height: Math.max(1, stage.height - 2 * STAGE_GAP - CAPTION_HEIGHT),
  };
  const scale = Math.min(1, room.width / width, room.height / height);
  return { width, height, scale: Math.max(0.1, scale) };
}

/**
 * What was typed in the address bar, as an address: `5173` or `:5173` is that port on localhost, a bare host
 * gets `http://`. Undefined when it is no http(s) address.
 */
export function normalizeAddress(typed: string): string | undefined {
  let value = typed.trim();
  if (value === "") return undefined;
  if (/^:?\d{2,5}(\/.*)?$/.test(value)) value = `localhost${value.startsWith(":") ? "" : ":"}${value}`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The page an address is on, for pins: its origin and path, without the query or fragment. An artifact
 * shown in the preview (`/artifacts/<token>?artifact=<id>`) is `artifact:<id>`, whichever version shows.
 */
export function pageOf(address: string): string {
  try {
    const url = new URL(address);
    const artifact = url.pathname.startsWith("/artifacts/") ? url.searchParams.get("artifact") : null;
    if (artifact) return `artifact:${artifact}`;
    return url.origin + url.pathname;
  } catch {
    return address;
  }
}

/** A proxy address (`http://127.0.0.1:<port>/x`) as the upstream address it stands for. */
export function toUpstream(address: string, proxyOrigin: string, upstreamOrigin: string): string {
  return address === proxyOrigin || address.startsWith(`${proxyOrigin}/`)
    ? upstreamOrigin + address.slice(proxyOrigin.length)
    : address;
}

/** An upstream address (or a path) as the same address on the proxy, for the frame to go to. */
export function toProxy(address: string, proxyOrigin: string, upstreamOrigin: string): string {
  if (address.startsWith("/")) return proxyOrigin + address;
  return address === upstreamOrigin || address.startsWith(`${upstreamOrigin}/`)
    ? proxyOrigin + address.slice(upstreamOrigin.length)
    : address;
}

/** A short name for an element: `button#save`, `div.card.wide`, `a`. */
export function elementName(element: Pick<UiElement, "tag" | "id" | "classes">): string {
  if (element.id) return `${element.tag}#${element.id}`;
  return element.classes.length > 0 ? `${element.tag}.${element.classes.slice(0, 3).join(".")}` : element.tag;
}

/** The address that shows an artifact's preview page in the preview pane, with the bridge. */
export function artifactAddress(serviceHttp: string, token: string, artifactId: string): string {
  return `${serviceHttp}/artifacts/${token}?bridge=1&artifact=${encodeURIComponent(artifactId)}`;
}

/** The artifact an address in the preview shows, if it is one. */
export function artifactOf(address: string | undefined): string | undefined {
  if (!address) return undefined;
  try {
    const url = new URL(address);
    return url.pathname.startsWith("/artifacts/")
      ? (url.searchParams.get("artifact") ?? undefined)
      : undefined;
  } catch {
    return undefined;
  }
}

/** `rgb(217, 119, 87)` as `#d97757`, for a colour picker; undefined for anything else. */
export function hexOf(color: string): string | undefined {
  const found = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(color.trim());
  if (!found) return /^#[0-9a-f]{6}$/i.test(color.trim()) ? color.trim() : undefined;
  return `#${found
    .slice(1, 4)
    .map((n) => Number(n).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** What was tried that differs from what the element had: the pin's wanted values. */
export function tweaksOf(element: UiElement, tried: Record<string, string>): UiTweak[] {
  return Object.entries(tried).flatMap(([property, to]) => {
    const from = property === "text" ? element.text : (element.computed?.[property] ?? "");
    return to.trim() !== "" && to !== from ? [{ property, from, to }] : [];
  });
}

/**
 * A recorded step added to a recording: typing into the same field again replaces the text typed before,
 * so a field edited twice is one step.
 */
export function withStep(steps: readonly UiFlowStep[], step: UiFlowStep): UiFlowStep[] {
  const last = steps.at(-1);
  if (last && step.op === "type" && last.op === "type" && last.selector === step.selector)
    return [...steps.slice(0, -1), step];
  return [...steps, step];
}
