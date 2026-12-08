/**
 * The tester bot's tools (ADR 0042): `tester_env` runs its test Vidar and gives the look-only address of
 * the real one; `finding` files what is wrong, with pictures it takes itself at each width, lists findings
 * and verifies fixes. The service keeps the findings and their cards; the tool only reads and sends.
 */
import type { FindingKind, FindingState, UiCall } from "@vidar/protocol";
import { ToolError } from "./paths.ts";
import type { HarnessTool, ToolOutcome } from "./tools.ts";
import type { UiAccess } from "./ui.ts";

/** One picture of the page at one width, as the preview took it. */
export interface FindingPictureData {
  width: number;
  mimeType: string;
  /** Base64. */
  data: string;
}

export interface FindingInput {
  title: string;
  what: string;
  expected: string;
  kind: FindingKind;
  place: "test" | "real";
  page: string;
  widths: number[];
  journey?: string;
  selector?: string;
}

export type TesterEnvOp = "status" | "start" | "stop" | "reset" | "update" | "look";

/** What the service gives the tester's tools; every answer is text for the model. */
export interface TesterAccess {
  env(op: TesterEnvOp): Promise<string>;
  file(input: FindingInput, pictures: FindingPictureData[]): Promise<string>;
  list(state?: FindingState): Promise<string>;
  verify(id: string, fixed: boolean, note: string, pictures: FindingPictureData[]): Promise<string>;
}

export const TESTER_RULES = [
  "- tester_env runs your test Vidar (start, stop, reset to sample data, update to the newest main) and gives the look-only address of the owner's real Vidar (look). Open either address with ui_open.",
  "- finding file takes the pictures itself at the widths you give, of the page as the preview shows it now: bring the page to the problem first. One finding per problem; filing the same one again only counts it.",
  "- finding verify plays nothing for you: play the journey (ui_flows run), look, then verify with what you saw and the widths to picture.",
];

const DEFAULT_WIDTHS = [1280, 375];
const KINDS: readonly FindingKind[] = ["layout", "error", "text", "speed", "flow", "other"];
const STATES: readonly FindingState[] = ["open", "approved", "fixing", "fixed", "verified", "rejected"];

const text = (args: Record<string, unknown>, key: string, max: number): string => {
  const value = typeof args[key] === "string" ? (args[key] as string).trim() : "";
  if (!value) throw new ToolError(`Give ${key}.`);
  return value.slice(0, max);
};

const widthsOf = (args: Record<string, unknown>): number[] => {
  const given = Array.isArray(args.widths)
    ? args.widths.filter((w): w is number => typeof w === "number" && Number.isFinite(w))
    : [];
  const widths = given.length > 0 ? given : DEFAULT_WIDTHS;
  return [...new Set(widths.map((w) => Math.min(Math.max(Math.trunc(w), 240), 2560)))].slice(0, 4);
};

/** Pictures of the page in the preview at each width; the width goes back afterwards, even after a failure. */
export async function pictureWidths(
  ui: UiAccess | undefined,
  widths: readonly number[],
  signal?: AbortSignal,
): Promise<FindingPictureData[]> {
  if (!ui) throw new ToolError("No preview is open: open the page with ui_open first.");
  const pictures: FindingPictureData[] = [];
  const call = (step: UiCall) => ui.call(step, signal);
  try {
    for (const width of widths) {
      await call({ op: "viewport", width, label: `${width} px` });
      const shot = (await call({ op: "screenshot", maxWidth: Math.min(width, 900) })) as { image?: unknown };
      const image =
        typeof shot?.image === "string" ? /^data:(image\/[a-z]+);base64,(.+)$/.exec(shot.image) : null;
      if (image?.[1] && image[2]) pictures.push({ width, mimeType: image[1], data: image[2] });
    }
  } finally {
    await call({ op: "viewport" }).catch(() => undefined);
  }
  if (pictures.length === 0) throw new ToolError("No picture came back from the preview.");
  return pictures;
}

