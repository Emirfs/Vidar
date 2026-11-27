/**
 * Field operations (ADR 0022, phase 6).
 *
 * - **Work orders:** a technician goes to a site with everything they need. Each one is a card on the board
 *   for that technician and an item in their inbox. Their report (or the card reaching Done) wakes the
 *   field operations bot, which checks the box and resolves the incident.
 * - **Customer notices:** bots only draft them. The owner approves, then sends them from their own WhatsApp
 *   or e-mail, so nothing reaches a customer without the owner.
 * - **Stock:** spare boxes and parts, each with a minimum. Falling below it opens an incident for the field
 *   operations bot, resolved when it is restocked.
 */
import {
  type BotRole,
  CustomerNotice,
  type FieldOpsView,
  type Incident,
  type NoticeChannel,
  type NoticeStatus,
  OWNER_USER_ID,
  type StockDraft,
  StockItem,
  type Task,
  type TaskStatus,
  WorkOrder,
  type WorkOrderDraft,
  type WorkOrderStatus,
} from "@cockpit/protocol";
import type { EspDeviceRow, ServiceDatabase } from "./db.ts";
import type { FieldManager } from "./field.ts";
import { BY_SERVICE } from "./field.ts";
import type { NewInboxItem } from "./inbox.ts";
import { RequestError } from "./runs.ts";

/**
 * A record checked against its schema before it is stored: what a bot writes reaches the database only
 * when every client can read it back.
 */
function checked<T>(
  schema: {
    safeParse(
      value: unknown,
    ):
      | { success: true; data: T }
      | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  },
  value: T,
): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new RequestError(`${issue?.path.join(".") || "value"}: ${issue?.message ?? "not valid"}`);
}

/** Finished work orders and decided notices stay in the view this long. */
const SHOWN_MS = 7 * 24 * 60 * 60_000;
export const STOCK_RULE = "stock_low";
/** How a work order's state shows on its card. */
const CARD_STATUS: Record<WorkOrderStatus, TaskStatus> = {
  open: "todo",
  scheduled: "in_progress",
  done: "review",
  cancelled: "done",
};

export interface FieldOpsDeps {
  db: ServiceDatabase;
  field: Pick<FieldManager, "open" | "update" | "openIncidents">;
  devices: { get(deviceId: string): EspDeviceRow | undefined; list(): EspDeviceRow[] };
  tasks: { set(task: Task): void };
  inbox: { add(item: NewInboxItem, userId: string): void };
  users(): readonly { id: string; name: string }[];
  bots: {
    list(): readonly {
      id: string;
      name: string;
      handle: string;
      role: BotRole;
      enabled: boolean;
      paused: boolean;
      model: string;
    }[];
    /** Wakes a bot about a work order its technician reported on. */
    notify(botId: string, text: string): void;
  };
  changed(): void;
  now?: () => number;
}

export class FieldOps {
  readonly #now: () => number;

  constructor(private readonly deps: FieldOpsDeps) {
    this.#now = deps.now ?? Date.now;
  }

  #iso(offset = 0): string {
    return new Date(this.#now() + offset).toISOString();
  }

  view(): FieldOpsView {
    const since = this.#iso(-SHOWN_MS);
    return {
      workOrders: this.deps.db.listWorkOrders(since),
      notices: this.deps.db.listNotices(since),
      stock: this.deps.db.listStock(),
    };
  }

