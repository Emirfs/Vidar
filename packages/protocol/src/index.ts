/**
 * WebSocket messages between the cockpit service and its clients.
 * This file is the single source of truth: the service and every client import these schemas,
 * and every frame is parsed with them on arrival.
 */
import { z } from "zod";

/** Bumped on any breaking change to the messages below. */
export const PROTOCOL_VERSION = 1;

/** Default address of the local service. */
export const DEFAULT_SERVICE_PORT = 7420;

export const ClientKind = z.enum(["desktop", "web", "cli"]);
export type ClientKind = z.infer<typeof ClientKind>;

// Client → service

export const HelloMessage = z.object({
  type: z.literal("hello"),
  protocolVersion: z.number().int(),
  client: ClientKind,
});

export const PingMessage = z.object({
  type: z.literal("ping"),
  id: z.string(),
});

export const ClientMessage = z.discriminatedUnion("type", [HelloMessage, PingMessage]);
export type ClientMessage = z.infer<typeof ClientMessage>;

// Service → client

export const ServiceStatus = z.object({
  serviceVersion: z.string(),
  startedAt: z.iso.datetime(),
  /** Measured by the service when the frame is sent. */
  uptimeMs: z.number().int().nonnegative(),
  database: z.object({
    schemaVersion: z.number().int(),
    workspaces: z.number().int().nonnegative(),
  }),
  clients: z.number().int().nonnegative(),
  /** Messaging gateways that are configured; empty until F3. */
  gateways: z.array(z.string()),
});
export type ServiceStatus = z.infer<typeof ServiceStatus>;

export const WelcomeMessage = z.object({
  type: z.literal("welcome"),
  protocolVersion: z.number().int(),
  status: ServiceStatus,
});

export const StatusMessage = z.object({
  type: z.literal("status"),
  status: ServiceStatus,
});

export const PongMessage = z.object({
  type: z.literal("pong"),
  id: z.string(),
});

export const ErrorMessage = z.object({
  type: z.literal("error"),
  code: z.enum(["bad_frame", "protocol_mismatch", "not_greeted"]),
  message: z.string(),
});

export const ServiceMessage = z.discriminatedUnion("type", [
  WelcomeMessage,
  StatusMessage,
  PongMessage,
  ErrorMessage,
]);
export type ServiceMessage = z.infer<typeof ServiceMessage>;

/** Parses one text frame; returns `undefined` for anything that is not valid JSON matching the schema. */
export function parseFrame<T>(schema: z.ZodType<T>, raw: string): T | undefined {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const result = schema.safeParse(json);
  return result.success ? result.data : undefined;
}
