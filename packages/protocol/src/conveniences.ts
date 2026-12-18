/**
 * F9's small workspace features: quick actions, layout templates and snapshots, the status bar widget, and
 * helper agents as the conversation list shows them.
 */
import { z } from "zod";
import { Layout } from "./layout.ts";
import { request } from "./request.ts";

/** A saved prompt. `shared` ones are offered to everyone on the team; the others only to their owner. */
export const QuickAction = z.object({
  id: z.string(),
  title: z.string().min(1).max(80),
  text: z.string().min(1).max(8000),
  shared: z.boolean(),
  ownerUserId: z.string(),
});
export type QuickAction = z.infer<typeof QuickAction>;

/** Adds a quick action, or replaces the caller's own one with `quickActionId`; the ack carries its id. */
export const QuickActionSave = request("quick_action_save", {
  quickActionId: z.string().optional(),
  title: QuickAction.shape.title,
  text: QuickAction.shape.text,
  shared: z.boolean(),
});
/** Only its owner removes a quick action. */
export const QuickActionDelete = request("quick_action_delete", { quickActionId: z.string() });

/** A named layout the user saved; `tabs` lets the list show its size without sending the layout. */
export const LayoutTemplateView = z.object({
  id: z.string(),
  name: z.string().min(1).max(80),
  savedAt: z.iso.datetime(),
  tabs: z.number().int().nonnegative(),
});
export type LayoutTemplateView = z.infer<typeof LayoutTemplateView>;

/** The service keeps the user's last layouts so a broken or lost one can be put back. */
export const LayoutSnapshotView = z.object({
  id: z.string(),
  at: z.iso.datetime(),
  tabs: z.number().int().nonnegative(),
});
export type LayoutSnapshotView = z.infer<typeof LayoutSnapshotView>;

/** Saves the caller's current layout under `name`, or `layout` (an imported file) when given. */
export const LayoutTemplateSave = request("layout_template_save", {
  name: LayoutTemplateView.shape.name,
  layout: Layout.optional(),
});
/** Makes the template the caller's layout; the replaced layout becomes a snapshot. */
export const LayoutTemplateApply = request("layout_template_apply", { templateId: z.string() });
export const LayoutTemplateDelete = request("layout_template_delete", { templateId: z.string() });
/** Answered with `layout_template` to this client only: the template's layout, for exporting it as a file. */
export const LayoutTemplateExport = request("layout_template_export", { templateId: z.string() });
export const LayoutSnapshotRestore = request("layout_snapshot_restore", { snapshotId: z.string() });

export const LayoutTemplateMessage = z.object({
  type: z.literal("layout_template"),
  name: z.string(),
  layout: Layout,
});

/** A command the owner chose whose output the status bar shows, run by the service every interval. */
export const StatusWidgetView = z.object({
  command: z.string().max(500),
  intervalSeconds: z.number().int().min(5).max(3600),
  /** First line of the last output, trimmed; absent before the first run. */
  text: z.string().optional(),
  /** Why the last run failed (exit code, timeout); `text` keeps the last good output. */
  error: z.string().optional(),
  at: z.iso.datetime().optional(),
});
export type StatusWidgetView = z.infer<typeof StatusWidgetView>;

/** An empty `command` turns the widget off. Owner only, from the computer's own app only. */
export const StatusWidgetSet = request("status_widget_set", {
  command: StatusWidgetView.shape.command,
  intervalSeconds: StatusWidgetView.shape.intervalSeconds,
});

/**
 * Plan reminders: Vidar's agent may not end a turn with open plan steps
 * without being reminded, at most `max` times per message (a bot at most once); with `firstPlan` the first
 * message of a conversation starts with a plan covering the whole request.
 */
export const PlanRemindersView = z.object({
  enabled: z.boolean(),
  max: z.number().int().min(1).max(5),
  firstPlan: z.boolean(),
});
export type PlanRemindersView = z.infer<typeof PlanRemindersView>;

/** Owner only. Applies from the next turn of every conversation of Vidar's agent. */
export const PlanRemindersSet = request("plan_reminders_set", PlanRemindersView.shape);

/**
 * Gates (ADR 0041): checks Vidar's agent has to pass. `checks`: every plan step says how it will be checked;
 * `readFirst`: a file change waits for a read near it; `proof`: done needs proof, and a picture at the width
 * for desktop and phone steps; `review`: a model compares the plan with the owner's messages before a turn
 * ends. All on until the owner turns one off; an agent cannot loosen them.
 */
export const GatesView = z.object({
  checks: z.boolean(),
  readFirst: z.boolean(),
  proof: z.boolean(),
  review: z.boolean(),
});
export type GatesView = z.infer<typeof GatesView>;

/** Owner only. Applies at once to every conversation of Vidar's agent. */
export const GatesSet = request("gates_set", GatesView.shape);

/** At most this many command rules (provisional: no owner has written rules yet to measure against). */
export const COMMAND_RULES_MAX = 200;

/**
 * One of the owner's command rules (protocol 120): a shell command of Vidar's agent that matches `pattern`
 * (words, `*` for any text, without case) is allowed unasked, asked about, or denied in every approval
 * mode. `folder`: only for commands run in that folder or below it; everywhere when absent.
 */
export const CommandRule = z.object({
  pattern: z.string().trim().min(1).max(200),
  effect: z.enum(["allow", "ask", "deny"]),
  folder: z.string().min(1).max(1_000).optional(),
});
export type CommandRule = z.infer<typeof CommandRule>;

/** Owner only. Replaces the whole list; applies from the next shell call of every conversation. */
export const CommandRulesSet = request("command_rules_set", {
  rules: z.array(CommandRule).max(COMMAND_RULES_MAX),
});

/**
 * A helper agent (`task` tool) of a run or chat. Finished helpers stay listed for a short while so the
 * list can fade them out, then disappear.
 */
export const HelperView = z.object({
  name: z.string(),
  status: z.enum(["working", "done", "failed"]),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().optional(),
});
export type HelperView = z.infer<typeof HelperView>;
