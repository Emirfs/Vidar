/**
 * Consultations: an agent asks the agent of another joined computer one bounded question about one of that
 * computer's folders. The service carries the question (packages/protocol `ConsultAsk`); here are the tools
 * the asking agent gets. `consultation.ts` runs the read-only session that answers on the other side.
 *
 * Only the question crosses, never the asking conversation, and the user approves every question as it
 * will be sent. The answering session has read/search tools only and no consult tools, so a consultation
 * never starts another one (no cycles, no fan-out).
 */
import { CONSULT_ANSWER_CHARS, CONSULT_QUESTION_CHARS, type MachineFolder } from "@cockpit/protocol";
import { ToolError } from "./paths.ts";
import { type HarnessTool, stringArg } from "./tools.ts";

/** The read-only tools an answering session gets: no shell, no web, no edits, no helpers, no consult. */
export const CONSULT_TOOLS: readonly string[] = ["read", "glob", "grep", "ast_grep"];
/** Model calls an answering session may make before it must answer. */
export const CONSULT_CALLS = 12;

/** Another computer as the asking agent sees it. */
export interface PeerListing {
  id: string;
  name: string;
  online: boolean;
  /** Folders it lets this computer consult. */
  folders: readonly MachineFolder[];
}

/** What the service offers a session: the computers it may consult and a way to ask one. */
export interface PeerAccess {
  list(): PeerListing[];
  /** Resolves with the answer; rejects with a message for the model (offline, refused, deadline). */
  ask(peerId: string, folder: string, question: string, signal: AbortSignal): Promise<string>;
}

function resolvePeer(access: PeerAccess, asked: string): PeerListing {
  const peers = access.list();
  const key = asked.trim().toLowerCase();
  const peer = peers.find((p) => p.id === asked || p.name.toLowerCase() === key);
  if (!peer)
    throw new ToolError(
      peers.length === 0
        ? "No other computer is joined."
        : `No computer is called "${asked}". Computers: ${peers.map((p) => p.name).join(", ")}.`,
    );
  if (!peer.online) throw new ToolError(`${peer.name} is offline.`);
  return peer;
}

export function peerTools(access: PeerAccess): HarnessTool[] {
  const list: HarnessTool = {
    definition: {
      name: "peer_list",
      description:
        "List the other computers joined to this cockpit, whether each is online, and the folders each lets you consult.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    tier: "read",
    async prepare() {
      return {
        summary: "List computers",
        run: async () => ({ ok: true, output: JSON.stringify(access.list()) }),
      };
    },
  };
  const consult: HarnessTool = {
    definition: {
      name: "consult_peer",
      description: `Ask the agent of another computer (see peer_list) one self-contained question about one of its folders; it reads and searches that folder and answers in at most ${CONSULT_ANSWER_CHARS} characters. Only your question is sent, never this conversation: include just the context the question needs, no secrets. The user approves the question first. The other agent cannot change files or ask anyone else.`,
      parameters: {
        type: "object",
        properties: {
          peer: { type: "string", description: "The computer's name or id." },
          folder: { type: "string", description: "One of the folder paths peer_list shows for it." },
          question: { type: "string", description: `At most ${CONSULT_QUESTION_CHARS} characters.` },
        },
        required: ["peer", "folder", "question"],
        additionalProperties: false,
      },
    },
    // The question leaves this computer and costs the other computer's accounts: asked in every mode but yolo.
    tier: "exec",
    async prepare(args, context) {
      const peer = resolvePeer(access, stringArg(args, "peer"));
      const folder = stringArg(args, "folder");
      const question = stringArg(args, "question").trim();
      if (!peer.folders.some((f) => f.path === folder))
        throw new ToolError(
          `${peer.name} does not let you consult "${folder}". Folders: ${peer.folders.map((f) => f.path).join(", ") || "none"}.`,
        );
      if (question === "" || question.length > CONSULT_QUESTION_CHARS)
        throw new ToolError(`The question must have 1 to ${CONSULT_QUESTION_CHARS} characters.`);
      return {
        summary: `Ask ${peer.name} about ${folder}:\n${question}`,
        run: async () => {
          try {
            const answer = await access.ask(peer.id, folder, question, context.signal);
            return { ok: true, output: `Answer from ${peer.name} (${folder}):\n${answer}` };
          } catch (error) {
            return { ok: false, output: error instanceof Error ? error.message : String(error) };
          }
        },
      };
    },
  };
  return [list, consult];
}
