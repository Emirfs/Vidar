import { describe, expect, test } from "bun:test";
import type { webcrypto } from "node:crypto";

type Jwk = webcrypto.JsonWebKey;

import { OWNER_USER_ID } from "@vidar/protocol";
import { openDatabase } from "./db.ts";
import {
  encryptPush,
  fromBase64url,
  isPushEndpoint,
  newVapidJwk,
  toBase64url,
  VAPID_SECRET,
  vapidFromJwk,
  vapidHeader,
  WebPush,
} from "./push.ts";

/** RFC 8291, Appendix A: the worked example of one encrypted push message. */
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

const senderJwk = (): Jwk => {
  const point = fromBase64url(RFC.asPublic);
  return {
    kty: "EC",
    crv: "P-256",
    d: RFC.asPrivate,
    x: toBase64url(point.slice(1, 33)),
    y: toBase64url(point.slice(33)),
  };
};

describe("encryption", () => {
  test("matches RFC 8291's example byte for byte", async () => {
    const body = await encryptPush(new TextEncoder().encode(RFC.plaintext), RFC.uaPublic, RFC.auth, {
      senderJwk: senderJwk(),
      salt: fromBase64url(RFC.salt),
    });
    expect(toBase64url(body)).toBe(RFC.body);
  });

  test("a fresh message has a random salt and sender key", async () => {
    const text = new TextEncoder().encode("hi");
    const one = await encryptPush(text, RFC.uaPublic, RFC.auth);
    const two = await encryptPush(text, RFC.uaPublic, RFC.auth);
    expect(one.length).toBe(16 + 4 + 1 + 65 + text.length + 1 + 16);
    expect(toBase64url(one.slice(0, 16))).not.toBe(toBase64url(two.slice(0, 16)));
  });
});

describe("VAPID", () => {
  test("the header carries a token the public key verifies, for the push service's origin", async () => {
    const keys = await vapidFromJwk(await newVapidJwk());
    const header = await vapidHeader("https://fcm.googleapis.com/fcm/send/abc", keys, 1_000);
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, head, claims, signature, publicKey] = match as unknown as string[];
    expect(publicKey).toBe(keys.publicKey);
    expect(JSON.parse(Buffer.from(claims as string, "base64url").toString())).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: 1_000 + 12 * 60 * 60,
      sub: "https://vidar.invalid",
    });
    const verifier = await crypto.subtle.importKey(
      "raw",
      fromBase64url(publicKey as string),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifier,
      fromBase64url(signature as string),
      new TextEncoder().encode(`${head}.${claims}`),
    );
    expect(ok).toBe(true);
  });
});

