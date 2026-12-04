/*
 * Vidar's service worker, installed only when the app is opened through remote access. It keeps the
 * app's shell (the page, its built scripts and styles, the icons) so the app opens at once and can be
 * installed. It never caches data: the WebSocket, the pairing page and the API always go to the service.
 *
 * It also shows Web Push messages from the service while the app is closed (ADR 0039): each carries a
 * title, a body, a tag and the view a tap opens (`PushPayload` in packages/protocol).
 */
const CACHE = "vidar-shell-v1";
const SHELL = ["/", "/manifest.webmanifest", "/icons/icon-256.png", "/icons/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    // The network first: a revoked device must reach the pairing page. Offline, the cached shell opens.
    if (url.pathname === "/pair") return;
    event.respondWith(fetch(request).catch(() => caches.match("/")));
    return;
  }
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/")) {
    // Built files are named after their content, so a cached one is never stale.
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ??
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              void caches.open(CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = typeof data.title === "string" && data.title ? data.title : "Vidar";
  const tag = typeof data.tag === "string" && data.tag ? data.tag : undefined;
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "",
      icon: "/icons/icon-256.png",
      // A newer message for the same conversation or device replaces the older one, and still rings.
      ...(tag ? { tag, renotify: true } : {}),
      data: { view: data.view && typeof data.view === "object" ? data.view : null },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const view = event.notification.data ? event.notification.data.view : null;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        if (view) open.postMessage({ type: "vidar-open", view });
        return;
      }
      await self.clients.openWindow(view ? `/#open=${encodeURIComponent(JSON.stringify(view))}` : "/");
    })(),
  );
});
