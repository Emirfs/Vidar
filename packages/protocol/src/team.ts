/**
 * Team mode: the people who use one cockpit. The computer's owner is the user `owner`; everyone else is
 * invited with a one-time pairing code bound to a new user and a role. Devices belong to a user, and the
 * service decides every request by the role of the user behind the connection (ADR 0015).
 */
import { z } from "zod";
import { EngineId } from "./runs.ts";

/** The computer's owner: the desktop app on this computer, and every device paired before team mode. */
export const OWNER_USER_ID = "owner";

/**
 * owner: everything · member: own chats, runs and tasks, the shared board, approvals of their own runs ·
 * viewer: reads what a member may see, changes nothing.
 */
export const Role = z.enum(["owner", "member", "viewer"]);
export type Role = z.infer<typeof Role>;

/** The roles an invite can give; there is one owner. */
export const InvitedRole = z.enum(["member", "viewer"]);
export type InvitedRole = z.infer<typeof InvitedRole>;

export const UserView = z.object({
  id: z.string(),
  name: z.string(),
  role: Role,
  createdAt: z.iso.datetime(),
});
export type UserView = z.infer<typeof UserView>;

export const TeamView = z.object({
  /** Who this connection is. The computer's own app is always the owner. */
  me: z.object({ userId: z.string(), name: z.string(), role: Role }),
  /** Everyone, owner first; names and roles only (devices are in `remote.devices`). */
  users: z.array(UserView),
  /** Invalidation for this viewer only. Posts themselves never enter broadcast state. */
  roomRevision: z.number().int().nonnegative().optional(),
  /** Bumped whenever the team memory pool changes; clients ask again with `pool_list`. Carries no content. */
  poolRevision: z.number().int().nonnegative().optional(),
  /**
   * Engines members may use with this computer's own logins (Claude Code, omp). cockpit's own engine is
   * shared per account instead (`AccountView.shared`).
   */
  sharedEngines: z.array(EngineId),
});
export type TeamView = z.infer<typeof TeamView>;
