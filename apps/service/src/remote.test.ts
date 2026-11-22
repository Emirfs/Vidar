import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webhookSignature } from "@cockpit/gateways";
import { FakeGraphApi, webhookPayload } from "@cockpit/gateways/testing";
import { type AssistantMessage, type CallRequest, memorySecretStore } from "@cockpit/llm";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { PAIR_ATTEMPTS_PER_MINUTE } from "./devices.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService } from "./testing.ts";

const TUNNEL_URL = "https://quiet-test-words.trycloudflare.com";
const APP_SECRET = "app-secret-for-tests";
const WEBHOOK_PATH = "/webhooks/whatsapp";

let dir: string;
let db: ServiceDatabase;
let graph: FakeGraphApi;
let service: RunningService;
const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };

/** A stand-in for cloudflared: prints a quick tunnel's address the way cloudflared does, then waits. */
function cloudflaredStub(): string[] {
  const path = join(dir, "cloudflared.ts");
  writeFileSync(
    path,
    `console.error("2026-11-22T10:00:00Z INF |  ${TUNNEL_URL}  |"); setInterval(() => {}, 1000);`,
  );
  return [process.execPath, path];
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-remote-"));
  db = openDatabase(":memory:");
  graph = new FakeGraphApi();
  const web = join(dir, "web");
  mkdirSync(join(web, "assets"), { recursive: true });
  writeFileSync(join(web, "index.html"), "<!doctype html><title>cockpit</title>");
  writeFileSync(join(web, "manifest.webmanifest"), JSON.stringify({ name: "cockpit" }));
  writeFileSync(join(web, "assets", "app.js"), "console.log('app');");
  // Outside the web app's folder: must never be served.
  writeFileSync(join(dir, "secret.txt"), "secret");
  service = startTestService(db, dir, model, {
    secrets: memorySecretStore(),
    whatsapp: { cloudApiBase: graph.url },
    remote: { webRoot: web, tunnels: { cloudflared: cloudflaredStub(), tailscale: null } },
  }).service;
});

