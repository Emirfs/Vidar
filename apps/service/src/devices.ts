/**
 * Devices paired for remote access (ADR 0014). The computer's app opens a one-time code; a device that
 * sends it to the pairing endpoint gets a long random token, which it presents on every request from then
 * on. Only the token's SHA-256 is stored, so the database alone cannot be used to sign in. Revoking a
 * device deletes its row: its token stops working at once. Each device belongs to the user its code was
 * opened for (ADR 0015): the owner, or the person an invite created.
 */
import { createHash, randomBytes } from "node:crypto";
import { type DeviceView, OWNER_USER_ID } from "@cockpit/protocol";
import type { DeviceRow, ServiceDatabase } from "./db.ts";
import { PairingCode } from "./gateway.ts";

/** Marks cockpit's device tokens, so one is recognisable when it leaks into a log or a paste. */
const TOKEN_PREFIX = "cpd_";
/** How often a device's last-seen time is written. */
const SEEN_EVERY_MS = 60_000;
/** Pairing attempts allowed in any minute, from anywhere: a wrong code costs a guesser a full minute. */
export const PAIR_ATTEMPTS_PER_MINUTE = 5;
const ATTEMPT_WINDOW_MS = 60_000;
const NAME_CHARS = 60;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** A name for the device list: printable, one line, short. */
function deviceName(name: string): string {
  const clean = name.replace(/[\p{Cc}\s]+/gu, " ").trim();
  return clean.slice(0, NAME_CHARS) || "Device";
}

export class Devices {
  readonly #db: ServiceDatabase;
  readonly #changed: () => void;
  readonly #pairing: PairingCode;
  /** Every device by its token's hash; the database's rows, kept in memory for each request. */
  readonly #byHash = new Map<string, DeviceRow>();
  /** The user the open code pairs a device for. */
  #pairingUser = OWNER_USER_ID;
  /** When the last pairing attempts were made, oldest first. */
  #attempts: number[] = [];

  constructor(db: ServiceDatabase, changed: () => void) {
    this.#db = db;
    this.#changed = changed;
    this.#pairing = new PairingCode(changed);
    for (const device of db.listDevices()) this.#byHash.set(device.tokenHash, device);
  }

  /** Every device, or only the devices of `userId`. */
  views(userId?: string): DeviceView[] {
    return [...this.#byHash.values()]
      .filter((device) => userId === undefined || device.userId === userId)
      .sort((a, b) => a.pairedAt.localeCompare(b.pairedAt))
      .map(({ id, userId: owner, name, pairedAt, lastSeenAt }) => ({
        id,
        userId: owner,
        name,
        pairedAt,
        ...(lastSeenAt ? { lastSeenAt } : {}),
      }));
  }

  /** The open pairing code, if any, and the user it pairs a device for. */
  pairing(): { code: string; expiresAt: string; userId: string } | undefined {
    const view = this.#pairing.view();
    return "pairingCode" in view
      ? { code: view.pairingCode, expiresAt: view.pairingExpiresAt, userId: this.#pairingUser }
      : undefined;
  }

  /**
   * Opens a new one-time code (10 minutes, closed after 10 wrong tries) that pairs a device for `userId`;
   * the last one stops working.
   */
  openPairing(userId = OWNER_USER_ID): void {
    this.#pairingUser = userId;
    this.#pairing.open();
  }

  /** Closes the open code if it pairs a device for `userId` (a user who was removed). */
  closePairingFor(userId: string): void {
    if (this.#pairingUser === userId) this.#pairing.close();
  }

  /**
   * Counts a pairing attempt. Returns 0 when it may go ahead, else the seconds until the next one may:
   * at most `PAIR_ATTEMPTS_PER_MINUTE` in any minute, whoever makes them.
   */
  attempt(now = Date.now()): number {
    this.#attempts = this.#attempts.filter((at) => now - at < ATTEMPT_WINDOW_MS);
    const oldest = this.#attempts[0];
    if (oldest !== undefined && this.#attempts.length >= PAIR_ATTEMPTS_PER_MINUTE)
      return Math.max(1, Math.ceil((oldest + ATTEMPT_WINDOW_MS - now) / 1000));
    this.#attempts.push(now);
    return 0;
  }

  /** Pairs a device with the open code; returns its token, shown once and never stored. */
  pair(code: string, name: string): { device: DeviceView; token: string } | undefined {
    const userId = this.#pairingUser;
    if (!this.#pairing.claim(code)) return undefined;
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const row: DeviceRow = {
      id: crypto.randomUUID(),
      userId,
      name: deviceName(name),
      tokenHash: hashToken(token),
      pairedAt: new Date().toISOString(),
    };
    this.#db.addDevice(row);
    this.#byHash.set(row.tokenHash, row);
    this.#changed();
    return { device: { id: row.id, userId, name: row.name, pairedAt: row.pairedAt }, token };
  }

  /** The device a token belongs to, noting that it was seen; undefined for anything else. */
  authenticate(token: string | undefined, now = Date.now()): DeviceView | undefined {
    if (!token?.startsWith(TOKEN_PREFIX)) return undefined;
    const device = this.#byHash.get(hashToken(token));
    if (!device) return undefined;
    this.#seen(device, now);
    const { id, userId, name, pairedAt, lastSeenAt } = device;
    return { id, userId, name, pairedAt, lastSeenAt };
  }

  /** Notes that a device's open connection was used. */
  seen(id: string, now = Date.now()): void {
    for (const device of this.#byHash.values()) if (device.id === id) this.#seen(device, now);
  }

  #seen(device: DeviceRow, now: number): void {
    if (device.lastSeenAt !== undefined && now - Date.parse(device.lastSeenAt) < SEEN_EVERY_MS) return;
    device.lastSeenAt = new Date(now).toISOString();
    this.#db.setDeviceSeen(device.id, device.lastSeenAt);
    this.#changed();
  }

  /** Forgets a device; false when there is none with that id. */
  revoke(id: string): boolean {
    for (const [hash, device] of this.#byHash) {
      if (device.id !== id) continue;
      this.#byHash.delete(hash);
      this.#db.removeDevice(id);
      this.#changed();
      return true;
    }
    return false;
  }

  /** Forgets the devices of a removed user (the database already deleted them). */
  forgetUser(userId: string): void {
    for (const [hash, device] of this.#byHash) if (device.userId === userId) this.#byHash.delete(hash);
    this.closePairingFor(userId);
  }
}
