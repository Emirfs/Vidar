import { z } from "zod";

/**
 * Requests that change state carry an `id`; the service answers each with exactly one `ack`
 * carrying the same id, so a button can show progress and the error in place.
 */
export const request = <Type extends string, Shape extends z.ZodRawShape>(type: Type, shape: Shape) =>
  z.object({ type: z.literal(type), id: z.string(), ...shape });