afterEach(async () => {
  await service.stop();
  await graph.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
/**
 * The computer's own app, with remote access turned on at a free port; `base` is its address, and `pair`
 * pairs a device through the pairing endpoint, as a phone that scanned the QR code would.
 */
async function remoteOn() {
  const local = await connect(service.port);
  local.send(hello);
  await local.next("state");
  expect(
    await local.request({ type: "remote_set", enabled: true, host: "127.0.0.1", port: 0 }),
  ).toMatchObject({
    ok: true,
  });
  const { remote } = (await local.next("state", (s) => s.state.remote.listening !== undefined)).state;
  const base = `http://127.0.0.1:${remote.listening}`;
  const pair = async (name = "Test phone") => {
    expect(await local.request({ type: "remote_pair" })).toMatchObject({ ok: true });
    const { pairing } = (await local.next("state", (s) => s.state.remote.pairing?.qrSvg !== undefined)).state
      .remote;
    expect(pairing?.url).toBe(`${base}/pair#code=${pairing?.code}`);
    const response = await fetch(`${base}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: pairing?.code, name }),
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie")).toMatch(
      /^cockpit_device=cpd_[\w-]+; Path=\/; HttpOnly; SameSite=Strict/,
    );
    return (await response.json()) as { deviceId: string; token: string };
  };
  return { local, base, ws: `ws://127.0.0.1:${remote.listening}/ws`, pair };
}

/** Resolves with how a WebSocket attempt ended: `open`, or `refused` when the upgrade was turned down. */
function attempt(url: string, headers?: Record<string, string>): Promise<"open" | "refused"> {
  const socket = headers ? new WebSocket(url, { headers }) : new WebSocket(url);
  const { promise, resolve } = Promise.withResolvers<"open" | "refused">();
  socket.addEventListener("open", () => {
    resolve("open");
    socket.close();
  });
  socket.addEventListener("error", () => resolve("refused"));
  socket.addEventListener("close", () => resolve("refused"));
  return promise;
}

test("remote access is off by default; the loopback app keeps working without a token", async () => {
  const local = await connect(service.port);
  local.send(hello);
  const { remote } = (await local.next("state")).state;
  expect(remote).toMatchObject({ enabled: false, host: "127.0.0.1", port: 7421, devices: [], webApp: true });
  expect(remote.listening).toBeUndefined();
  expect(remote.tunnels).toMatchObject({
    cloudflared: { installed: true, state: "off" },
    tailscale: { installed: false },
  });
  local.close();
});

test("a paired device's token opens the remote WebSocket and web app; without one, only pairing answers", async () => {
  const { local, base, ws, pair } = await remoteOn();

  // Nothing but the pairing page answers without a token.
  expect(await attempt(ws)).toBe("refused");
  const page = await fetch(`${base}/`, { headers: { accept: "text/html" }, redirect: "manual" });
  expect(page.status).toBe(303);
  expect(page.headers.get("location")).toBe("/pair");
  expect((await fetch(`${base}/manifest.webmanifest`)).status).toBe(401);
  expect((await fetch(`${base}/api/device`)).status).toBe(401);
  expect(await attempt(ws, { authorization: "Bearer cpd_made-up" })).toBe("refused");
  const pairPage = await fetch(`${base}/pair`);
  expect(pairPage.status).toBe(200);
  expect(pairPage.headers.get("content-security-policy")).toContain("default-src 'none'");

  const { token, deviceId } = await pair();
  const auth = { authorization: `Bearer ${token}` };

  const phone = await connect(ws, auth);
  phone.send(hello);
  await phone.next("welcome");
  const seen = (await phone.next("state")).state.remote;
  expect(seen.devices).toEqual([
    {
      id: deviceId,
      userId: "owner",
      name: "Test phone",
      pairedAt: expect.any(String),
      lastSeenAt: expect.any(String),
    },
  ]);

  // The device works like the app, but cannot manage remote access, and never sees a pairing code.
  expect(await phone.request({ type: "project_add", path: dir })).toMatchObject({ ok: true });
  expect(await phone.request({ type: "remote_pair" })).toMatchObject({
    ok: false,
    error: "Remote access is managed only from the computer cockpit runs on.",
  });
  await local.request({ type: "remote_pair" });
  expect(
    (await local.next("state", (s) => s.state.remote.pairing !== undefined)).state.remote.pairing,
  ).toBeDefined();
  expect((await phone.next("state")).state.remote.pairing).toBeUndefined();

  // The web app, by header or by the cookie the pairing page set.
  const app = await fetch(`${base}/`, { headers: { cookie: `cockpit_device=${token}` } });
  expect(app.status).toBe(200);
  expect(await app.text()).toContain("<title>cockpit</title>");
  expect(app.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  const manifest = await fetch(`${base}/manifest.webmanifest`, { headers: auth });
  expect(manifest.status).toBe(200);
  expect(await manifest.json()).toEqual({ name: "cockpit" });
  expect((await fetch(`${base}/assets/app.js`, { headers: auth })).headers.get("cache-control")).toContain(
    "immutable",
  );
  // Unknown pages get the app, which routes itself; unknown files do not.
  expect(await (await fetch(`${base}/inbox`, { headers: auth })).text()).toContain("<title>cockpit</title>");
  expect((await fetch(`${base}/missing.js`, { headers: auth })).status).toBe(404);
  // Nothing outside the web app's folder.
  for (const path of [
    "/..%2fsecret.txt",
    "/..%5csecret.txt",
    "/%2e%2e/secret.txt",
    "/assets/..%2f..%2fsecret.txt",
  ])
    expect(await (await fetch(`${base}${path}`, { headers: auth })).text()).not.toBe("secret");
  expect(await (await fetch(`${base}/api/device`, { headers: auth })).json()).toEqual({
    id: deviceId,
    name: "Test phone",
  });

  phone.close();
  local.close();
});

test("a revoked device is refused at once and its open connections close", async () => {
  const { local, base, ws, pair } = await remoteOn();
  const { token, deviceId } = await pair();
  const auth = { authorization: `Bearer ${token}` };
  const phone = await connect(ws, auth);
  phone.send(hello);
  await phone.next("welcome");

  expect(await local.request({ type: "remote_revoke", deviceId })).toMatchObject({ ok: true });
  expect(await phone.closed).toBe(4003);
  expect(
    (await local.next("state", (s) => s.state.remote.devices.length === 0)).state.remote.devices,
  ).toEqual([]);
  expect(await attempt(ws, auth)).toBe("refused");
  expect((await fetch(`${base}/`, { headers: auth })).status).toBe(401);
  expect(await local.request({ type: "remote_revoke", deviceId })).toMatchObject({
    ok: false,
    error: "This device is no longer paired.",
  });
  local.close();
});

test("pairing allows a handful of attempts a minute, from anyone", async () => {
  const { local, base } = await remoteOn();
  await local.request({ type: "remote_pair" });
  const { pairing } = (await local.next("state", (s) => s.state.remote.pairing !== undefined)).state.remote;
  const tryCode = (code: string) =>
    fetch(`${base}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, name: "Guesser" }),
    });

  for (let i = 0; i < PAIR_ATTEMPTS_PER_MINUTE; i++) expect((await tryCode(`wrong-${i}`)).status).toBe(401);
  const limited = await tryCode(pairing?.code ?? "");
  expect(limited.status).toBe(429);
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  // The form the pairing page posts is limited the same way.
  const form = await fetch(`${base}/pair`, { method: "POST", body: new URLSearchParams({ code: "x" }) });
  expect(form.status).toBe(429);
  expect(await form.text()).toContain("Too many pairing attempts");
  expect(db.listDevices()).toEqual([]);
  local.close();
});

test("a webhook passes the remote listener without a token, but only with Meta's signature", async () => {
  const { local, base } = await remoteOn();
  const ack = await local.request({
    type: "whatsapp_connect",
    connect: {
      adapter: "cloud",
      token: graph.token,
      phoneNumberId: "1100220033",
      appSecret: APP_SECRET,
      verifyToken: "verify-token-for-tests",
      webhookPath: WEBHOOK_PATH,
    },
  });
  expect(ack).toMatchObject({ ok: true });
  const payload = webhookPayload(graph.phoneNumberId, { from: "15550001111", id: "wamid.in1", text: "hi" });
  const deliver = (signature?: string) =>
    fetch(`${base}${WEBHOOK_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(signature ? { "x-hub-signature-256": signature } : {}),
      },
      body: payload,
    });

  expect((await deliver()).status).toBe(401);
  expect((await deliver(webhookSignature("someone-else", payload))).status).toBe(401);
  expect((await deliver(webhookSignature(APP_SECRET, payload))).status).toBe(200);
  local.close();
});

test("Cloudflare's quick tunnel starts from the app and its address leads the list", async () => {
  const { local } = await remoteOn();
  expect(await local.request({ type: "remote_tunnel", on: true })).toMatchObject({ ok: true });
  const { remote } = (await local.next("state", (s) => s.state.remote.tunnels.cloudflared.state === "on"))
    .state;
  expect(remote.tunnels.cloudflared.url).toBe(TUNNEL_URL);
  expect(remote.addresses[0]).toBe(TUNNEL_URL);
  await local.request({ type: "remote_pair" });
  const { pairing } = (await local.next("state", (s) => s.state.remote.pairing !== undefined)).state.remote;
  expect(pairing?.url.startsWith(`${TUNNEL_URL}/pair#code=`)).toBe(true);

  await local.request({ type: "remote_tunnel", on: false });
  await local.next("state", (s) => s.state.remote.tunnels.cloudflared.state === "off");
  local.close();
});

test("the loopback WebSocket refuses pages from other origins", async () => {
  const url = `ws://127.0.0.1:${service.port}`;
  expect(await attempt(url, { origin: "https://example.com" })).toBe("refused");
  expect(await attempt(url, { origin: "http://localhost:1420" })).toBe("open");
  expect(await attempt(url, { origin: "http://tauri.localhost" })).toBe("open");
  expect(await attempt(url)).toBe("open");
});