export function testerTools(access: TesterAccess, ui: UiAccess | undefined): HarnessTool[] {
  const envTool: HarnessTool = {
    definition: {
      name: "tester_env",
      description:
        "Your test Vidar: status, start, stop, reset (fresh sample data), update (move it to the newest main and say which files changed); look gives the look-only address of the owner's real Vidar.",
      parameters: {
        type: "object",
        properties: { op: { type: "string", enum: ["status", "start", "stop", "reset", "update", "look"] } },
        required: ["op"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const op = args.op as TesterEnvOp;
      return {
        summary: `Test Vidar: ${op}`,
        // Starting and stopping run programs on this computer.
        tier: op === "status" || op === "look" ? "read" : "exec",
        async run(): Promise<ToolOutcome> {
          return { ok: true, output: await access.env(op) };
        },
      };
    },
  };

  const findingTool: HarnessTool = {
    definition: {
      name: "finding",
      description:
        "Findings about Vidar's interface. file: a problem the page shows now (pictured at widths); list: findings, by state; verify: whether a fixed finding is fixed, after you played its journey.",
      parameters: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["file", "list", "verify"] },
          title: {
            type: "string",
            description: "file: the problem in a few words, in the owner's language.",
          },
          what: { type: "string", description: "file: what is wrong, as you saw it." },
          expected: { type: "string", description: "file: what the owner would expect instead (soul.md)." },
          kind: { type: "string", enum: [...KINDS] },
          place: {
            type: "string",
            enum: ["test", "real"],
            description: "file: the test Vidar or the real one.",
          },
          page: { type: "string", description: "file: the page's address." },
          widths: {
            type: "array",
            items: { type: "integer", minimum: 240, maximum: 2560 },
            maxItems: 4,
            description: "file, verify: widths to picture; 1280 and 375 by default.",
          },
          journey: { type: "string", description: "file: the recorded flow that reaches it, by name." },
          selector: { type: "string", description: "file: the element it is about, when one is." },
          state: { type: "string", enum: [...STATES], description: "list: only findings in this state." },
          id: { type: "string", description: "verify: the finding." },
          fixed: { type: "boolean", description: "verify: whether it is fixed." },
          note: { type: "string", description: "verify: what you saw." },
        },
        required: ["op"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args, context) {
      const op = args.op;
      if (op === "list") {
        const state = typeof args.state === "string" ? (args.state as FindingState) : undefined;
        return {
          summary: `Findings${state ? ` (${state})` : ""}`,
          async run(): Promise<ToolOutcome> {
            return { ok: true, output: await access.list(state) };
          },
        };
      }
      const widths = widthsOf(args);
      if (op === "verify") {
        const id = text(args, "id", 100);
        if (typeof args.fixed !== "boolean") throw new ToolError("Give fixed: true or false.");
        const fixed = args.fixed;
        const note = text(args, "note", 2_000);
        return {
          summary: `Verify finding ${id}: ${fixed ? "fixed" : "not fixed"}`,
          tier: "write",
          async run(): Promise<ToolOutcome> {
            const pictures = await pictureWidths(ui, widths, context.signal);
            return { ok: true, output: await access.verify(id, fixed, note, pictures) };
          },
        };
      }
      if (op !== "file") throw new ToolError("op is file, list or verify.");
      const kind =
        typeof args.kind === "string" && KINDS.includes(args.kind as FindingKind)
          ? (args.kind as FindingKind)
          : "other";
      const input: FindingInput = {
        title: text(args, "title", 200),
        what: text(args, "what", 2_000),
        expected: text(args, "expected", 2_000),
        kind,
        place: args.place === "real" ? "real" : "test",
        page: text(args, "page", 1_000),
        widths,
        ...(typeof args.journey === "string" && args.journey.trim() ? { journey: args.journey.trim() } : {}),
        ...(typeof args.selector === "string" && args.selector.trim()
          ? { selector: args.selector.trim() }
          : {}),
      };
      return {
        summary: `File a finding: ${input.title}`,
        tier: "write",
        async run(): Promise<ToolOutcome> {
          const pictures = await pictureWidths(ui, widths, context.signal);
          return { ok: true, output: await access.file(input, pictures) };
        },
      };
    },
  };

  return [envTool, findingTool];
}
