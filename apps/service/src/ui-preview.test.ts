import { afterAll, beforeAll, expect, test } from "bun:test";
import { ArtifactPreviews, inlineScript } from "./artifacts.ts";
import { BRIDGE_PATH, injectBridge, localCookie, toProxy, UiPreviews } from "./ui-preview.ts";

const APP = "http://localhost:1420";

// A stand-in dev server: a page, a redirect, a cookie, a framing policy and a hot-reload socket.
let upstream: ReturnType<typeof Bun.serve>;
let base: string;
const previews = new UiPreviews([APP]);

beforeAll(() => {
  upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === "/hmr") {
        return server.upgrade(request, { headers: { "sec-websocket-protocol": "vite-hmr" }, data: {} })
          ? undefined
          : new Response("no", { status: 400 });
      }
      if (url.pathname === "/go") return Response.redirect(`${base}/landing?x=1`, 302);
      if (url.pathname === "/api")
        return Response.json({ method: request.method, body: request.method === "POST" ? "posted" : "" });
      if (url.pathname === "/echo-origin") return new Response(request.headers.get("origin") ?? "none");
      return new Response("<!doctype html><html><head><title>Hi</title></head><body>Hello</body></html>", {
        headers: {
          "content-type": "text/html",
          "x-frame-options": "DENY",
          "content-security-policy": "default-src 'self'",
          "set-cookie": "sid=1; Domain=example.com; Secure; SameSite=None; HttpOnly",
        },
      });
    },
    websocket: {
      message(ws, message) {
        ws.send(`echo:${message}`);
      },
    },
  });
  base = `http://127.0.0.1:${upstream.port}`;
});

afterAll(() => {
  previews.stop();
  upstream.stop(true);
});

test("a page comes through the proxy with the bridge, framed only by the app", async () => {
  const address = previews.open(`${base}/page?q=1#top`);
  const proxied = new URL(address);
  expect(proxied.origin).not.toBe(base);
  expect(proxied.pathname + proxied.search + proxied.hash).toBe("/page?q=1#top");
  expect(previews.open(`${base}/other`)).toBe(`${proxied.origin}/other`);
  expect(previews.upstreamOf(address)).toBe(`${base}/page?q=1#top`);

  const response = await fetch(address);
  const html = await response.text();
  expect(html).toContain(`<head><script src="${BRIDGE_PATH}"></script><title>Hi</title>`);
  expect(response.headers.get("x-frame-options")).toBeNull();
  expect(response.headers.get("content-security-policy")).toBe(`frame-ancestors ${APP}`);
  expect(response.headers.get("set-cookie")).toBe("sid=1; SameSite=Lax; HttpOnly");

  const bridge = await fetch(`${proxied.origin}${BRIDGE_PATH}`);
  expect(bridge.headers.get("content-type")).toContain("javascript");
  const script = await bridge.text();
  expect(script).toContain(JSON.stringify([APP]));
  // The bridge parses as a script.
  expect(() => new Function(script)).not.toThrow();
});

test("redirects point back at the proxy, and bodies and origins go through", async () => {
  const origin = new URL(previews.open(base)).origin;
  const redirect = await fetch(`${origin}/go`, { redirect: "manual" });
  expect(redirect.status).toBe(302);
  expect(redirect.headers.get("location")).toBe(`${origin}/landing?x=1`);

  const posted = await fetch(`${origin}/api`, { method: "POST", body: "x" });
  expect(await posted.json()).toEqual({ method: "POST", body: "posted" });

  const echoed = await fetch(`${origin}/echo-origin`, { headers: { origin } });
  expect(await echoed.text()).toBe(base);
});

test("a WebSocket goes through with its sub-protocol", async () => {
  const origin = new URL(previews.open(base)).origin;
  const socket = new WebSocket(`${origin.replace("http", "ws")}/hmr`, ["vite-hmr"]);
  const reply = await new Promise<string>((resolve, reject) => {
    socket.addEventListener("open", () => socket.send("ping"));
    socket.addEventListener("message", (event) => resolve(String(event.data)));
    socket.addEventListener("error", () => reject(new Error("socket failed")));
  });
  expect(socket.protocol).toBe("vite-hmr");
  expect(reply).toBe("echo:ping");
  socket.close();
});

test("an upstream that does not answer gives a page that says so", async () => {
  const dead = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const address = `http://127.0.0.1:${dead.port}`;
  dead.stop(true);
  const response = await fetch(previews.open(address));
  expect(response.status).toBe(502);
  const html = await response.text();
  expect(html).toContain(BRIDGE_PATH);
  expect(html).toContain("Nothing answers at");
});

test("only http and https addresses", () => {
  expect(() => previews.open("file:///C:/x.html")).toThrow();
});

test("helpers", () => {
  expect(injectBridge("<p>x</p>")).toBe(`<script src="${BRIDGE_PATH}"></script><p>x</p>`);
  expect(injectBridge("<!DOCTYPE html><p>x</p>")).toBe(
    `<!DOCTYPE html><script src="${BRIDGE_PATH}"></script><p>x</p>`,
  );
  expect(injectBridge(`<head lang="x"><script src="${BRIDGE_PATH}"></script></head>`)).toBe(
    `<head lang="x"><script src="${BRIDGE_PATH}"></script></head>`,
  );
  expect(localCookie("a=b; Path=/; Secure")).toBe("a=b; Path=/");
  expect(toProxy("http://u:1/x", "http://u:1", "http://p:2")).toBe("http://p:2/x");
  expect(toProxy("http://u:10/x", "http://u:1", "http://p:2")).toBe("http://u:10/x");
});

test("the service's own artifact pages are shown as they are, and cockpit's dev UI proxies are known", () => {
  const own = new UiPreviews([APP], (url) => url.port === "7420" && url.pathname.startsWith("/artifacts/"));
  try {
    expect(own.open("http://127.0.0.1:7420/artifacts/abc?bridge=1")).toBe(
      "http://127.0.0.1:7420/artifacts/abc?bridge=1",
    );
    const proxied = new URL(own.open(`${base}/`)).origin;
    expect(own.originsOf(new Set([base]))).toEqual(new Set([proxied]));
    expect(own.originsOf(new Set(["http://localhost:1420"]))).toEqual(new Set());
    expect(own.bridge).toContain(JSON.stringify([APP]));
  } finally {
    own.stop();
  }
});

test("an artifact page gets the bridge inline and keeps its sandbox", () => {
  const pages = new ArtifactPreviews();
  const token = pages.add("<!doctype html><html><head><title>A</title></head><body>x</body></html>");
  const plain = pages.serve(`/artifacts/${token}`, APP);
  const bridged = pages.serve(`/artifacts/${token}`, APP, "var a = '</script>';");
  expect(plain?.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
  expect(bridged?.headers.get("content-security-policy")).toBe(plain?.headers.get("content-security-policy"));
  expect(inlineScript("<p>x</p>", "go()")).toBe("<script>go()</script><p>x</p>");
  expect(inlineScript("<head><title>A</title></head>", "var a = '</script>';")).toBe(
    String.raw`<head><script>var a = '<\/script>';</script><title>A</title></head>`,
  );
});
