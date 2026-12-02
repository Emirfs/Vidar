import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CameraFeeds, firstJpeg } from "./camera-feeds.ts";
import { DeviceHomes } from "./device-homes.ts";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
let root: string;
let homes: DeviceHomes;
let feeds: CameraFeeds;
let asked: string[];
const arm = { id: "fa-arm", label: "Robot kol", aliases: [] };

/** An ESP32-CAM: an MJPEG stream in two chunks, a snapshot address, and one that is down. */
const camera = async (url: string) => {
  asked.push(url);
  if (url.endsWith(":81/stream")) {
    const head = new TextEncoder().encode("--frame\r\nContent-Type: image/jpeg\r\n\r\n");
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([...head, ...JPEG.slice(0, 4)]));
        controller.enqueue(new Uint8Array([...JPEG.slice(4), ...head]));
      },
    });
    return new Response(body, { headers: { "content-type": "multipart/x-mixed-replace; boundary=frame" } });
  }
  if (url === "http://192.168.1.51/capture")
    return new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
  throw new Error("connect ECONNREFUSED");
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vidar-cameras-"));
  homes = new DeviceHomes({ root });
  homes.ensure(arm);
  asked = [];
  feeds = new CameraFeeds({
    homes,
    devices: { get: (id) => (id === arm.id ? arm : undefined) },
    fetch: (url) => camera(url),
    now: () => Date.parse("2026-12-02T12:00:00.000Z"),
  });
  feeds.set(arm.id, [
    { name: "Gripper", url: "http://192.168.1.50:81/stream", kind: "stream" },
    { name: "Top", url: "http://192.168.1.51/capture", kind: "snapshot" },
    { name: "Down", url: "http://192.168.1.52/capture", kind: "snapshot" },
  ]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("the first whole JPEG is found in a stream's bytes", () => {
  expect(firstJpeg(new Uint8Array([9, ...JPEG, 0xff, 0xd8]))).toEqual(JPEG);
  expect(firstJpeg(JPEG.slice(0, 5))).toBeUndefined();
});

test("cameras are kept in the home and shown through a path with the service's token", () => {
  const list = feeds.feeds(arm.id);
  expect(list.map((f) => [f.name, f.kind])).toEqual([
    ["Gripper", "stream"],
    ["Top", "snapshot"],
    ["Down", "snapshot"],
  ]);
  expect(list[0]?.view).toMatch(/^\/camera\/[0-9a-f]{32}\/fa-arm\/0$/);
  expect(
    JSON.parse(readFileSync(join(root, "robot-kol", ".vidar", "device.json"), "utf8")).cameras,
  ).toHaveLength(3);
  // Another start of the service has another token.
  const again = new CameraFeeds({ homes, devices: { get: () => arm } });
  expect(again.feeds(arm.id)[0]?.view).not.toBe(list[0]?.view);
  expect(() => feeds.set("fa-none", [])).toThrow("removed");
});

test("a camera passes through only with the token; a camera that is down is a 502", async () => {
  const [stream, , down] = feeds.feeds(arm.id);
  const response = await feeds.serve(stream?.view as string);
  expect(response?.status).toBe(200);
  expect(response?.headers.get("content-type")).toStartWith("multipart/x-mixed-replace");
  expect(response?.headers.get("cache-control")).toBe("no-store");
  expect(asked).toEqual(["http://192.168.1.50:81/stream"]);
  expect((await feeds.serve("/camera/wrong/fa-arm/0"))?.status).toBe(404);
  const missing = String(stream?.view).replace(/0$/, "7");
  expect((await feeds.serve(missing))?.status).toBe(404);
  expect((await feeds.serve(down?.view as string))?.status).toBe(502);
  expect(feeds.serve("/artifacts/x")).toBeUndefined();
});

test("a snapshot keeps one frame of a stream or a snapshot address in camera/", async () => {
  const fromStream = await feeds.snapshot(arm.id, 0);
  expect(fromStream.path).toBe("camera/2026-12-02T12-00-00-000Z-gripper.jpg");
  expect(fromStream.dataUrl).toBe(`data:image/jpeg;base64,${Buffer.from(JPEG).toString("base64")}`);
  await feeds.snapshot(arm.id, 1);
  expect(readdirSync(join(root, "robot-kol", "camera")).sort()).toEqual([
    "2026-12-02T12-00-00-000Z-gripper.jpg",
    "2026-12-02T12-00-00-000Z-top.jpg",
  ]);
  await expect(feeds.snapshot(arm.id, 2)).rejects.toThrow("did not answer");
  await expect(feeds.snapshot(arm.id, 5)).rejects.toThrow("not set up");
});
