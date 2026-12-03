/**
 * Staged firmware rollouts (ADR 0022, phase 3).
 *
 * - **Order:** one release from the releases folder goes to the first box (the canary) alone, then to the
 *   rest `batchSize` at a time.
 * - **Each box:** before its update, the box is backed up. After the update, it is watched for `watchMinutes`
 *   with the health rules, judged only on what it said since its update.
 * - **A failure:** a failed update, or a box unhealthy after its update, stops the rollout. It opens a
 *   critical incident for the field technician, and puts the box's previous image back when that image is in
 *   the releases folder.
 * - **Skipped:** boxes that are offline, in maintenance or already on the version are left out.
 *
 * A rollout is kept as JSON (`rollouts`). After a restart, an update that was in flight cannot be followed,
 * so its rollout pauses for the owner to look.
 */
import type {
  DeviceEvent,
  FirmwareKind,
  FirmwareRelease,
  OWNER_USER_ID as OwnerId,
  Rollout,
  RolloutStep,
} from "@vidar/protocol";
import type { EspDeviceRow, ServiceDatabase } from "./db.ts";
import type { FieldManager } from "./field.ts";
import { BY_SERVICE } from "./field.ts";
import type { Finding } from "./field-health.ts";
import type { NewInboxItem } from "./inbox.ts";
import { RequestError } from "./runs.ts";

const TICK_MS = 30_000;
/** Finished rollouts stay in the view this long. */
const SHOWN_MS = 7 * 24 * 60 * 60_000;
/** Rules that make a box unhealthy after its update. */
const UNHEALTHY = new Set([
  "offline",
  "flapping",
  "error_event",
  "crash_reset",
  "reboot_loop",
  "firmware_failed",
  "rolled_back",
  "stm_error",
  "box_fault",
]);
const IN_FLIGHT: ReadonlySet<RolloutStep["state"]> = new Set([
  "backing_up",
  "updating",
  "watching",
  "rolling_back",
]);

export interface RolloutDeps {
  db: ServiceDatabase;
  devices: {
    list(): EspDeviceRow[];
    get(deviceId: string): EspDeviceRow | undefined;
    releases(deviceId: string): FirmwareRelease[];
    firmware(params: { deviceId: string; kind: FirmwareKind; path: string; version?: string }): Promise<void>;
  };
  field: Pick<FieldManager, "maintenanceOf" | "open" | "update">;
  scanner: {
    snapshot(deviceId: string, reason: string, by: string): Promise<unknown>;
    health(deviceId: string, since: number): Finding[];
    botFor(owner: Finding["owner"]): string | undefined;
  };
  inbox: { add(item: NewInboxItem, userId: typeof OwnerId): void };
  owner: typeof OwnerId;
  changed(): void;
  now?: () => number;
  tickMs?: number;
}

