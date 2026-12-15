/**
 * The field tools (ADR 0022, phase 2): sites and their boxes' identity cards, each box's history, incidents
 * and maintenance windows. The owner's agents and bots share them; the service names who acted in each
 * incident's log. Sites, boxes and incidents are named by id or by name.
 */
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalPositiveInt, optionalString, stringArg } from "./tools.ts";

type Json = Record<string, unknown>;

/** What the service offers a session for the field; every method rejects with a message for the model. */
export interface FieldAccess {
  sites(): Json[];
  site(nameOrId: string): Json;
  saveSite(fields: {
    id?: string;
    name?: string;
    customer?: string;
    address?: string;
    contact?: string;
    notes?: string;
  }): Json;
  /** A box with its identity card, its site, its maintenance window and its open incidents. */
  box(nameOrId: string): Json;
  setBox(
    nameOrId: string,
    fields: { site?: string | null; system?: string; installedAt?: string | null; notes?: string },
  ): Json;
  history(nameOrId: string, options: { last: number; sinceHours?: number; names?: string[] }): Json[];
  incidents(filter: { all: boolean; box?: string; site?: string }): Json[];
  incident(id: string): Json;
  /** Opens one, or counts it again when the same problem is open already (`created` false). */
  openIncident(fields: {
    title: string;
    severity: "info" | "warning" | "critical";
    box?: string;
    site?: string;
    evidence?: string;
    rule?: string;
  }): { incident: Json; created: boolean };
  updateIncident(
    id: string,
    change: {
      status?: "open" | "fixing" | "waiting" | "escalated" | "resolved";
      note?: string;
      assign?: string;
      issueUrl?: string;
    },
  ): Json;
  maintenance(): Json[];
  startMaintenance(target: string, hours: number, reason: string): Json;
  endMaintenance(id: string): void;
  /** Takes a photo with a box's camera and adds it to an incident (phase 3). */
  photo?(incidentId: string, box: string): Promise<Json>;
  /** Backs a box's status and Wi-Fi networks up now. */
  backup?(box: string): Promise<Json>;
  /** A box's backups, newest first (`full`: with everything each holds). */
  backups?(box: string, full: boolean): Json[];
  rollouts?(): Json[];
  /** The infrastructure's latest reading (brokers, disk, memory, CPU, certificates, the way out); `fresh` probes now. */
  infra?(fresh: boolean): Promise<Json>;
  /** The engineer's repository: the working copy, CI on the watched branch, bot pull requests; `fresh` looks at GitHub now. */
  repo?(fresh: boolean): Promise<Json>;
  /** Work orders (phase 6): those open and recent, and the team members who can go. */
  workOrders?(): Json[];
  technicians?(): Json[];
  /** Writes a work order (no `id`) or changes one: it goes on the board and into its technician's inbox. */
  saveWorkOrder?(fields: {
    id?: string;
    kind?: "visit" | "install";
    title?: string;
    site?: string;
    box?: string;
    incident?: string;
    technician?: string;
    symptom?: string;
    steps?: string;
    parts?: string[];
    visitAt?: string;
  }): Json;
  notices?(): Json[];
  /** A draft for the owner to approve; nothing reaches the customer without them. */
  draftNotice?(fields: {
    site?: string;
    incident?: string;
    channel: "whatsapp" | "email";
    to: string;
    subject?: string;
    body: string;
  }): Json;
  stock?(): Json[];
  /** The counted facts of the last `days` (phase 7): incidents, repairs, uptime, the team's work. */
  reportFacts?(days: number): Json;
  /** The words of a report the service asked for; it goes to the user if it has not yet. */
  publishReport?(id: string, text: string): Json;
  adjustStock?(name: string, delta: number, note?: string): Json;
  startRollout?(params: {
    kind: "esp" | "stm";
    version: string;
    boxes?: string[];
    batchSize?: number;
    watchMinutes?: number;
  }): Json;
  controlRollout?(id: string, action: "pause" | "resume" | "stop"): Json;
}

const json = (value: unknown) => JSON.stringify(value, null, 1);