  /** The field operations bot that is on, else the lead. */
  #bot(): string | undefined {
    const bots = this.deps.bots.list().filter((b) => b.enabled && !b.paused);
    return (bots.find((b) => b.role === "field_ops") ?? bots.find((b) => b.role === "lead"))?.id;
  }

  #site(siteId: string | undefined) {
    return siteId ? this.deps.db.listSites().find((s) => s.id === siteId) : undefined;
  }

  // Work orders.

  #cardText(order: WorkOrder): string {
    const site = this.#site(order.siteId);
    const device = order.deviceId ? this.deps.devices.get(order.deviceId) : undefined;
    const card = order.deviceId
      ? this.deps.db.listBoxProfiles().find((p) => p.deviceId === order.deviceId)
      : undefined;
    return [
      `**${order.kind === "install" ? "Installation" : "Visit"}**${order.visitAt ? ` · planned ${new Date(order.visitAt).toLocaleString()}` : ""}`,
      site
        ? `**Site:** ${site.name}${site.customer ? ` (${site.customer})` : ""}\n${site.address}${site.contact ? `\n**Contact:** ${site.contact}` : ""}`
        : "",
      device ? `**Box:** ${device.label}${card?.system ? ` · drives ${card.system}` : ""}` : "",
      order.symptom ? `**What is wrong:** ${order.symptom}` : "",
      order.steps ? `**What to do:**\n${order.steps}` : "",
      order.parts.length > 0 ? `**Take:** ${order.parts.join(", ")}` : "",
      order.incidentId ? `Incident ${order.incidentId}.` : "",
      "Report back on the Field page (Work orders) when it is done: what you found and what you did.",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  /** Puts the work order on the board for its technician (a new card, or its card brought up to date). */
  #card(order: WorkOrder): string {
    const bots = this.deps.bots.list();
    const model = (bots.find((b) => b.role === "field_ops") ?? bots[0])?.model;
    const id = order.taskId ?? crypto.randomUUID();
    this.deps.tasks.set({
      id,
      title: `Work order: ${order.title}`,
      description: this.#cardText(order),
      ...(model ? { engine: "cockpit" as const, model } : { engine: "claude" as const }),
      status: CARD_STATUS[order.status],
      priority: "high",
      labels: ["work order"],
      ...(order.technicianId ? { assigneeId: order.technicianId } : {}),
    });
    return id;
  }

  saveOrder(draft: WorkOrderDraft, by: string): string {
    const existing = draft.id ? this.deps.db.getWorkOrder(draft.id) : undefined;
    if (draft.id && !existing) throw new RequestError("That work order is gone.");
    if (draft.technicianId && !this.deps.users().some((u) => u.id === draft.technicianId))
      throw new RequestError("That technician is not on the team.");
    if (draft.deviceId && !this.deps.devices.get(draft.deviceId))
      throw new RequestError("That box was removed.");
    const now = this.#iso();
    const { id: _id, ...fields } = draft;
    const order: WorkOrder = {
      ...existing,
      ...fields,
      // A box's site, when the order names the box only.
      ...(fields.siteId || !fields.deviceId
        ? {}
        : { siteId: this.deps.db.listBoxProfiles().find((p) => p.deviceId === fields.deviceId)?.siteId }),
      id: existing?.id ?? crypto.randomUUID().slice(0, 8),
      status: existing?.status ?? (draft.visitAt ? "scheduled" : "open"),
      by: existing?.by ?? by,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (order.siteId === undefined) delete order.siteId;
    checked(WorkOrder, order);
    order.taskId = this.#card(order);
    this.deps.db.saveWorkOrder(checked(WorkOrder, order));
    const technician = this.deps.users().find((u) => u.id === order.technicianId);
    if (technician && technician.id !== existing?.technicianId)
      this.deps.inbox.add(
        {
          kind: "task",
          tone: "waiting",
          title: `Work order for you: ${order.title}`,
          detail: [this.#site(order.siteId)?.name, order.symptom].filter(Boolean).join(" · "),
          taskId: order.taskId,
        },
        technician.id,
      );
    if (!existing && order.incidentId)
      this.deps.field.update(order.incidentId, {
        status: "waiting",
        note: `Work order ${order.id} written${technician ? ` for ${technician.name}` : ""}: ${order.title}.`,
        by,
      });
    this.deps.changed();
    return order.id;
  }

  /** A report on a work order; done wakes the bot that follows its incident (or the field operations bot). */
  report(
    workOrderId: string,
    change: { status: Exclude<WorkOrderStatus, "open">; result?: string; visitAt?: string },
    by: string,
  ): WorkOrder {
    const order = this.deps.db.getWorkOrder(workOrderId);
    if (!order) throw new RequestError("That work order is gone.");
    if (order.status === "done" || order.status === "cancelled")
      throw new RequestError(`This work order is ${order.status} already.`);
    if (change.status === "done" && !change.result?.trim())
      throw new RequestError("Say what you found and what you did.");
    const next: WorkOrder = {
      ...order,
      status: change.status,
      ...(change.result ? { result: change.result.trim() } : {}),
      ...(change.visitAt ? { visitAt: change.visitAt } : {}),
      updatedAt: this.#iso(),
    };
    this.deps.db.saveWorkOrder(checked(WorkOrder, next));
    this.#card(next);
    if (next.status === "done" || next.status === "cancelled") {
      const incident = next.incidentId
        ? this.deps.field.openIncidents().find((i) => i.id === next.incidentId)
        : undefined;
      if (incident)
        this.deps.field.update(incident.id, {
          note: `Work order ${next.id} ${next.status} by ${by}${next.result ? `: ${next.result}` : ""}.`,
          by,
        });
      const botId = incident?.botId ?? this.#bot();
      if (botId)
        this.deps.bots.notify(
          botId,
          next.status === "done"
            ? `Work order ${next.id} "${next.title}" is done. The technician says: ${next.result}\n\n${incident ? `Check the box and resolve incident ${incident.id} with what fixed it, or say what is still wrong.` : "Check that it worked."}`
            : `Work order ${next.id} "${next.title}" was cancelled.${incident ? ` Incident ${incident.id} still needs a way forward.` : ""}`,
        );
    }
    this.deps.changed();
    return next;
  }

  /** A work order's card was moved to Done on the board: the order is done too. */
  cardSaved(task: Task, before: Task | undefined): void {
    if (task.status !== "done" || before?.status === "done") return;
    const order = this.deps.db.listWorkOrders(this.#iso(-SHOWN_MS)).find((o) => o.taskId === task.id);
    if (!order || order.status === "done" || order.status === "cancelled") return;
    this.report(
      order.id,
      { status: "done", result: "Moved to Done on the board without a report." },
      "the board",
    );
  }

  // Customer notices.

  draftNotice(
    fields: {
      siteId?: string;
      incidentId?: string;
      channel: NoticeChannel;
      to: string;
      subject?: string;
      body: string;
    },
    by: string,
  ): CustomerNotice {
    const notice: CustomerNotice = {
      id: crypto.randomUUID().slice(0, 8),
      ...fields,
      status: "draft",
      by,
      createdAt: this.#iso(),
    };
    this.deps.db.saveNotice(checked(CustomerNotice, notice));
    this.deps.inbox.add(
      {
        kind: "notice",
        tone: "waiting",
        title: `Customer notice to approve${this.#site(fields.siteId) ? ` for ${this.#site(fields.siteId)?.name}` : ""}`,
        detail: fields.body.slice(0, 500),
        noticeId: notice.id,
      },
      OWNER_USER_ID,
    );
    this.deps.changed();
    return notice;
  }

  /** The owner's decision; `sent` once they sent the approved text themselves. */
  decide(
    noticeId: string,
    change: { status: Exclude<NoticeStatus, "draft">; body?: string; note?: string },
  ): CustomerNotice {
    const notice = this.deps.db.getNotice(noticeId);
    if (!notice) throw new RequestError("That notice is gone.");
    if (notice.status === "sent" || notice.status === "rejected")
      throw new RequestError(`This notice was ${notice.status} already.`);
    if (change.status === "sent" && notice.status !== "approved")
      throw new RequestError("Approve the notice before marking it sent.");
    const next: CustomerNotice = {
      ...notice,
      status: change.status,
      ...(change.body ? { body: change.body } : {}),
      ...(change.note ? { note: change.note } : {}),
      decidedAt: this.#iso(),
    };
    this.deps.db.saveNotice(checked(CustomerNotice, next));
    // The bot that wrote the draft hears the decision (a sent notice needs no answer).
    const botId = this.deps.bots.list().find((b) => `@${b.handle}` === notice.by && b.enabled)?.id;
    if (botId && change.status !== "sent")
      this.deps.bots.notify(
        botId,
        `Your customer notice ${notice.id} to ${notice.to} was ${change.status} by the user${change.note ? `: ${change.note}` : "."}`,
      );
    this.deps.changed();
    return next;
  }

  /** Where an approved notice is sent from: a WhatsApp link or a mail link with the text filled in. */
  static sendLink(notice: CustomerNotice): string {
    if (notice.channel === "whatsapp")
      return `https://wa.me/${notice.to.replace(/\D/g, "")}?text=${encodeURIComponent(notice.body)}`;
    const subject = notice.subject ? `subject=${encodeURIComponent(notice.subject)}&` : "";
    return `mailto:${notice.to}?${subject}body=${encodeURIComponent(notice.body)}`;
  }

  // Stock.

  saveStock(draft: StockDraft): string {
    const existing = draft.id ? this.deps.db.listStock().find((i) => i.id === draft.id) : undefined;
    if (draft.id && !existing) throw new RequestError("That stock item was removed.");
    const item: StockItem = {
      ...draft,
      id: existing?.id ?? crypto.randomUUID().slice(0, 8),
      updatedAt: this.#iso(),
    };
    this.deps.db.saveStock(checked(StockItem, item));
    this.#checkStock(item, existing);
    this.deps.changed();
    return item.id;
  }

  removeStock(itemId: string): void {
    if (!this.deps.db.removeStock(itemId)) throw new RequestError("That stock item was removed already.");
    this.deps.changed();
  }

  /** Takes from or adds to an item (by id or name); returns it. */
  adjust(nameOrId: string, delta: number, by: string, note?: string): StockItem {
    const key = nameOrId.trim().toLocaleLowerCase();
    const items = this.deps.db.listStock();
    const item =
      items.find((i) => i.id === nameOrId) ?? items.find((i) => i.name.toLocaleLowerCase() === key);
    if (!item)
      throw new RequestError(
        `No stock item called "${nameOrId}". Items: ${items.map((i) => i.name).join(", ") || "none"}.`,
      );
    if (item.quantity + delta < 0) throw new RequestError(`Only ${item.quantity} ${item.name} left.`);
    const next: StockItem = {
      ...item,
      quantity: item.quantity + delta,
      // The latest changes are kept in the notes, within their length.
      ...(note
        ? {
            notes: `${item.notes}\n${this.#iso().slice(0, 10)} ${by}: ${delta > 0 ? "+" : ""}${delta} ${note}`
              .trim()
              .slice(-2_000),
          }
        : {}),
      updatedAt: this.#iso(),
    };
    this.deps.db.saveStock(checked(StockItem, next));
    this.#checkStock(next, item);
    this.deps.changed();
    return next;
  }

  /** Below its minimum: an incident for the field operations bot; back at it: resolved. */
  #checkStock(item: StockItem, before: StockItem | undefined): void {
    const title = `Stock low: ${item.name}`;
    const open = this.deps.field.openIncidents().find((i) => i.rule === STOCK_RULE && i.title === title);
    const low = item.quantity < item.minimum;
    if (low && !open) {
      const { incident } = this.deps.field.open({
        title,
        severity: item.quantity === 0 ? "critical" : "warning",
        rule: STOCK_RULE,
        evidence: `${item.quantity} left (minimum ${item.minimum})${item.location ? ` at ${item.location}` : ""}${before && before.quantity >= before.minimum ? `; was ${before.quantity}` : ""}.`,
        by: BY_SERVICE,
      });
      const botId = this.#bot();
      if (botId) this.deps.field.update(incident.id, { botId, by: BY_SERVICE });
    } else if (!low && open)
      this.deps.field.update(open.id, {
        status: "resolved",
        note: `Restocked: ${item.quantity} (minimum ${item.minimum}).`,
        by: BY_SERVICE,
      });
  }

  /** What the field tools get for work orders, notices and stock, acting as `by`. */
  tools(by: string) {
    const users = () => this.deps.users();
    const sites = () => this.deps.db.listSites();
    const findSite = (name?: string) => {
      if (!name) return undefined;
      const site = sites().find(
        (s) => s.id === name || s.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
      );
      if (!site) throw new RequestError(`No site called "${name}".`);
      return site.id;
    };
    const findBox = (name?: string) => {
      if (!name) return undefined;
      const device = this.deps.devices
        .list()
        .find(
          (d) =>
            d.id === name ||
            [d.label, ...d.aliases].some((n) => n.toLocaleLowerCase() === name.toLocaleLowerCase()),
        );
      if (!device) throw new RequestError(`No box called "${name}".`);
      return device.id;
    };
    const findUser = (name?: string) => {
      if (!name) return undefined;
      const user = users().find(
        (u) => u.id === name || u.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
      );
      if (!user)
        throw new RequestError(
          `No team member called "${name}". Team: ${users()
            .map((u) => u.name)
            .join(", ")}.`,
        );
      return user.id;
    };
    return {
      workOrders: () => this.view().workOrders,
      technicians: () => users().map((u) => ({ id: u.id, name: u.name })),
      saveWorkOrder: (fields: {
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
      }) => {
        const existing = fields.id ? this.deps.db.getWorkOrder(fields.id) : undefined;
        if (fields.id && !existing) throw new RequestError(`No work order ${fields.id}.`);
        const siteId = findSite(fields.site) ?? existing?.siteId;
        const deviceId = findBox(fields.box) ?? existing?.deviceId;
        const technicianId = findUser(fields.technician) ?? existing?.technicianId;
        const incidentId = fields.incident ?? existing?.incidentId;
        const visitAt = fields.visitAt ?? existing?.visitAt;
        const id = this.saveOrder(
          {
            ...(existing ? { id: existing.id } : {}),
            kind: fields.kind ?? existing?.kind ?? "visit",
            title: (fields.title ?? existing?.title ?? "").trim() || "Visit",
            symptom: fields.symptom ?? existing?.symptom ?? "",
            steps: fields.steps ?? existing?.steps ?? "",
            parts: fields.parts ?? existing?.parts ?? [],
            ...(siteId ? { siteId } : {}),
            ...(deviceId ? { deviceId } : {}),
            ...(technicianId ? { technicianId } : {}),
            ...(incidentId ? { incidentId } : {}),
            ...(visitAt ? { visitAt: new Date(visitAt).toISOString() } : {}),
          },
          by,
        );
        return this.deps.db.getWorkOrder(id);
      },
      notices: () => this.view().notices,
      draftNotice: (fields: {
        site?: string;
        incident?: string;
        channel: NoticeChannel;
        to: string;
        subject?: string;
        body: string;
      }) => {
        const siteId = findSite(fields.site);
        return this.draftNotice(
          {
            channel: fields.channel,
            to: fields.to,
            body: fields.body,
            ...(fields.subject ? { subject: fields.subject } : {}),
            ...(siteId ? { siteId } : {}),
            ...(fields.incident ? { incidentId: fields.incident } : {}),
          },
          by,
        );
      },
      stock: () => this.deps.db.listStock(),
      adjustStock: (name: string, delta: number, note?: string) => this.adjust(name, delta, by, note),
    };
  }
}

export type { Incident };