test("only HTTPS addresses of known push services are taken", () => {
  expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
  expect(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
  expect(isPushEndpoint("https://web.push.apple.com/x")).toBe(true);
  expect(isPushEndpoint("http://fcm.googleapis.com/fcm/send/x")).toBe(false);
  expect(isPushEndpoint("https://fcm.googleapis.com.evil.example/x")).toBe(false);
  expect(isPushEndpoint("https://evilfcm.googleapis.com/x")).toBe(false);
  expect(isPushEndpoint("https://127.0.0.1/x")).toBe(false);
  expect(isPushEndpoint("https://fcm.googleapis.com:8443/x")).toBe(false);
  expect(isPushEndpoint("not a url")).toBe(false);
});

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/phone-1";

function setup(answer: () => Response = () => new Response(null, { status: 201 })) {
  const db = openDatabase(":memory:");
  db.addDevice({
    id: "phone",
    userId: OWNER_USER_ID,
    name: "Phone",
    tokenHash: "hash",
    pairedAt: new Date(0).toISOString(),
  });
  const secrets = new Map<string, string>();
  const sent: { url: string; init: RequestInit }[] = [];
  let changes = 0;
  const push = new WebPush({
    store: db.push,
    secrets: {
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => {
        secrets.set(key, value);
      },
    },
    deviceName: (id) => (id === "phone" ? "Phone" : undefined),
    changed: () => {
      changes++;
    },
    fetch: async (url, init) => {
      sent.push({ url, init });
      return answer();
    },
  });
  const subscribe = () =>
    push.subscribe("phone", OWNER_USER_ID, {
      endpoint: ENDPOINT,
      p256dh: RFC.uaPublic,
      auth: RFC.auth,
      topics: ["waiting", "devices"],
    });
  return { db, push, secrets, sent, subscribe, changes: () => changes };
}

describe("WebPush", () => {
  test("makes the VAPID key once and keeps it in the credential store", async () => {
    const { push, secrets } = setup();
    await push.start();
    const first = push.view(OWNER_USER_ID).publicKey;
    expect(first).toBeDefined();
    expect(secrets.get(VAPID_SECRET)).toContain('"d"');
    const again = new WebPush({
      store: setup().db.push,
      secrets: { get: async () => secrets.get(VAPID_SECRET) ?? null, set: async () => {} },
      deviceName: () => undefined,
      changed: () => {},
    });
    await again.start();
    expect(again.view(OWNER_USER_ID).publicKey).toBe(first);
  });

  test("sends to subscriptions that hear the topic, encrypted and signed", async () => {
    const { push, sent, subscribe } = setup();
    subscribe();
    await push.notify(OWNER_USER_ID, { topic: "results", title: "x", body: "y" });
    expect(sent).toHaveLength(0);
    await push.notify(OWNER_USER_ID, {
      topic: "devices",
      title: "Klima",
      body: "offline",
      view: { page: "device", deviceId: "fa-1" },
    });
    expect(sent).toHaveLength(1);
    const headers = sent[0]?.init.headers as Record<string, string>;
    expect(sent[0]?.url).toBe(ENDPOINT);
    expect(headers["Content-Encoding"]).toBe("aes128gcm");
    expect(headers.Authorization).toStartWith("vapid t=");
    expect((sent[0]?.init.body as Uint8Array | undefined)?.length).toBeGreaterThan(86);
    const view = push.view(OWNER_USER_ID).subscriptions[0];
    expect(view?.deviceName).toBe("Phone");
    expect(view?.lastOkAt).toBeDefined();
  });

  test("a subscription the push service calls gone is removed", async () => {
    const { push, subscribe } = setup(() => new Response(null, { status: 410 }));
    subscribe();
    await push.notify(OWNER_USER_ID, { topic: "waiting", title: "x", body: "y" });
    expect(push.view(OWNER_USER_ID).subscriptions).toHaveLength(0);
  });

  test("a refused test says why, and is kept as the last error", async () => {
    const { push, subscribe } = setup(() => new Response("bad token", { status: 403 }));
    subscribe();
    await expect(push.test(ENDPOINT, OWNER_USER_ID)).rejects.toThrow("refused it (403: bad token)");
    expect(push.view(OWNER_USER_ID).subscriptions[0]?.lastError).toContain("403");
  });

  test("refuses other addresses, bad keys and other users' subscriptions", () => {
    const { push, subscribe } = setup();
    expect(() =>
      push.subscribe("phone", OWNER_USER_ID, {
        endpoint: "https://example.com/push",
        p256dh: RFC.uaPublic,
        auth: RFC.auth,
        topics: [],
      }),
    ).toThrow("known push service");
    expect(() =>
      push.subscribe("phone", OWNER_USER_ID, {
        endpoint: ENDPOINT,
        p256dh: "AAAA",
        auth: RFC.auth,
        topics: [],
      }),
    ).toThrow("not valid");
    subscribe();
    expect(() => push.unsubscribe(ENDPOINT, "someone-else")).toThrow("does not get notifications");
    push.topics(ENDPOINT, OWNER_USER_ID, ["results"]);
    expect(push.view(OWNER_USER_ID).subscriptions[0]?.topics).toEqual(["results"]);
  });

  test("revoking the paired device removes its subscriptions", () => {
    const { db, push, subscribe } = setup();
    subscribe();
    db.removeDevice("phone");
    expect(push.view(OWNER_USER_ID).subscriptions).toHaveLength(0);
  });
});
