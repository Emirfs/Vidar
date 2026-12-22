/**
 * Wake checks: a command the service runs itself before a bot's periodic check or a schedule's fire, so no
 * model is called only to find that nothing is new. The command prints what is new; nothing printed, or
 * output matching `quiet`, starts nothing. Anything else wakes the bot (or fires the schedule) with the
 * output in the message. A command that fails (a non-zero exit, a timeout) is never quiet.
 */
import { z } from "zod";

export const WakeCheck = z.object({
  /**
   * Runs in the shell the agent's `shell` tool uses, in the bot's folder (a schedule: its target's folder).
   * It should end within two minutes.
   */
  command: z.string().trim().min(1).max(2_000),
  /**
   * A regular expression, case ignored, tried on the trimmed output: a match means nothing is new. Empty
   * output is nothing new without it.
   */
  quiet: z.string().trim().min(1).max(200).optional(),
});
export type WakeCheck = z.infer<typeof WakeCheck>;
