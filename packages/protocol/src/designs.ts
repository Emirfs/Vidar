/**
 * Designs (ADR 0023): 3D CAD models made in the CAD pane, which embeds SolidCraft's web editor. The service
 * keeps every design and each saved state of it (a design revision) as SolidCraft's design JSON; the pane's
 * live session loads the latest revision and saves each change back. A design is private to its owner
 * unless they share it with the team.
 */
import { z } from "zod";
import { ChatControls } from "./chats.ts";

/** SolidCraft's own limit on a design's JSON that `document.import` takes (16 MiB). */
export const DESIGN_TEXT_MAX = 16 * 1024 * 1024;
export const DESIGN_NAME_CHARS = 120;
export const DESIGN_DESCRIPTION_CHARS = 4_000;

/** `private`: the owner and their agents only; `team`: everyone on the team may open it, members may edit. */
export const DesignSharing = z.enum(["private", "team"]);
export type DesignSharing = z.infer<typeof DesignSharing>;

/** Who made a revision: a person in the pane, the agent, a file brought in, or going back to an older one. */
export const DesignSource = z.enum(["user", "agent", "import", "restore"]);
export type DesignSource = z.infer<typeof DesignSource>;

/**
 * What a design is: `cad`, a 3D part in SolidCraft's editor (ADR 0023), or `board`, a circuit board in the
 * board pane (ADR 0027), whose revisions hold a board source instead of SolidCraft's JSON.
 */
export const DesignKind = z.enum(["cad", "board"]);
export type DesignKind = z.infer<typeof DesignKind>;

