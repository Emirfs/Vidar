/**
 * Field operations (ADR 0022, phase 6): the human side of the field. Work orders send a technician to a site
 * with everything they need. Customer notices are drafts a bot writes and the owner approves, then sends
 * from their own WhatsApp or e-mail. Stock is the spare boxes and parts, with a minimum each.
 */
import { z } from "zod";

/** visit: go and fix something · install: put a new box in. */
export const WorkOrderKind = z.enum(["visit", "install"]);
export type WorkOrderKind = z.infer<typeof WorkOrderKind>;

/** open: written · scheduled: a visit is planned · done: the technician reported back · cancelled. */
export const WorkOrderStatus = z.enum(["open", "scheduled", "done", "cancelled"]);
export type WorkOrderStatus = z.infer<typeof WorkOrderStatus>;

export const WorkOrder = z.object({
  id: z.string(),
  kind: WorkOrderKind,
  title: z.string().trim().min(1).max(200),
  siteId: z.string().optional(),
  deviceId: z.string().optional(),
  incidentId: z.string().optional(),
  /** The team member who goes; their inbox gets it. */
  technicianId: z.string().optional(),
  status: WorkOrderStatus,
  /** What is wrong, as seen from afar. */
  symptom: z.string().max(4_000),
  /** What to do on site, step by step (Markdown). */
  steps: z.string().max(8_000),
  /** Parts to take (stock item names). */
  parts: z.array(z.string()).max(20),
  /** When the visit is planned. */
  visitAt: z.iso.datetime().optional(),
  /** What the technician found and did. */
  result: z.string().max(8_000).optional(),
  /** The board card that carries it. */
  taskId: z.string().optional(),
  by: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type WorkOrder = z.infer<typeof WorkOrder>;

export const WorkOrderDraft = WorkOrder.pick({
  kind: true,
  title: true,
  siteId: true,
  deviceId: true,
  incidentId: true,
  technicianId: true,
  symptom: true,
  steps: true,
  parts: true,
  visitAt: true,
}).extend({ id: z.string().optional() });
export type WorkOrderDraft = z.infer<typeof WorkOrderDraft>;

export const NoticeChannel = z.enum(["whatsapp", "email"]);
export type NoticeChannel = z.infer<typeof NoticeChannel>;

/**
 * draft: written by a bot, waiting for the owner · approved: the owner agreed and sends it from their own
 * WhatsApp or e-mail · sent: the owner says it went · rejected.
 */
export const NoticeStatus = z.enum(["draft", "approved", "sent", "rejected"]);
export type NoticeStatus = z.infer<typeof NoticeStatus>;

/** A message to a customer. Bots only draft; nothing reaches a customer without the owner. */
export const CustomerNotice = z.object({
  id: z.string(),
  siteId: z.string().optional(),
  incidentId: z.string().optional(),
  channel: NoticeChannel,
  /** A phone number (WhatsApp) or an e-mail address, from the site's contact. */
  to: z.string().trim().min(3).max(200),
  subject: z.string().max(200).optional(),
  body: z.string().trim().min(1).max(4_000),
  status: NoticeStatus,
  by: z.string(),
  createdAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().optional(),
  /** Why it was rejected, or what the owner changed. */
  note: z.string().max(1_000).optional(),
});
export type CustomerNotice = z.infer<typeof CustomerNotice>;

/** box: a spare field box · part: anything else (a sensor, a cable, a power supply). */
export const StockKind = z.enum(["box", "part"]);

export const StockItem = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(120),
  kind: StockKind,
  quantity: z.number().int().min(0),
  /** Below this the field operations bot is told. */
  minimum: z.number().int().min(0),
  location: z.string().max(200),
  notes: z.string().max(2_000),
  updatedAt: z.iso.datetime(),
});
export type StockItem = z.infer<typeof StockItem>;

export const StockDraft = StockItem.omit({ id: true, updatedAt: true }).extend({ id: z.string().optional() });
export type StockDraft = z.infer<typeof StockDraft>;

export const FieldOpsView = z.object({
  /** Open and scheduled ones, and those finished in the last 7 days; newest first. */
  workOrders: z.array(WorkOrder),
  /** Drafts and approved ones, and those decided in the last 7 days; newest first. */
  notices: z.array(CustomerNotice),
  stock: z.array(StockItem),
});
export type FieldOpsView = z.infer<typeof FieldOpsView>;
