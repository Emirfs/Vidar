import { z } from "zod";
export const RoomPostKind = z.enum(["message", "note", "result", "task"]);
export const RoomPost = z.object({
  seq: z.number().int().positive(),
  sender: z.string(),
  recipients: z.array(z.string()),
  kind: RoomPostKind,
  text: z.string(),
  taskId: z.string().optional(),
  at: z.iso.datetime(),
});
export type RoomPost = z.infer<typeof RoomPost>;
export const RoomPage = z.object({
  members: z.array(z.string()),
  posts: z.array(RoomPost).max(30),
  more: z.boolean(),
});
export type RoomPage = z.infer<typeof RoomPage>;
export const RoomSend = z.object({
  projectId: z.string().min(1),
  recipients: z.array(z.string().min(1)).min(1).max(8),
  kind: RoomPostKind,
  text: z.string().trim().min(1).max(4000),
  taskId: z.string().min(1).optional(),
});
export type RoomSend = z.infer<typeof RoomSend>;