export class RolloutManager {
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly deps: RolloutDeps) {
    this.#now = deps.now ?? Date.now;
  }

  #iso(offsetMs = 0): string {
    return new Date(this.#now() + offsetMs).toISOString();
  }

  list(): Rollout[] {
    return this.deps.db.listRollouts(this.#iso(-SHOWN_MS));
  }

  #running(): Rollout | undefined {
    return this.list().find((r) => r.status === "running" || r.status === "paused");
  }

  #save(rollout: Rollout): void {
    rollout.updatedAt = this.#iso();
    this.deps.db.saveRollout(rollout);
    this.deps.changed();
  }

  /** Picks up after a restart: an update that was in flight cannot be followed, so its rollout pauses. */
  start(): void {
    for (const rollout of this.list()) {
      let lost = false;
      for (const step of rollout.steps)
        if (step.state === "backing_up" || step.state === "updating" || step.state === "rolling_back") {
          step.state = "failed";
          step.note = "The service restarted during this box's update; check the box before going on.";
          step.finishedAt = this.#iso();
          lost = true;
        }
      if (!lost) continue;
      if (rollout.status === "running") {
        rollout.status = "paused";
        rollout.note = "Paused: the service restarted during an update.";
      }
      this.#save(rollout);
    }
    this.#timer = setInterval(() => this.tick(), this.deps.tickMs ?? TICK_MS);
    this.#timer.unref?.();
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  /** `rollout_start`: plans the boxes and updates the canary. */
  begin(params: {
    kind: "esp" | "stm";
    version: string;
    deviceIds?: readonly string[];
    batchSize?: number;
    watchMinutes?: number;
    by: string;
  }): string {
    if (this.#running())
      throw new RequestError("A rollout is running or paused already; finish or stop it first.");
    const devices = params.deviceIds
      ? params.deviceIds.map((id) => {
          const device = this.deps.devices.get(id);
          if (!device) throw new RequestError(`No box ${id}.`);
          return device;
        })
      : this.deps.devices.list();
    const steps: RolloutStep[] = [];
    for (const device of devices) {
      const releases = this.deps.devices.releases(device.id);
      const release = releases.find((r) => r.kind === params.kind && r.version === params.version);
      if (!release) {
        if (params.deviceIds)
          throw new RequestError(
            `${device.label} takes no ${params.kind} ${params.version} from the releases folder.`,
          );
        continue;
      }
      const from = params.kind === "esp" ? device.info?.firmware : undefined;
      const fromPath = from
        ? releases.find((r) => r.kind === params.kind && r.version === from)?.path
        : undefined;
      steps.push({
        deviceId: device.id,
        label: device.label,
        state: from === params.version ? "skipped" : "pending",
        path: release.path,
        ...(from ? { from } : {}),
        ...(fromPath ? { fromPath } : {}),
        ...(from === params.version ? { note: "Already on this version." } : {}),
      });
    }
    if (!steps.some((s) => s.state === "pending"))
      throw new RequestError(
        steps.length === 0
          ? `No box takes ${params.kind} ${params.version} from the releases folder.`
          : `Every box that takes it runs ${params.version} already.`,
      );
    const now = this.#iso();
    const rollout: Rollout = {
      id: crypto.randomUUID().slice(0, 8),
      kind: params.kind,
      version: params.version,
      status: "running",
      batchSize: params.batchSize ?? 2,
      watchMinutes: params.watchMinutes ?? 15,
      steps,
      by: params.by,
      startedAt: now,
      updatedAt: now,
    };
    this.#save(rollout);
    this.tick();
    return rollout.id;
  }

  control(rolloutId: string, action: "pause" | "resume" | "stop"): void {
    const rollout = this.list().find((r) => r.id === rolloutId);
    if (!rollout) throw new RequestError("That rollout is gone.");
    if (rollout.status !== "running" && rollout.status !== "paused")
      throw new RequestError(`This rollout is ${rollout.status} already.`);
    rollout.status = action === "pause" ? "paused" : action === "resume" ? "running" : "stopped";
    if (action === "stop") rollout.note = "Stopped by you; boxes already updated keep their new firmware.";
    else delete rollout.note;
    this.#save(rollout);
    if (action === "resume") this.tick();
  }

  /** A board event: a finished update moves its box on. */
  event(deviceId: string, event: DeviceEvent): void {
    if (event.name !== "firmware") return;
    // A failed rollout still follows the rollback of its bad box.
    const rollout = this.list().find((r) =>
      r.steps.some((s) => s.deviceId === deviceId && (s.state === "updating" || s.state === "rolling_back")),
    );
    const step = rollout?.steps.find(
      (s) => s.deviceId === deviceId && (s.state === "updating" || s.state === "rolling_back"),
    );
    if (!rollout || !step) return;
    const ok = event.data.ok === true;
    if (step.state === "rolling_back") {
      step.state = ok ? "rolled_back" : "failed";
      step.note =
        `${step.note ?? ""} ${ok ? `Back on ${step.from}.` : `Putting ${step.from} back failed: ${String(event.data.error ?? "no reason")}.`}`.trim();
      step.finishedAt = this.#iso();
      this.#save(rollout);
      return;
    }
    if (ok) {
      step.state = "watching";
      step.watchUntil = this.#iso(rollout.watchMinutes * 60_000);
      this.#save(rollout);
      return;
    }
    this.#fail(
      rollout,
      step,
      `The update failed at ${String(event.data.stage ?? "?")}: ${String(event.data.error ?? "no reason given")}.`,
      false,
    );
  }

  /** Moves running rollouts on: finished watches, then the next boxes. */
  tick(): void {
    const rollout = this.#running();
    if (rollout?.status !== "running") return;
    let changed = false;
    for (const step of rollout.steps) {
      if (step.state !== "watching") continue;
      const since = Date.parse(step.startedAt ?? rollout.startedAt);
      const bad = this.deps.scanner.health(step.deviceId, since).filter((f) => UNHEALTHY.has(f.rule));
      if (bad.length > 0) {
        this.#fail(rollout, step, bad.map((f) => `${f.title}: ${f.evidence}`).join("\n"), true);
        return;
      }
      if (this.#now() >= Date.parse(step.watchUntil ?? "")) {
        step.state = "healthy";
        step.finishedAt = this.#iso();
        changed = true;
      }
    }
    if (rollout.steps.some((s) => IN_FLIGHT.has(s.state))) {
      if (changed) this.#save(rollout);
      return;
    }
    const pending = rollout.steps.filter((s) => s.state === "pending");
    if (pending.length === 0) {
      rollout.status = "done";
      const updated = rollout.steps.filter((s) => s.state === "healthy").length;
      rollout.note = `${updated} box${updated === 1 ? "" : "es"} updated.`;
      this.#save(rollout);
      this.deps.inbox.add(
        {
          kind: "incident",
          tone: "ok",
          title: `Rollout of ${rollout.kind} ${rollout.version} done`,
          detail: rollout.steps
            .map((s) => `${s.label}: ${s.state}${s.note ? ` (${s.note})` : ""}`)
            .join("\n"),
        },
        this.deps.owner,
      );
      return;
    }
    // The canary goes alone; once it is through, the rest go a batch at a time.
    const started = rollout.steps.some((s) => s.state !== "pending" && s.state !== "skipped");
    for (const step of pending.slice(0, started ? rollout.batchSize : 1)) void this.#update(rollout, step);
    this.#save(rollout);
  }

  async #update(rollout: Rollout, step: RolloutStep): Promise<void> {
    const device = this.deps.devices.get(step.deviceId);
    const skip = (note: string) => {
      step.state = "skipped";
      step.note = note;
      step.finishedAt = this.#iso();
    };
    if (!device) skip("Removed from Vidar.");
    else if (!device.online) skip("Offline when its turn came.");
    else if (this.deps.field.maintenanceOf({ deviceId: device.id }))
      skip("In maintenance when its turn came.");
    if (step.state === "skipped") {
      this.#save(rollout);
      this.tick();
      return;
    }
    step.state = "backing_up";
    step.startedAt = this.#iso();
    this.#save(rollout);
    try {
      await this.deps.scanner.snapshot(
        step.deviceId,
        `before ${rollout.kind} ${rollout.version}`,
        BY_SERVICE,
      );
    } catch (error) {
      step.note = `No backup: ${error instanceof Error ? error.message : String(error)}`;
    }
    step.state = "updating";
    this.#save(rollout);
    try {
      await this.deps.devices.firmware({
        deviceId: step.deviceId,
        kind: rollout.kind,
        path: step.path,
        version: rollout.version,
      });
    } catch (error) {
      this.#fail(
        rollout,
        step,
        `The update could not start: ${error instanceof Error ? error.message : String(error)}`,
        false,
      );
    }
  }

  /** Stops the rollout on a bad box: an incident for the technician, and its old image back when there is one. */
  #fail(rollout: Rollout, step: RolloutStep, why: string, flashed: boolean): void {
    step.state = "failed";
    step.note = why;
    step.finishedAt = this.#iso();
    rollout.status = "failed";
    rollout.note = `Stopped at ${step.label}.`;
    const { incident } = this.deps.field.open({
      title: `Rollout of ${rollout.kind} ${rollout.version} stopped: ${step.label} ${flashed ? "is unhealthy after its update" : "could not be updated"}`,
      severity: "critical",
      rule: "rollout",
      deviceId: step.deviceId,
      evidence: why,
      by: BY_SERVICE,
    });
    const botId = this.deps.scanner.botFor("technician");
    if (botId) this.deps.field.update(incident.id, { botId, by: BY_SERVICE });
    if (flashed && step.fromPath && step.from) {
      step.state = "rolling_back";
      step.note = `${why}\nPutting ${step.from} back.`;
      void this.deps.devices
        .firmware({ deviceId: step.deviceId, kind: rollout.kind, path: step.fromPath, version: step.from })
        .catch((error: unknown) => {
          step.state = "failed";
          step.note = `${why}\nPutting ${step.from} back could not start: ${error instanceof Error ? error.message : String(error)}`;
          this.#save(rollout);
        });
    } else if (flashed)
      step.note = `${why}\nIts previous image is not in the releases folder: nothing was put back.`;
    this.#save(rollout);
  }
}
