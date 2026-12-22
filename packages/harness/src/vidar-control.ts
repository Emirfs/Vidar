/**
 * Vidar itself as tools (ADR 0031): a conversation's agent reads the app's state and sends the requests the
 * app's windows send, in the name of the conversation's owner and within that person's rights. So the user
 * can ask any of their agents to do what they would do in the app: start Vidar's agent in a folder, set a
 * schedule, move a task, read another chat, look at today's spend, change a setting.
 *
 * The service decides what each request type is (`VidarControl.kindOf`): a read runs unasked; a change waits
 * for approval as the approval mode says; a deletion or a message to other people waits in every mode; and
 * secrets, sign-ins, pairing, team membership, remote access and what needs a window are never sent.
 */
import type { ApprovalMode } from "@vidar/protocol";
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalString, stringArg } from "./tools.ts";

/** How a request type may be sent by an agent. */
export type ControlKind = "read" | "change" | "ask" | "never";

export interface VidarControl {
  /** The parts of the app's state an agent may read, each with how many items it holds now. */
  sections(): { name: string; size: string }[];
  /** One part of the state; throws a message for the model for an unknown or hidden part. */
  read(section: string): unknown;
  /** Without a type: every request type an agent may send, grouped. With one: its fields as JSON Schema. */
  catalog(type?: string): string;
  /** What `request` is, with the reason when it is never sent. */
  kindOf(request: Record<string, unknown>): { kind: ControlKind; reason?: string };
  /** Checks the request against the protocol; a message for the model when it does not fit. */
  check(request: Record<string, unknown>): string | undefined;
  /**
   * Sends it as the owner; resolves with what the service answered, as text for the model. `approvals`: the
   * approval mode of the turn that sends it, which a conversation the request starts works in.
   */
  send(
    request: Record<string, unknown>,
    signal: AbortSignal,
    approvals: ApprovalMode | undefined,
  ): Promise<string>;
}

/** Longest answer handed to the model at once; `offset` pages through the rest of a state section. */
const MAX_OUTPUT = 16_000;

function page(text: string, offset: number): string {
  if (text.length <= MAX_OUTPUT && offset === 0) return text;
  const slice = text.slice(offset, offset + MAX_OUTPUT);
  const end = offset + slice.length;
  return end < text.length
    ? `${slice}\n… [${text.length - end} more characters; read again with offset ${end}]`
    : slice;
}

export const VIDAR_RULES: readonly string[] = [
  "The vidar_* tools are the Vidar app itself, in the user's name: vidar_read shows its state (chats, runs, tasks, schedules, inbox, spend, accounts, memory, designs…), vidar_catalog lists what you can ask the app to do and each request's fields, vidar_do sends one request exactly as a window would.",
  'When the user wants work done in a folder on this computer (code, files, a build), start Vidar\'s agent there with vidar_do {"type":"run_start","engine":"vidar","cwd":…,"prompt":…} and a prompt that carries everything it needs from this conversation; ask for the folder if it is not clear. Then say that it runs and where to find it.',
  "Reads run unasked; changes wait for the user's approval as their approval mode says; deletions and messages to other people always ask. A run or chat you start works in this turn's approval mode unless its controls name another. Secrets, sign-ins, pairing devices or phones, team membership and remote access are never done through these tools: tell the user where in the app to do it.",
];

export function vidarControlTools(control: VidarControl): HarnessTool[] {
  const catalog: HarnessTool = {
    definition: {
      name: "vidar_catalog",
      description:
        "List the requests you can send to the Vidar app with vidar_do, grouped by area; with a type, that request's fields as JSON Schema.",
      parameters: {
        type: "object",
        properties: {
          type: { type: "string", description: 'A request type, e.g. "schedule_set", for its fields.' },
        },
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const type = optionalString(args, "type");
      const text = control.catalog(type);
      return {
        summary: type ? `Vidar request ${type}` : "Vidar requests",
        run: async () => ({ ok: true, output: text }),
      };
    },
  };

  const read: HarnessTool = {
    definition: {
      name: "vidar_read",
      description:
        "Read part of the Vidar app's state as JSON, as the user's windows see it. Without a section: the sections and their sizes.",
      parameters: {
        type: "object",
        properties: {
          section: { type: "string", description: 'e.g. "chats", "runs", "tasks", "schedules", "inbox".' },
          offset: { type: "integer", description: "Where to go on in a long section (characters)." },
        },
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const section = optionalString(args, "section");
      const offset = typeof args.offset === "number" && args.offset > 0 ? Math.floor(args.offset) : 0;
      if (section === undefined) {
        const list = control
          .sections()
          .map((s) => `${s.name} (${s.size})`)
          .join(", ");
        return { summary: "Vidar state", run: async () => ({ ok: true, output: `Sections: ${list}` }) };
      }
      const value = control.read(section);
      return {
        summary: `Read Vidar's ${section}`,
        run: async () => ({ ok: true, output: page(JSON.stringify(value, null, 1), offset) }),
      };
    },
  };

  const act: HarnessTool = {
    definition: {
      name: "vidar_do",
      description:
        "Send one request to the Vidar app in the user's name, exactly as a window would (see vidar_catalog for the types and their fields; leave out id). Answers with what the app answered.",
      parameters: {
        type: "object",
        properties: {
          request: {
            type: "object",
            description: 'The request: {"type": …, …its fields}.',
            additionalProperties: true,
          },
        },
        required: ["request"],
        additionalProperties: false,
      },
    },
    tier: "exec",
    async prepare(args, { signal, approvals }) {
      const raw = args.request;
      if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        throw new ToolError("request must be an object with a type.");
      const request = raw as Record<string, unknown>;
      const type = stringArg(request, "type");
      const { kind, reason } = control.kindOf(request);
      if (kind === "never") throw new ToolError(reason ?? `${type} is not sent by an agent.`);
      const problem = control.check(request);
      if (problem) throw new ToolError(problem);
      const { type: _, id: __, ...fields } = request;
      const detail = JSON.stringify(fields);
      return {
        summary: `Vidar: ${type}${detail === "{}" ? "" : ` ${detail.slice(0, 240)}`}`,
        tier: kind === "read" ? "read" : "exec",
        ...(kind === "ask" ? { alwaysAsk: true } : {}),
        run: async () => {
          try {
            return { ok: true, output: page(await control.send(request, signal, approvals), 0) };
          } catch (error) {
            throw new ToolError(error instanceof Error ? error.message : String(error));
          }
        },
      };
    },
  };

  return [catalog, read, act];
}