/** A design in lists and in `state.designs`: everything but its JSON. */
export const DesignSummary = z.object({
  id: z.string(),
  kind: DesignKind,
  name: z.string(),
  ownerUserId: z.string(),
  ownerName: z.string(),
  sharing: DesignSharing,
  /** What the design is for, written by a person or the agent. */
  description: z.string(),
  /** The chat it belongs to: where the agent drew it, and where fix requests go. */
  chatId: z.string().optional(),
  /** The folder its files are exported to; the chat's folder when absent. */
  folder: z.string().optional(),
  /** The latest revision; 0 for a new design nothing was saved in yet. */
  revision: z.number().int().nonnegative(),
  /** Comments still open on it (phase 3), and when its comments last changed, so a pane reads them again. */
  openComments: z.number().int().nonnegative(),
  commentsAt: z.iso.datetime().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type DesignSummary = z.infer<typeof DesignSummary>;

/** A point in model space, millimetres. */
export const Point3 = z.tuple([z.number(), z.number(), z.number()]);
export type Point3 = z.infer<typeof Point3>;

/**
 * What a revision of a design measures (phase 4), from SolidCraft's `document.inspect`: kept with the
 * revision, so the design can be found and described later without opening it.
 */
export const DesignFacts = z.object({
  units: z.string().max(20).optional(),
  parameters: z
    .array(
      z.object({
        name: z.string().max(100),
        expression: z.string().max(500).optional(),
        value: z.number().optional(),
        comment: z.string().max(500).optional(),
      }),
    )
    .max(500),
  bodies: z
    .array(
      z.object({
        name: z.string().max(200),
        /** The bounding box's extent along x, y and z. */
        size: Point3.optional(),
        volumeMm3: z.number().optional(),
        areaMm2: z.number().optional(),
        massG: z.number().optional(),
        material: z.string().max(200).optional(),
      }),
    )
    .max(500),
  features: z
    .array(
      z.object({
        name: z.string().max(200),
        type: z.string().max(100),
        error: z.string().max(500).optional(),
      }),
    )
    .max(2_000),
  /** For a circuit board (ADR 0027): its parts, nets and problems. */
  board: z
    .object({
      width: z.number().optional(),
      height: z.number().optional(),
      layers: z.number().int().optional(),
      parts: z
        .array(
          z.object({
            ref: z.string().max(100),
            type: z.string().max(50),
            value: z.string().max(200).optional(),
            footprint: z.string().max(200).optional(),
            mpn: z.string().max(200).optional(),
          }),
        )
        .max(2_000),
      nets: z.array(z.object({ name: z.string().max(100), pins: z.number().int() })).max(2_000),
      errors: z.number().int().nonnegative(),
      warnings: z.number().int().nonnegative(),
    })
    .optional(),
});
export type DesignFacts = z.infer<typeof DesignFacts>;
export type BoardFacts = NonNullable<DesignFacts["board"]>;

/** One saved state of a design, without its JSON. */
export const DesignRevisionView = z.object({
  revision: z.number().int().positive(),
  source: DesignSource,
  authorUserId: z.string(),
  authorName: z.string(),
  /** What changed, in a line: "Edited by hand", the agent's step, "Back to revision 3". */
  summary: z.string(),
  at: z.iso.datetime(),
});
export type DesignRevisionView = z.infer<typeof DesignRevisionView>;

/** A design opened with `design_read`: its revisions, newest first, and the asked one's JSON. */
export const DesignDetail = DesignSummary.extend({
  revisions: z.array(DesignRevisionView),
  /** SolidCraft's design JSON of `textRevision`; absent for a design nothing was saved in yet. */
  text: z.string().optional(),
  textRevision: z.number().int().nonnegative(),
  /** What the latest revision measures, when the pane that saved it said. */
  facts: DesignFacts.optional(),
});
export type DesignDetail = z.infer<typeof DesignDetail>;

/** Where the SolidCraft web editor stands on this computer: downloaded and checked on first use. */
export const CadView = z.object({
  /** The pinned SolidCraft release. */
  version: z.string(),
  state: z.enum(["missing", "downloading", "unpacking", "ready", "failed"]),
  /** 0–1 while downloading, when the size is known. */
  progress: z.number().min(0).max(1).optional(),
  /** The download's size, to say how much will come down before it starts. */
  downloadBytes: z.number().int().positive(),
  /**
   * SolidCraft's command-line program (phase 5): exports files, brings them in, and lets the agent work on a
   * design no window holds. Downloaded the first time it is needed; `unsupported` off 64-bit Windows.
   */
  cli: z.enum(["missing", "downloading", "ready", "failed", "unsupported"]),
  error: z.string().optional(),
});
export type CadView = z.infer<typeof CadView>;

/**
 * Where a comment is pinned: the model point the user clicked (`ui.pick`), the outward normal there, and
 * the body and face (by index) it lies on, as SolidCraft's tools name them.
 */
export const DesignAnchor = z.object({
  point: Point3,
  normal: Point3.optional(),
  body: z.string().max(200).optional(),
  face: z.number().int().nonnegative().optional(),
  edge: z.number().int().nonnegative().optional(),
  /**
   * On a circuit board (ADR 0027): the view it was pinned in (`point` is then millimetres on the board, or
   * schematic units, z 0) and what it is pinned to: a part (`R1`), a pin (`U1.VIN`), a net (`GND`), a
   * trace (`T3`) or the board itself. The pin follows its target when that moves.
   */
  view: z.enum(["schematic", "pcb", "3d"]).optional(),
  target: z
    .object({
      kind: z.enum(["part", "pin", "net", "trace", "board"]),
      ref: z.string().max(200),
    })
    .optional(),
});
export type DesignAnchor = z.infer<typeof DesignAnchor>;

export const DESIGN_COMMENT_CHARS = 4_000;

export const DesignCommentReply = z.object({
  authorUserId: z.string(),
  authorName: z.string(),
  /** The agent's replies carry its owner's id; `agent` tells them apart. */
  agent: z.boolean(),
  text: z.string(),
  at: z.iso.datetime(),
});
export type DesignCommentReply = z.infer<typeof DesignCommentReply>;

/** A comment pinned to a point of a design: a thread, open until someone (or the agent) resolves it. */
export const DesignComment = z.object({
  id: z.string(),
  designId: z.string(),
  /** The revision it was written on. */
  revision: z.number().int().nonnegative(),
  anchor: DesignAnchor,
  text: z.string(),
  authorUserId: z.string(),
  authorName: z.string(),
  status: z.enum(["open", "resolved"]),
  /** What was done, written when it was resolved. */
  resolution: z.string().optional(),
  resolvedByName: z.string().optional(),
  replies: z.array(DesignCommentReply),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type DesignComment = z.infer<typeof DesignComment>;

/**
 * One call of the agent's into the CAD pane that holds a design (phase 2): a control method (`request`),
 * an engine command (`execute`), the command list, a picture of the pane (`capture`), or `save`, which
 * makes what the editor holds the design's next revision, by the agent, with `summary`.
 */
export const CadCall = z.object({
  op: z.enum(["request", "execute", "commands", "capture", "save"]),
  method: z.string().max(100).optional(),
  command: z.string().max(100).optional(),
  params: z.unknown().optional(),
  maxWidth: z.number().int().min(200).max(2000).optional(),
  summary: z.string().max(500).optional(),
});
export type CadCall = z.infer<typeof CadCall>;

/** Sent only to the window whose CAD pane holds `designId`; answered with `cad_result`. */
export const CadCallMessage = z.object({
  type: z.literal("cad_call"),
  callId: z.string(),
  designId: z.string(),
  call: CadCall,
});
export type CadCallMessage = z.infer<typeof CadCallMessage>;

const designId = z.string().min(1);
const name = z.string().trim().min(1).max(DESIGN_NAME_CHARS);

/** The fields of each design request (the `type` and `id` are added in `index.ts`). */
export const DESIGN_REQUESTS = {
  /** A new, empty design (a CAD part unless `kind` says board); `createdId` is its id. */
  design_create: {
    name,
    kind: DesignKind.optional(),
    chatId: z.string().optional(),
    folder: z.string().optional(),
  },
  /** A design with its revisions and the JSON of `revision` (the latest when absent). */
  design_read: { designId, revision: z.number().int().positive().optional() },
  /**
   * Saves the pane's design as the next revision. `baseRevision` is the one the pane loaded or last saved;
   * when the design moved on since, nothing is written and the ack carries `designConflict` and the newer
   * design. The same JSON as the latest revision writes nothing.
   */
  design_save: {
    designId,
    baseRevision: z.number().int().nonnegative(),
    text: z.string().min(2).max(DESIGN_TEXT_MAX),
    source: z.enum(["user", "agent"]),
    summary: z.string().trim().max(500).optional(),
    /** What the saved state measures, so the design can be found by it later. */
    facts: DesignFacts.optional(),
  },
  /** Renames, describes or shares a design; sharing and the folder are its owner's to change. */
  design_set: {
    designId,
    name: name.optional(),
    description: z.string().max(DESIGN_DESCRIPTION_CHARS).optional(),
    sharing: DesignSharing.optional(),
  },
  /** Deletes a design and every revision of it, for good. Its owner's (or the computer owner's). */
  design_delete: { designId },
  /** Makes an older revision's JSON the newest revision. */
  design_restore: { designId, revision: z.number().int().positive() },
  /**
   * Writes a design's latest revision as a file on the service's computer (phase 5): `createdId` is its
   * path. In `folder`, else `Designs` in the home folder. The computer owner's.
   */
  design_export: {
    designId,
    format: z.enum(["step", "iges", "stl", "3mf", "obj", "glb", "json"]),
    folder: z.string().min(1).max(1_000).optional(),
  },
  /** Brings a file on the service's computer in as a new design: STEP, IGES, STL, KiCad, SolidCraft. */
  design_import: { path: z.string().min(1).max(1_000), name: name.optional() },
  /** Starts downloading the SolidCraft editor if it is not here yet; `state.cad` follows it. */
  cad_prepare: {},
  /** This window's CAD pane holds `designId` and takes the agent's calls for it (the latest pane wins). */
  cad_attach: { designId },
  cad_detach: { designId },
  /** The comments of a design, oldest first (`designComments` in the ack). */
  design_comments_list: { designId },
  /** Pins a comment to a point of the design; `createdId` is its id. */
  design_comment_add: {
    designId,
    anchor: DesignAnchor,
    text: z.string().trim().min(1).max(DESIGN_COMMENT_CHARS),
  },
  design_comment_reply: {
    commentId: z.string().min(1),
    text: z.string().trim().min(1).max(DESIGN_COMMENT_CHARS),
  },
  /** Resolves a comment (with what was done) or opens it again. */
  design_comment_resolve: {
    commentId: z.string().min(1),
    resolved: z.boolean(),
    note: z.string().trim().max(DESIGN_COMMENT_CHARS).optional(),
  },
  /** Deletes a comment: its author's, or the design owner's. */
  design_comment_delete: { commentId: z.string().min(1) },
  /**
   * Asks the agent to fix comments (all open ones when `commentIds` is absent): a message to the design's
   * chat, or to a new chat bound to it made with `model`. `createdId` is the chat's id.
   */
  design_fix: {
    designId,
    commentIds: z.array(z.string().min(1)).max(100).optional(),
    model: z.string().optional(),
    controls: ChatControls.optional(),
  },
  /** The answer to a `cad_call`. */
  cad_result: {
    callId: z.string().min(1),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z.string().max(10_000).optional(),
  },
} as const;

const point3 = (value: unknown): Point3 | undefined =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every((n) => typeof n === "number" && Number.isFinite(n))
    ? [value[0], value[1], value[2]]
    : undefined;
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const str = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value !== "" ? value.slice(0, max) : undefined;
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    : [];
const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * What a design measures (phase 4), from SolidCraft's `document.inspect {measure: true, timeline: "summary"}`:
 * its parameters, each body's size, volume, area and mass, and the features of its timeline.
 */
export function designFacts(inspect: unknown): DesignFacts {
  const doc = (typeof inspect === "object" && inspect !== null ? inspect : {}) as Record<string, unknown>;
  const units = str(doc.units, 20);
  return {
    ...(units ? { units } : {}),
    parameters: list(doc.params)
      .slice(0, 500)
      .flatMap((p) => {
        const name = str(p.name, 100);
        if (!name) return [];
        const expression = str(p.expression, 500);
        const value = num(p.value);
        const comment = str(p.comment, 500);
        return [
          {
            name,
            ...(expression ? { expression } : {}),
            ...(value !== undefined ? { value: round(value) } : {}),
            ...(comment ? { comment } : {}),
          },
        ];
      }),
    bodies: list(doc.bodies)
      .slice(0, 500)
      .flatMap((b) => {
        const name = str(b.name, 200);
        if (!name) return [];
        const bbox = (typeof b.bbox === "object" && b.bbox !== null ? b.bbox : {}) as Record<string, unknown>;
        const min = point3(bbox.min);
        const max = point3(bbox.max);
        const volume = num(b.volume_mm3);
        const area = num(b.area_mm2);
        const mass = num(b.mass_g) ?? num(b.mass_grams);
        const material =
          str(b.material, 200) ?? str((b.material as { name?: unknown } | undefined)?.name, 200);
        return [
          {
            name,
            ...(min && max
              ? { size: [0, 1, 2].map((i) => round((max[i] ?? 0) - (min[i] ?? 0))) as Point3 }
              : {}),
            ...(volume !== undefined ? { volumeMm3: round(volume) } : {}),
            ...(area !== undefined ? { areaMm2: round(area) } : {}),
            ...(mass !== undefined ? { massG: round(mass) } : {}),
            ...(material ? { material } : {}),
          },
        ];
      }),
    features: list(doc.timeline)
      .slice(0, 2_000)
      .flatMap((f) => {
        const name = str(f.name, 200);
        if (!name) return [];
        const error = str(f.error, 500);
        return [{ name, type: str(f.type, 100) ?? "Feature", ...(error ? { error } : {}) }];
      }),
  };
}
