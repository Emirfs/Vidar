/**
 * The CAD pane's host page (ADR 0023). The app frames `/cad/host` from the service; the host frames
 * SolidCraft's editor (`?embed=editor`) from the same origin, so it can reach `window.solidcraft`, and
 * carries calls between that API and the app with `postMessage`. Only the app's own origins are heard.
 *
 * Messages carry `cockpitCad: 1`. The app sends `{id, op, …}` (ops: hello, request, execute, commands,
 * capture, pick, at); the host answers `{id, ok, result | error}` and announces `{event: "loading" | "ready"}`.
 */

/** The host's script, served as `/cad/host.js` so the page needs no inline script. */
export const CAD_HOST_SCRIPT = `"use strict";
(() => {
  const origins = new Set(JSON.parse(document.body.dataset.origins || "[]"));
  const frame = document.getElementById("app");
  let api;
  let parentOrigin;
  const post = (message) => {
    if (parentOrigin) parent.postMessage(Object.assign({ cockpitCad: 1 }, message), parentOrigin);
  };
  const waitForApi = () => {
    const inner = frame.contentWindow;
    if (inner && inner.solidcraft) {
      api = inner.solidcraft;
      post({ event: "ready" });
    } else setTimeout(waitForApi, 100);
  };
  frame.addEventListener("load", waitForApi);
  // The pane's pixels are CSS pixels; SolidCraft's window frame counts physical ones.
  const scale = () => (frame.contentWindow && frame.contentWindow.devicePixelRatio) || 1;
  const capture = (maxWidth) =>
    new Promise((resolve, reject) => {
      const inner = frame.contentWindow;
      const canvas = inner && inner.document.getElementById("solidcraft_canvas");
      if (!canvas) return reject(new Error("SolidCraft has no picture yet."));
      inner.requestAnimationFrame(() => {
        let url;
        try {
          url = canvas.toDataURL("image/png");
        } catch (error) {
          return reject(error);
        }
        const limit = maxWidth || 1280;
        if (canvas.width <= limit) return resolve({ dataUrl: url, width: canvas.width, height: canvas.height });
        const image = new Image();
        image.onload = () => {
          const small = document.createElement("canvas");
          small.width = limit;
          small.height = Math.round((canvas.height * limit) / canvas.width);
          small.getContext("2d").drawImage(image, 0, 0, small.width, small.height);
          resolve({ dataUrl: small.toDataURL("image/png"), width: small.width, height: small.height });
        };
        image.onerror = () => reject(new Error("The picture could not be scaled."));
        image.src = url;
      });
    });
  const run = async (message) => {
    switch (message.op) {
      case "request":
        return api.request(message.method, message.params || {});
      case "execute":
        return api.execute(message.command, message.params || {});
      case "commands":
        return api.commands();
      case "capture":
        return capture(message.maxWidth);
      case "pick": {
        const s = scale();
        const pixels = message.points.map((p) => [Math.round(p[0] * s), Math.round(p[1] * s)]);
        return api.request("ui.pick", { pixels });
      }
      case "at": {
        const s = scale();
        const points = [];
        for (const world of message.points) {
          try {
            const at = await api.request("ui.at", { world });
            points.push(Array.isArray(at) ? [at[0] / s, at[1] / s] : null);
          } catch {
            points.push(null);
          }
        }
        return points;
      }
      default:
        throw new Error("Unknown request: " + message.op);
    }
  };
  addEventListener("message", async (event) => {
    if (event.source !== parent || !origins.has(event.origin)) return;
    const message = event.data;
    if (!message || message.cockpitCad !== 1) return;
    parentOrigin = event.origin;
    if (message.op === "hello") return post({ event: api ? "ready" : "loading" });
    if (!api) return post({ id: message.id, ok: false, error: "SolidCraft is still starting." });
    try {
      post({ id: message.id, ok: true, result: await run(message) });
    } catch (error) {
      post({ id: message.id, ok: false, error: String((error && error.message) || error) });
    }
  });
})();
`;

const escapeAttribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("'", "&#39;").replaceAll("<", "&lt;");

/** The host page; `appPath` is the editor's index under `/cad/app/<version>/`. */
export function cadHostPage(appPath: string, origins: readonly string[]): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>CAD</title>
<style>html,body{margin:0;height:100%;overflow:hidden;background:#2b2f36}iframe{display:block;border:0;width:100%;height:100%}</style>
</head>
<body data-origins='${escapeAttribute(JSON.stringify(origins))}'>
<iframe id="app" title="SolidCraft" src="${escapeAttribute(`${appPath}?embed=editor`)}" allow="clipboard-read; clipboard-write; fullscreen"></iframe>
<script src="/cad/host.js"></script>
</body>
</html>
`;
}