/** Runs a field call and turns a rejection into a tool error the model reads. */
async function attempt(run: () => unknown): Promise<{ ok: true; output: string }> {
  try {
    const value = await run();
    return { ok: true, output: typeof value === "string" ? value : json(value) };
  } catch (error) {
    throw new ToolError(error instanceof Error ? error.message : String(error));
  }
}

const op = (args: Record<string, unknown>, fallback: string, allowed: readonly string[]) => {
  const value = optionalString(args, "op") ?? fallback;
  if (!allowed.includes(value)) throw new ToolError(`op is one of ${allowed.join(", ")}.`);
  return value;
};

export function fieldTools(access: FieldAccess): HarnessTool[] {
  const site: HarnessTool = {
    definition: {
      name: "site",
      description:
        "Sites where boxes are installed: a customer's building, a plant room. op list: every site. op get {site}: one site with its boxes. " +
        "op save {site?, name, customer, address, contact, notes}: add a site (no site) or change one (only the fields given change).",
      parameters: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["list", "get", "save"], description: "list (default), get or save." },
          site: { type: "string", description: "The site's id or name." },
          name: { type: "string" },
          customer: { type: "string" },
          address: { type: "string" },
          contact: { type: "string", description: "Who to reach there and how." },
          notes: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const which = op(args, "list", ["list", "get", "save"]);
      if (which === "list") return { summary: "List sites", run: () => attempt(() => access.sites()) };
      if (which === "get") {
        const name = stringArg(args, "site");
        return { summary: `Site ${name}`, run: () => attempt(() => access.site(name)) };
      }
      const fields = Object.fromEntries(
        (["name", "customer", "address", "contact", "notes"] as const).flatMap((key) => {
          const value = optionalString(args, key);
          return value === undefined ? [] : [[key, value]];
        }),
      );
      const id = optionalString(args, "site");
      return {
        summary: `Save site ${fields.name ?? id ?? ""}`,
        run: () => attempt(() => access.saveSite({ ...(id ? { id } : {}), ...fields })),
      };
    },
  };

  const box: HarnessTool = {
    definition: {
      name: "box",
      description:
        "A field box's identity card: its site, the system it drives, when it was installed, notes; with its maintenance window and open incidents. " +
        'op get {box}. op set {box, site?, system?, installed_at?, notes?}: change what is given (site "" takes it off its site). ' +
        "Check it before you act on a box: in maintenance, leave it alone.",
      parameters: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["get", "set"], description: "get (default) or set." },
          box: { type: "string", description: "The box's id, name or alias." },
          site: { type: "string", description: "set: the site's id or name, or empty for none." },
          system: { type: "string", description: "set: what it drives, e.g. rooftop unit 2." },
          installed_at: { type: "string", description: "set: YYYY-MM-DD, or empty for unknown." },
          notes: { type: "string" },
        },
        required: ["box"],
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const which = op(args, "get", ["get", "set"]);
      const name = stringArg(args, "box");
      if (which === "get") return { summary: `Box ${name}`, run: () => attempt(() => access.box(name)) };
      const siteArg = optionalString(args, "site");
      const installed = optionalString(args, "installed_at");
      const system = optionalString(args, "system");
      const notes = optionalString(args, "notes");
      return {
        summary: `Update box ${name}`,
        run: () =>
          attempt(() =>
            access.setBox(name, {
              ...(siteArg === undefined ? {} : { site: siteArg.trim() || null }),
              ...(system === undefined ? {} : { system }),
              ...(installed === undefined ? {} : { installedAt: installed.trim() || null }),
              ...(notes === undefined ? {} : { notes }),
            }),
          ),
      };
    },
  };

  const history: HarnessTool = {
    definition: {
      name: "box_history",
      description:
        "What a box said, newest first: its events (online, offline, firmware, errors, anything the firmware sends) and a telemetry sample every 15 minutes (signal, uptime, boot count, reset reasons, firmware). " +
        "Use it to see patterns: how often it drops, when it restarted, how its signal moved.",
      parameters: {
        type: "object",
        properties: {
          box: { type: "string", description: "The box's id, name or alias." },
          last: { type: "integer", description: "How many records (default 50, at most 500)." },
          since_hours: { type: "integer", description: "Only the last this many hours." },
          names: {
            type: "array",
            items: { type: "string" },
            description: 'Only these event names, e.g. ["offline", "online"].',
          },
        },
        required: ["box"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const name = stringArg(args, "box");
      const last = Math.min(500, optionalPositiveInt(args, "last") ?? 50);
      const sinceHours = optionalPositiveInt(args, "since_hours");
      const names = Array.isArray(args.names)
        ? args.names.filter((n): n is string => typeof n === "string")
        : undefined;
      return {
        summary: `History of ${name}`,
        run: () =>
          attempt(() =>
            access.history(name, {
              last,
              ...(sinceHours === undefined ? {} : { sinceHours }),
              ...(names && names.length > 0 ? { names } : {}),
            }),
          ),
      };
    },
  };

  const incident: HarnessTool = {
    definition: {
      name: "incident",
      description:
        "Incidents: problems in the field someone follows until they are over. op list {all?, box?, site?}: open ones (all: with those resolved lately). op get {id}. " +
        "op open {title, severity info|warning|critical, box?, site?, evidence?}: raise one (the same problem open already is counted again instead). " +
        "op note {id, note}: log what you did or found. op status {id, status fixing|waiting|escalated|resolved, note}: fixing when you start, waiting on someone or something, escalated hands it to the user, resolved with what fixed it. " +
        "op assign {id, to}: hand it to a bot (@handle) or yourself (me). op link_issue {id, url}: the GitHub issue that follows it. " +
        "op photo {id, box}: take a photo with a box's camera as evidence (boxes with a camera only).",
      parameters: {
        type: "object",
        properties: {
          op: {
            type: "string",
            enum: ["list", "get", "open", "note", "status", "assign", "link_issue", "photo"],
            description: "list (default), get, open, note, status, assign, link_issue or photo.",
          },
          id: { type: "string" },
          all: { type: "boolean" },
          box: { type: "string" },
          site: { type: "string" },
          title: { type: "string" },
          severity: { type: "string", enum: ["info", "warning", "critical"] },
          evidence: { type: "string", description: "open: what you saw (readings, event data)." },
          status: { type: "string", enum: ["open", "fixing", "waiting", "escalated", "resolved"] },
          note: { type: "string" },
          to: { type: "string", description: "assign: @handle of a bot, or me." },
          url: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const which = op(args, "list", [
        "list",
        "get",
        "open",
        "note",
        "status",
        "assign",
        "link_issue",
        "photo",
      ]);
      if (which === "list") {
        const boxName = optionalString(args, "box");
        const siteName = optionalString(args, "site");
        return {
          summary: "List incidents",
          run: () =>
            attempt(() =>
              access.incidents({
                all: args.all === true,
                ...(boxName ? { box: boxName } : {}),
                ...(siteName ? { site: siteName } : {}),
              }),
            ),
        };
      }
      if (which === "open") {
        const title = stringArg(args, "title").trim();
        const severity = optionalString(args, "severity") ?? "warning";
        if (!["info", "warning", "critical"].includes(severity))
          throw new ToolError("severity is info, warning or critical.");
        const boxName = optionalString(args, "box");
        const siteName = optionalString(args, "site");
        const evidence = optionalString(args, "evidence");
        return {
          summary: `Open incident: ${title}`,
          run: () =>
            attempt(() => {
              const { incident: opened, created } = access.openIncident({
                title,
                severity: severity as "info" | "warning" | "critical",
                ...(boxName ? { box: boxName } : {}),
                ...(siteName ? { site: siteName } : {}),
                ...(evidence ? { evidence } : {}),
              });
              return created ? opened : { seenAgain: true, ...opened };
            }),
        };
      }
      const id = stringArg(args, "id");
      if (which === "get")
        return { summary: `Incident ${id}`, run: () => attempt(() => access.incident(id)) };
      const note = optionalString(args, "note")?.trim();
      if (which === "note") {
        if (!note) throw new ToolError("note is empty.");
        return {
          summary: `Incident ${id}: note`,
          run: () => attempt(() => access.updateIncident(id, { note })),
        };
      }
      if (which === "status") {
        const status = stringArg(args, "status");
        if (!["open", "fixing", "waiting", "escalated", "resolved"].includes(status))
          throw new ToolError("status is open, fixing, waiting, escalated or resolved.");
        if (status === "resolved" && !note) throw new ToolError("Say what fixed it in note.");
        return {
          summary: `Incident ${id}: ${status}`,
          run: () =>
            attempt(() =>
              access.updateIncident(id, {
                status: status as "open" | "fixing" | "waiting" | "escalated" | "resolved",
                ...(note ? { note } : {}),
              }),
            ),
        };
      }
      if (which === "assign") {
        const to = stringArg(args, "to").trim();
        return {
          summary: `Incident ${id}: to ${to}`,
          run: () => attempt(() => access.updateIncident(id, { assign: to, ...(note ? { note } : {}) })),
        };
      }
      if (which === "photo") {
        const boxName = stringArg(args, "box");
        const take = access.photo;
        if (!take) throw new ToolError("No camera is reachable here.");
        return {
          summary: `Incident ${id}: photo from ${boxName}`,
          run: () => attempt(() => take(id, boxName)),
        };
      }
      const url = stringArg(args, "url").trim();
      return {
        summary: `Incident ${id}: issue ${url}`,
        run: () => attempt(() => access.updateIncident(id, { issueUrl: url })),
      };
    },
  };

  const maintenance: HarnessTool = {
    definition: {
      name: "maintenance",
      description:
        "Maintenance windows: while one is on, no incident is raised for its site or box and no bot acts on it. op list: the windows in force. " +
        "op start {target, hours, reason}: a site or box name, e.g. when a technician works there. op end {id}.",
      parameters: {
        type: "object",
        properties: {
          op: {
            type: "string",
            enum: ["list", "start", "end"],
            description: "list (default), start or end.",
          },
          target: { type: "string", description: "start: the site's or box's name or id." },
          hours: { type: "number", description: "start: how long, e.g. 2 or 0.5." },
          reason: { type: "string" },
          id: { type: "string", description: "end: the window's id." },
        },
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const which = op(args, "list", ["list", "start", "end"]);
      if (which === "list")
        return { summary: "List maintenance", run: () => attempt(() => access.maintenance()) };
      if (which === "end") {
        const id = stringArg(args, "id");
        return {
          summary: `End maintenance ${id}`,
          run: () =>
            attempt(() => {
              access.endMaintenance(id);
              return "Ended.";
            }),
        };
      }
      const target = stringArg(args, "target");
      const hours = args.hours;
      if (typeof hours !== "number" || !(hours > 0)) throw new ToolError("hours must be a positive number.");
      const reason = optionalString(args, "reason") ?? "";
      return {
        summary: `Maintenance on ${target} for ${hours} h`,
        run: () => attempt(() => access.startMaintenance(target, hours, reason)),
      };
    },
  };

  const backup: HarnessTool = {
    definition: {
      name: "box_backup",
      description:
        "Backups of a box's status (STATUS, STM STATUS) and saved Wi-Fi networks: taken once a day and before every update. " +
        "op take {box}: back it up now. op list {box}: its backups. op get {box, full: true}: with everything each holds, to compare with now or put settings back (Wi-Fi passwords are never in a backup: ask the user for one you need).",
      parameters: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["take", "list", "get"], description: "list (default), take or get." },
          box: { type: "string", description: "The box's id, name or alias." },
        },
        required: ["box"],
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const which = op(args, "list", ["take", "list", "get"]);
      const name = stringArg(args, "box");
      if (which === "take") {
        const take = access.backup;
        if (!take) throw new ToolError("Backups are not reachable here.");
        return { summary: `Back up ${name}`, run: () => attempt(() => take(name)) };
      }
      const list = access.backups;
      if (!list) throw new ToolError("Backups are not reachable here.");
      return { summary: `Backups of ${name}`, run: () => attempt(() => list(name, which === "get")) };
    },
  };

  const rollout: HarnessTool = {
    definition: {
      name: "rollout",
      description:
        "Staged firmware rollouts: the first box (the canary) alone, then the rest a batch at a time; each box is backed up before and watched after its update, and an unhealthy one stops the rollout and gets its previous image back. " +
        "op list: rollouts running and recent. op start {kind esp|stm, version, boxes?, batch_size?, watch_minutes?}: a release from the releases folder (device_firmware op releases lists them) to the boxes given, or to all that take it. op pause|resume|stop {id}.",
      parameters: {
        type: "object",
        properties: {
          op: {
            type: "string",
            enum: ["list", "start", "pause", "resume", "stop"],
            description: "list (default), start, pause, resume or stop.",
          },
          id: { type: "string" },
          kind: { type: "string", enum: ["esp", "stm"] },
          version: { type: "string" },
          boxes: { type: "array", items: { type: "string" }, description: "start: the boxes, canary first." },
          batch_size: {
            type: "integer",
            description: "start: boxes at a time after the canary (default 2).",
          },
          watch_minutes: {
            type: "integer",
            description: "start: how long each box is watched (default 15).",
          },
        },
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const which = op(args, "list", ["list", "start", "pause", "resume", "stop"]);
      if (which === "list") {
        const list = access.rollouts;
        if (!list) throw new ToolError("Rollouts are not reachable here.");
        return { summary: "List rollouts", run: () => attempt(() => list()) };
      }
      if (which === "start") {
        const start = access.startRollout;
        if (!start) throw new ToolError("Rollouts are not reachable here.");
        const kind = stringArg(args, "kind");
        if (kind !== "esp" && kind !== "stm") throw new ToolError("kind is esp or stm.");
        const version = stringArg(args, "version").trim();
        const boxes = Array.isArray(args.boxes)
          ? args.boxes.filter((b): b is string => typeof b === "string")
          : undefined;
        const batchSize = optionalPositiveInt(args, "batch_size");
        const watchMinutes = optionalPositiveInt(args, "watch_minutes");
        return {
          summary: `Roll out ${kind} ${version}`,
          run: () =>
            attempt(() =>
              start({
                kind,
                version,
                ...(boxes && boxes.length > 0 ? { boxes } : {}),
                ...(batchSize === undefined ? {} : { batchSize }),
                ...(watchMinutes === undefined ? {} : { watchMinutes }),
              }),
            ),
        };
      }
      const control = access.controlRollout;
      if (!control) throw new ToolError("Rollouts are not reachable here.");
      const id = stringArg(args, "id");
      return {
        summary: `${which} rollout ${id}`,
        run: () => attempt(() => control(id, which as "pause" | "resume" | "stop")),
      };
    },
  };

  const infra: HarnessTool = {
    definition: {
      name: "infra",
      description:
        "The infrastructure the field depends on: each MQTT broker's connection and how fast it answers, this computer's disk, memory and CPU, this service's event loop, TLS certificates' end dates, the way out to the internet and DNS. " +
        "It is read every few minutes; check: true reads it again now. Fix what it shows with the shell, then check again.",
      parameters: {
        type: "object",
        properties: {
          check: { type: "boolean", description: "Read it again now instead of the latest reading." },
        },
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const read = access.infra;
      if (!read) throw new ToolError("The infrastructure checks are not reachable here.");
      const fresh = args.check === true;
      return {
        summary: fresh ? "Check the infrastructure" : "Infrastructure status",
        run: () => attempt(() => read(fresh)),
      };
    },
  };

  const repo: HarnessTool = {
    definition: {
      name: "repo",
      description:
        "The firmware repository the engineer works on: its working copy on this computer, the latest CI run of each workflow on the watched branch, and the pull requests from bot/ branches with their state. " +
        "It is looked at every few minutes; check: true looks now. Read a failing run's log with the shell (gh run view <id> --log-failed).",
      parameters: {
        type: "object",
        properties: { check: { type: "boolean", description: "Look at GitHub now." } },
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const read = access.repo;
      if (!read) throw new ToolError("No repository is watched here.");
      const fresh = args.check === true;
      return {
        summary: fresh ? "Look at the repository on GitHub" : "Repository status",
        run: () => attempt(() => read(fresh)),
      };
    },
  };

  const workOrder: HarnessTool = {
    definition: {
      name: "work_order",
      description:
        "Work orders send a technician on the team to a site. op list: open and recent ones, and the technicians. " +
        "op save {id?, kind visit|install, title, site?, box?, incident?, technician?, symptom, steps, parts?, visit_at?}: write one (no id) or change one; it goes on the board and into the technician's inbox with the site's address and contact, and the incident waits for it. " +
        "Write steps a person on site can follow without you: what to check, what to replace, what to tell the customer. You are woken when the technician reports back.",
      parameters: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["list", "save"], description: "list (default) or save." },
          id: { type: "string" },
          kind: { type: "string", enum: ["visit", "install"] },
          title: { type: "string" },
          site: { type: "string" },
          box: { type: "string" },
          incident: { type: "string" },
          technician: { type: "string", description: "A team member's name." },
          symptom: { type: "string" },
          steps: { type: "string", description: "Markdown, numbered." },
          parts: { type: "array", items: { type: "string" }, description: "Stock item names to take." },
          visit_at: { type: "string", description: "When the visit is planned, ISO time." },
        },
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const which = op(args, "list", ["list", "save"]);
      if (which === "list") {
        const list = access.workOrders;
        const technicians = access.technicians;
        if (!list || !technicians) throw new ToolError("Work orders are not reachable here.");
        return {
          summary: "List work orders",
          run: () => attempt(() => ({ workOrders: list(), technicians: technicians() })),
        };
      }
      const save = access.saveWorkOrder;
      if (!save) throw new ToolError("Work orders are not reachable here.");
      const text = (key: string) => optionalString(args, key);
      const kind = text("kind");
      if (kind !== undefined && kind !== "visit" && kind !== "install")
        throw new ToolError("kind is visit or install.");
      const parts = Array.isArray(args.parts)
        ? args.parts.filter((p): p is string => typeof p === "string")
        : undefined;
      const fields = Object.fromEntries(
        (
          [
            ["id", text("id")],
            ["kind", kind],
            ["title", text("title")],
            ["site", text("site")],
            ["box", text("box")],
            ["incident", text("incident")],
            ["technician", text("technician")],
            ["symptom", text("symptom")],
            ["steps", text("steps")],
            ["parts", parts],
            ["visitAt", text("visit_at")],
          ] as const
        ).filter(([, value]) => value !== undefined),
      );
      if (!fields.id && !fields.title) throw new ToolError("A new work order needs a title.");
      return { summary: `Work order ${fields.title ?? fields.id}`, run: () => attempt(() => save(fields)) };
    },
  };

  const notice: HarnessTool = {
    definition: {
      name: "customer_notice",
      description:
        "Messages to customers are drafts the user approves and sends from their own WhatsApp or e-mail: you never reach a customer yourself. " +
        "op list: drafts and recent ones. op draft {channel whatsapp|email, to, body, subject?, site?, incident?}: to is the phone number or e-mail from the site's contact (site get). " +
        "Write plainly and briefly in the customer's language: what happened, what is being done, when it will be fixed.",
      parameters: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["list", "draft"], description: "list (default) or draft." },
          channel: { type: "string", enum: ["whatsapp", "email"] },
          to: { type: "string" },
          subject: { type: "string" },
          body: { type: "string" },
          site: { type: "string" },
          incident: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const which = op(args, "list", ["list", "draft"]);
      if (which === "list") {
        const list = access.notices;
        if (!list) throw new ToolError("Customer notices are not reachable here.");
        return { summary: "List customer notices", run: () => attempt(() => list()) };
      }
      const draft = access.draftNotice;
      if (!draft) throw new ToolError("Customer notices are not reachable here.");
      const channel = stringArg(args, "channel");
      if (channel !== "whatsapp" && channel !== "email") throw new ToolError("channel is whatsapp or email.");
      const to = stringArg(args, "to").trim();
      const body = stringArg(args, "body").trim();
      if (!to || !body) throw new ToolError("to and body are needed.");
      const subject = optionalString(args, "subject");
      const siteName = optionalString(args, "site");
      const incidentId = optionalString(args, "incident");
      return {
        summary: `Draft a notice to ${to}`,
        run: () =>
          attempt(() =>
            draft({
              channel,
              to,
              body,
              ...(subject ? { subject } : {}),
              ...(siteName ? { site: siteName } : {}),
              ...(incidentId ? { incident: incidentId } : {}),
            }),
          ),
      };
    },
  };

  const stock: HarnessTool = {
    definition: {
      name: "stock",
      description:
        "Spare boxes and parts. op list: every item with its quantity, minimum and place. op adjust {item, delta, note?}: take (negative) or add (positive), e.g. when a technician takes a spare box. " +
        "An item below its minimum opens an incident for you to order more.",
      parameters: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["list", "adjust"], description: "list (default) or adjust." },
          item: { type: "string", description: "adjust: the item's name or id." },
          delta: { type: "integer", description: "adjust: how many to add (negative to take)." },
          note: { type: "string", description: "adjust: why (which site, which work order)." },
        },
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const which = op(args, "list", ["list", "adjust"]);
      if (which === "list") {
        const list = access.stock;
        if (!list) throw new ToolError("Stock is not reachable here.");
        return { summary: "List stock", run: () => attempt(() => list()) };
      }
      const adjust = access.adjustStock;
      if (!adjust) throw new ToolError("Stock is not reachable here.");
      const item = stringArg(args, "item");
      const delta = args.delta;
      if (typeof delta !== "number" || !Number.isInteger(delta) || delta === 0)
        throw new ToolError("delta is a whole number other than 0.");
      const note = optionalString(args, "note");
      return {
        summary: `Stock ${item} ${delta > 0 ? "+" : ""}${delta}`,
        run: () => attempt(() => adjust(item, delta, note)),
      };
    },
  };

  const report: HarnessTool = {
    definition: {
      name: "report",
      description:
        "Reports and questions about how the field went. op facts {days 1-30}: the counted facts of the last days: incidents opened and resolved, mean repair time, what waits on whom, forecasts that came true, uptime per box and site, what each bot resolved, work orders, notices, low stock. " +
        "Use it to answer the user's questions with numbers. op publish {id, text}: the words of a report or a day summary (id day:YYYY-MM-DD) you were asked to write (Markdown, short); it goes to the user's inbox and phone.",
      parameters: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["facts", "publish"], description: "facts (default) or publish." },
          days: { type: "integer", description: "facts: how many days back (default 1)." },
          id: { type: "string", description: "publish: the report's id from the request." },
          text: { type: "string", description: "publish: the report." },
        },
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const which = op(args, "facts", ["facts", "publish"]);
      if (which === "facts") {
        const facts = access.reportFacts;
        if (!facts) throw new ToolError("Reports are not reachable here.");
        const days = typeof args.days === "number" ? Math.round(args.days) : 1;
        if (days < 1 || days > 30) throw new ToolError("days is 1 to 30.");
        return {
          summary: `Field facts, last ${days} day${days === 1 ? "" : "s"}`,
          run: () => attempt(() => facts(days)),
        };
      }
      const publish = access.publishReport;
      if (!publish) throw new ToolError("Reports are not reachable here.");
      const id = stringArg(args, "id");
      const text = stringArg(args, "text").trim();
      if (!text) throw new ToolError("text is the report.");
      return { summary: `Publish report ${id}`, run: () => attempt(() => publish(id, text)) };
    },
  };

  return [
    site,
    box,
    history,
    incident,
    maintenance,
    backup,
    rollout,
    infra,
    repo,
    workOrder,
    notice,
    stock,
    report,
  ];
}

/** What the system prompt says once the field tools are there. */
export const FIELD_RULES = [
  "- The field tools (site, box, box_history, incident, maintenance) hold what is known about the sites and the boxes in them. Before you act on a box, look at it with box: a box or site in maintenance is left alone.",
  "- A problem you follow is an incident: open it (the same problem open already is counted again), log each step with note, set fixing, waiting or escalated as it goes, and resolve it with what fixed it.",
];
