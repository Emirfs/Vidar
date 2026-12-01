/**
 * Small helpers of the preview pane (ADR 0026): addresses typed in its bar, the page a pin belongs to, the
 * proxy's addresses as the upstream's, and an element's short name. The pins themselves are the service's
 * (`apps/service/src/ui-pins.ts`), which also writes the message Send to the agent sends.
 */
import type { UiElement, UiFlowStep, UiTweak } from "@cockpit/protocol";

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
