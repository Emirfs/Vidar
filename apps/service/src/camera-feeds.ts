/**
 * Device cameras (ADR 0035 phase 5): an ESP32-CAM's MJPEG stream or snapshot address on the service
 * computer's network, kept in the device home's `.vidar/device.json`. The app never loads a camera's address
 * itself: the desktop app's policy allows pictures only from itself, and a phone away from home cannot reach
 * the LAN. So the service passes each camera through at `/camera/<token>/<deviceId>/<index>` on its own
 * listeners. The token is random for each start of the service and reaches only the owner (in
 * `DeviceSummary.cameras`), so a web page cannot guess the address and show the owner's camera. A
 * snapshot saves one frame (the first whole JPEG of a stream) in the home's `camera/`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CameraFeed, HomeFileContent } from "@vidar/protocol";
import { type DeviceHomes, slugOf } from "./device-homes.ts";
import { RequestError } from "./runs.ts";

export const CAMERA_PATH = "/camera/";
/** How long a snapshot may take, and how much of a stream it reads looking for one frame. */
const SNAPSHOT_MS = 10_000;
const SNAPSHOT_BYTES = 4 * 1024 * 1024;

export interface CameraFeedsDeps {
  homes: DeviceHomes;
  devices: { get(deviceId: string): { id: string; label: string } | undefined };
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
}

/** The first whole JPEG (FF D8 … FF D9) in bytes, or undefined. */
export function firstJpeg(bytes: Uint8Array): Uint8Array | undefined {
  let start = -1;
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (start < 0 && bytes[i] === 0xff && bytes[i + 1] === 0xd8) start = i;
    else if (start >= 0 && bytes[i] === 0xff && bytes[i + 1] === 0xd9) return bytes.slice(start, i + 2);
  }
  return undefined;
}

export class CameraFeeds {
  readonly #token = crypto.randomUUID().replaceAll("-", "");
  readonly #fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly #now: () => number;

  constructor(private readonly deps: CameraFeedsDeps) {
    this.#fetch = deps.fetch ?? ((url, init) => fetch(url, init));
    this.#now = deps.now ?? Date.now;
  }

  /** The device's cameras with the path that shows each through the service. */
  feeds(deviceId: string): (CameraFeed & { view: string })[] {
    return this.#stored(deviceId).map((feed, index) => ({
      ...feed,
      view: `${CAMERA_PATH}${this.#token}/${encodeURIComponent(deviceId)}/${index}`,
    }));
  }

  set(deviceId: string, cameras: CameraFeed[]): void {
    if (!this.deps.devices.get(deviceId)) throw new RequestError("This device was removed from Vidar.");
    if (!this.deps.homes.pathOf(deviceId)) throw new RequestError("This device has no home folder yet.");
    this.deps.homes.setCameras(deviceId, cameras);
  }

  #stored(deviceId: string): CameraFeed[] {
    return this.deps.homes.cameras(deviceId).map((camera) => ({
      name: camera.name,
      url: camera.url,
      kind: camera.kind === "snapshot" ? "snapshot" : "stream",
    }));
  }

  #feed(deviceId: string, index: number): CameraFeed {
    const feed = this.#stored(deviceId)[index];
    if (!feed) throw new RequestError("That camera is not set up on this device.");
    return feed;
  }

  /** Passes a camera through for `/camera/<token>/<deviceId>/<index>`; undefined for other paths. */
  serve(pathname: string, signal?: AbortSignal): Promise<Response> | undefined {
    if (!pathname.startsWith(CAMERA_PATH)) return undefined;
    const [token, device, index] = pathname.slice(CAMERA_PATH.length).split("/");
    if (token !== this.#token || !device || index === undefined)
      return Promise.resolve(new Response("Not found.", { status: 404 }));
    const deviceId = decodeURIComponent(device);
    const feed = this.#stored(deviceId)[Number(index)];
    if (!feed) return Promise.resolve(new Response("No such camera.", { status: 404 }));
    return this.#fetch(feed.url, { ...(signal ? { signal } : {}), redirect: "follow" })
      .then(
        (upstream) =>
          new Response(upstream.body, {
            status: upstream.status,
            headers: {
              "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
            },
          }),
      )
      .catch(
        (error: unknown) =>
          new Response(
            `The camera did not answer: ${error instanceof Error ? error.message : String(error)}`,
            {
              status: 502,
            },
          ),
      );
  }

  /** Saves one frame of the camera in the home's `camera/` and returns it. */
  async snapshot(deviceId: string, index: number): Promise<HomeFileContent> {
    const feed = this.#feed(deviceId, index);
    const home = this.deps.homes.pathOf(deviceId);
    if (!home) throw new RequestError("This device has no home folder yet.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SNAPSHOT_MS);
    let jpeg: Uint8Array | undefined;
    try {
      const response = await this.#fetch(feed.url, { signal: controller.signal });
      if (!response.ok || !response.body) throw new RequestError(`The camera answered ${response.status}.`);
      const reader = response.body.getReader();
      let bytes = new Uint8Array(0);
      while (!jpeg && bytes.length < SNAPSHOT_BYTES) {
        const { done, value } = await reader.read();
        if (value) {
          const next = new Uint8Array(bytes.length + value.length);
          next.set(bytes);
          next.set(value, bytes.length);
          bytes = next;
          jpeg = firstJpeg(bytes);
        }
        if (done) break;
      }
      await reader.cancel().catch(() => {});
    } catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError(
        controller.signal.aborted
          ? "The camera sent no picture in 10 seconds."
          : `The camera did not answer: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    if (!jpeg) throw new RequestError("The camera's answer held no JPEG picture.");
    const stamp = new Date(this.#now()).toISOString().replace(/[:.]/g, "-");
    const name = `${stamp}-${slugOf(feed.name) || "camera"}.jpg`;
    mkdirSync(join(home, "camera"), { recursive: true });
    writeFileSync(join(home, "camera", name), jpeg);
    return this.deps.homes.read(deviceId, `camera/${name}`);
  }
}
