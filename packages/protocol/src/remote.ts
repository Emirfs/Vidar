/**
 * Remote access and calls as clients see them. Remote access is a second listener, off by default, that
 * serves the web app, the WebSocket and the webhooks to paired devices only (ADR 0014). A call streams
 * the microphone to a chat's agent and its answers back as speech, all on this machine.
 */
import { z } from "zod";

/** A paired device as clients see it: never its token, which only the device itself holds. */
export const DeviceView = z.object({
  id: z.string(),
  /** The user the device belongs to; it acts with that user's role. */
  userId: z.string(),
  name: z.string(),
  pairedAt: z.iso.datetime(),
  /** The last request the device's token opened, to the minute. */
  lastSeenAt: z.iso.datetime().optional(),
});
export type DeviceView = z.infer<typeof DeviceView>;

/** off: not running · starting: waiting for Cloudflare's address · on: `url` reaches the remote listener. */
export const TunnelState = z.enum(["off", "starting", "on", "error"]);
export type TunnelState = z.infer<typeof TunnelState>;

export const RemoteView = z.object({
  /** The listener is wanted; `listening` tells whether it runs. */
  enabled: z.boolean(),
  /** The address it binds to: 127.0.0.1 (this computer, for tunnels), one interface, or 0.0.0.0. */
  host: z.string(),
  port: z.number().int().min(0).max(65_535),
  /** The port it actually listens on, while it runs. */
  listening: z.number().int().optional(),
  error: z.string().optional(),
  /** This computer's IPv4 interfaces, to choose `host` from. */
  interfaces: z.array(z.object({ name: z.string(), address: z.string() })),
  /** Addresses a phone may open, best first: a tunnel's HTTPS address, then the listener's own. */
  addresses: z.array(z.string()),
  /** The built web app exists (`apps/desktop/dist`); without it the listener serves only the WebSocket. */
  webApp: z.boolean(),
  /** The one-time pairing code while one is open; only the computer's own app gets it. */
  pairing: z
    .object({
      code: z.string(),
      expiresAt: z.iso.datetime(),
      /** The user the paired device will belong to: the owner, or the user an invite created. */
      userId: z.string(),
      /** The pairing page with the code, and that address as a QR code (SVG markup). */
      url: z.string(),
      qrSvg: z.string().optional(),
    })
    .optional(),
  /** The owner gets every device; anyone else only their own. */
  devices: z.array(DeviceView),
  tunnels: z.object({
    /** Cloudflare's quick tunnel: a random public HTTPS address, started from the app. */
    cloudflared: z.object({
      installed: z.boolean(),
      state: TunnelState,
      url: z.string().optional(),
      error: z.string().optional(),
    }),
    /** Tailscale: the user runs `tailscale serve`; cockpit only shows the command and the address. */
    tailscale: z.object({
      installed: z.boolean(),
      /** This machine's MagicDNS name while Tailscale is connected, e.g. `pc.tail1234.ts.net`. */
      dnsName: z.string().optional(),
      command: z.string(),
    }),
  }),
});
export type RemoteView = z.infer<typeof RemoteView>;

/**
 * listening: waiting for speech · transcribing: whisper is writing down what was said · thinking: the
 * agent works on it · waiting: an approval or a question needs an answer · speaking: answers are being
 * spoken.
 */
export const CallState = z.enum(["listening", "transcribing", "thinking", "waiting", "speaking"]);
export type CallState = z.infer<typeof CallState>;

/** What a call tells the one client that started it. */
export const CallEvent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("state"), state: CallState }),
  /** What whisper heard: a piece of a long utterance (`final` false), then all of it. */
  z.object({ kind: z.literal("heard"), text: z.string(), final: z.boolean() }),
  /** One spoken sentence of an answer, in order (`seq`); base64 audio. */
  z.object({
    kind: z.literal("audio"),
    seq: z.number().int(),
    mime: z.string(),
    data: z.string(),
    text: z.string(),
  }),
  z.object({ kind: z.literal("error"), message: z.string() }),
  z.object({ kind: z.literal("ended"), reason: z.string() }),
]);
export type CallEvent = z.infer<typeof CallEvent>;

/** Microphone audio a call sends: 16 kHz, mono, signed 16-bit little-endian PCM. */
export const CALL_SAMPLE_RATE = 16_000;
