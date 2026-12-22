/**
 * The other joined computers, as an agent here reaches them: consultations and tasks.
 *
 * Consultations: an agent asks the agent of another joined computer one bounded question about one of that
 * computer's folders. The service carries the question (packages/protocol `ConsultAsk`); here are the tools
 * the asking agent gets. `consultation.ts` runs the read-only session that answers on the other side.
 * Only the question crosses, never the asking conversation, and the user approves every question as it
 * will be sent. The answering session has read/search tools only and no consult tools, so a consultation
 * never starts another one (no cycles, no fan-out).
 *
 * Tasks: an agent hands a piece of work to another computer (`peer_task_start`). It becomes a task on the
 * board there, with a run of the engine and model chosen from what that computer offers, and the agent
 * follows it by its task id (`peer_task_status`, `peer_task_send`, `peer_task_stop`). Tasks are a permission
 * of their own: a computer that lets this one consult a folder does not let it work there. Engine and model
 * are checked against the target's offer before anything starts (`checkPeerTask`), and the run never gets a
 * looser approval mode than the asking turn has.
 */
import type {
  ApprovalMode,
  EngineId,
  EngineInfo,
  MachineFolder,
  MachineModel,
  PeerTaskControls,
  PeerTaskView,
  ThinkingEffort,
} from "@vidar/protocol";
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalString, stringArg } from "./tools.ts";

/** The read-only tools an answering session gets: no shell, no web, no edits, no helpers, no consult. */
export const CONSULT_TOOLS: readonly string[] = ["read", "glob", "grep", "ast_grep"];

/** Where an agent here may start tasks on another computer. */
export interface PeerTaskAccess {
  /** Any folder on it (this computer's own worker); else only `folders`. */
  anyFolder: boolean;
  folders: readonly MachineFolder[];
  /** Where a task without a folder works, when any folder is allowed. */
  homeDir?: string;
}

/** Another computer as the asking agent sees it. */
export interface PeerListing {
  id: string;
  name: string;
  online: boolean;
  /** Folders it lets this computer consult. */
  folders: readonly MachineFolder[];
  /** Its engines, as it last said. */
  engines?: readonly EngineInfo[];
  /** The models Vidar's engine has there; absent when it did not say. */
  models?: readonly MachineModel[];
  /** Where this computer may start tasks there; absent: tasks are not allowed. */
  tasks?: PeerTaskAccess;
}

/** What a task to start carries, checked here first. */
export interface PeerTaskRequest {
  folder: string;
  engine: EngineId;
  model?: string;
  title: string;
  prompt: string;
  controls?: PeerTaskControls;
}

/** Tasks on other computers: started, followed, messaged and stopped by task id. */
export interface PeerTasks {
  start(peerId: string, request: PeerTaskRequest, signal: AbortSignal): Promise<PeerTaskView>;
  status(taskId: string): Promise<PeerTaskView>;
  send(taskId: string, text: string): Promise<PeerTaskView>;
  stop(taskId: string): Promise<PeerTaskView>;
}

/** What the service offers a session: the computers it may consult and a way to ask one. */
export interface PeerAccess {
  list(): PeerListing[];
  /** Resolves with the answer; rejects with a message for the model (offline, refused, deadline). */
  ask(peerId: string, folder: string, question: string, signal: AbortSignal): Promise<string>;
  /** Tasks on other computers; absent where this session may not hand work over. */
  tasks?: PeerTasks;
}

/** How an agent works with other computers, in its prompt while it may hand them tasks. */
export const PEER_RULES: readonly string[] = [
  "- Other computers: peer_list first. Consulting (consult_peer, read only) and tasks (peer_task_start, which change files there) are separate permissions; empty consult folders do not mean tasks are refused, and the other way round.",
  "- Pick the engine and model from the target's list in peer_list, never from this computer's: vidar needs provider/model; claude is Claude Code, the CLI, not a Claude model on vidar. An unknown model is refused before anything starts.",
  "- Keep the task id peer_task_start returns and follow that task with peer_task_status; write to it with peer_task_send and stop it with peer_task_stop. Do not start it again to check on it. Approvals and questions of its run wait for the user on the computer that shows it.",
];

const ENGINE_HINT: Record<EngineId, string> = {
  vidar: "Vidar's own agent; needs a model as provider/model from that computer's list",
  claude: "Claude Code, the CLI; takes its own model names (opus, sonnet) or none",
  omp: "omp; uses its configured model unless one is given",
};

const MODELS_SHOWN = 20;
const APPROVAL_RANK: Record<ApprovalMode, number> = { plan: 0, "always-ask": 1, write: 2, yolo: 3 };

/**
 * The approval mode a handed-over task gets: the asking turn's, or a stricter one asked for; never looser.
 * A task handed over in YOLO does not stop to ask about every change.
 */
export function cappedApprovals(
  asked: ApprovalMode | undefined,
  session: ApprovalMode | undefined,
): ApprovalMode {
  const own = session ?? "always-ask";
  // A plan-mode turn changes nothing itself; its tasks would only ask, so they ask.
  const ceiling: ApprovalMode = own === "plan" ? "always-ask" : own;
  const wanted = asked ?? ceiling;
  return APPROVAL_RANK[wanted] <= APPROVAL_RANK[ceiling] ? wanted : ceiling;
}

const listModels = (models: readonly MachineModel[]) =>
  models.length === 0
    ? "none"
    : `${models
        .slice(0, MODELS_SHOWN)
        .map((m) => m.ref)
        .join(", ")}${models.length > MODELS_SHOWN ? ` and ${models.length - MODELS_SHOWN} more` : ""}`;

/**
 * Checks an engine, model and thinking level against what the target offers, before anything starts there:
 * returns the model to run with (a short name resolved to its one `provider/model`), or why it cannot run.
 * Claude Code (`claude`) and Vidar's own engine with a Claude model are told apart: a `provider/model`
 * reference is never handed to Claude Code.
 */
export function checkPeerTask(
  target: { name: string; engines?: readonly EngineInfo[]; models?: readonly MachineModel[] },
  request: { engine: EngineId; model?: string; thinking?: ThinkingEffort },
): { ok: true; model?: string } | { ok: false; error: string } {
  const engines = target.engines ?? [];
  const offered = engines.find((e) => e.id === request.engine);
  const usable = engines.filter((e) => e.ok).map((e) => `${e.id} (${ENGINE_HINT[e.id]})`);
  if (!offered?.ok)
    return {
      ok: false,
      error: `${target.name} cannot run engine "${request.engine}"${offered?.reason ? `: ${offered.reason}` : "."} Engines there: ${usable.join("; ") || "none"}.`,
    };
  const model = request.model?.trim() || undefined;
  if (request.thinking !== undefined && request.engine !== "vidar")
    return { ok: false, error: "Thinking levels work only with Vidar's own engine (vidar)." };
  if (request.engine === "claude") {
    if (model?.includes("/"))
      return {
        ok: false,
        error: `"${model}" is a Vidar model reference, not a Claude Code model. Use engine "vidar" for it, or give Claude Code a model name such as opus or sonnet (or none).`,
      };
    return model === undefined ? { ok: true } : { ok: true, model };
  }
  if (request.engine === "omp") return model === undefined ? { ok: true } : { ok: true, model };
  const models = target.models;
  if (model === undefined)
    return {
      ok: false,
      error: `Vidar's own agent on ${target.name} needs a model. ${models ? `Models there: ${listModels(models)}.` : "Give it as provider/model."}`,
    };
  let ref = model;
  if (models) {
    if (!models.some((m) => m.ref === model)) {
      const matches = model.includes("/")
        ? []
        : models.filter((m) => m.ref.slice(m.ref.indexOf("/") + 1) === model);
      if (matches.length !== 1)
        return {
          ok: false,
          error:
            matches.length > 1
              ? `"${model}" names more than one model on ${target.name}: ${matches.map((m) => m.ref).join(", ")}. Pick one as provider/model.`
              : `${target.name} has no model "${model}". Models there: ${listModels(models)}.`,
        };
      ref = (matches[0] as MachineModel).ref;
    }
  } else if (!/^[^/\s]+\/\S+$/.test(model)) {
    return { ok: false, error: `"${model}" is not a model reference; give it as provider/model.` };
  }
  if (request.thinking !== undefined) {
    const levels = models?.find((m) => m.ref === ref)?.thinkingLevels;
    if (levels && !levels.includes(request.thinking))
      return {
        ok: false,
        error: `${ref} has no "${request.thinking}" thinking level${levels.length ? `; it has ${levels.join(", ")}` : ""}.`,
      };
  }
  return { ok: true, model: ref };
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

/** A task as the agent reads it: where it runs, who asked, with what, and how far it is. */
export function describePeerTask(task: PeerTaskView): string {
  const lines = [
    `Task ${task.taskId}${task.existing ? " (already working: not started twice)" : ""}: ${task.title}`,
    `From ${task.source} (${task.agent}) to ${task.target}, in ${task.cwd}`,
    `Engine ${task.engine}${task.model ? `, model ${task.model}` : ""}${task.controls ? `, approvals ${task.controls.approvals}${task.controls.thinking ? `, thinking ${task.controls.thinking}` : ""}` : ""}`,
    `Board column ${task.column}; run ${task.runId ?? "not started"}${task.status ? ` (${task.status})` : ""}`,
  ];
  if (task.waiting) lines.push(`Waiting for the user on ${task.target}: ${task.waiting}`);
  if (task.error) lines.push(`Error: ${task.error}`);
  if (task.answer) lines.push(`Last answer:\n${task.answer}`);
  return lines.join("\n");
}

const outcome = async (work: () => Promise<PeerTaskView>) => {
  try {
    return { ok: true, output: describePeerTask(await work()) };
  } catch (error) {
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
};

const PEER_SUMMARY = (peer: PeerListing) => ({
  id: peer.id,
  name: peer.name,
  online: peer.online,
  consult: { folders: peer.folders },
  tasks: peer.tasks
    ? {
        allowed: true,
        folders: peer.tasks.anyFolder ? "any folder" : peer.tasks.folders,
        ...(peer.tasks.homeDir ? { homeDir: peer.tasks.homeDir } : {}),
        engines: (peer.engines ?? []).map((e) => ({
          id: e.id,
          label: e.label,
          ok: e.ok,
          ...(e.reason ? { reason: e.reason } : {}),
          use: ENGINE_HINT[e.id],
        })),
        ...(peer.models ? { models: peer.models.map((m) => m.ref) } : {}),
      }
    : { allowed: false },
});

export function peerTools(access: PeerAccess): HarnessTool[] {
  const list: HarnessTool = {
    definition: {
      name: "peer_list",
      description:
        "List the other computers joined to this Vidar: whether each is online, the folders each lets you consult, and whether you may start tasks there (where, with which engines and models). Consulting and tasks are separate permissions.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    tier: "read",
    async prepare() {
      return {
        summary: "List computers",
        run: async () => ({ ok: true, output: JSON.stringify(access.list().map(PEER_SUMMARY)) }),
      };
    },
  };
  const consult: HarnessTool = {
    definition: {
      name: "consult_peer",
      description: `Ask the agent of another computer (see peer_list) one self-contained question about one of its folders; it reads and searches that folder and answers. Only your question is sent, never this conversation: include just the context the question needs, no secrets. The user approves the question first. The other agent cannot change files or ask anyone else.`,
      parameters: {
        type: "object",
        properties: {
          peer: { type: "string", description: "The computer's name or id." },
          folder: { type: "string", description: "One of the folder paths peer_list shows for it." },
          question: { type: "string" },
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
      if (question === "") throw new ToolError("The question is empty.");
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
  const tasks = access.tasks;
  if (!tasks) return [list, consult];

  const taskId = { type: "string", description: "The task id peer_task_start returned." };
  const start: HarnessTool = {
    definition: {
      name: "peer_task_start",
      description:
        "Hand a task to another computer (see peer_list: it must allow tasks): it becomes a task on that computer's board and its agent works on it with the engine and model you choose from that computer's list. Only the prompt is sent, never this conversation. Returns the task id; follow it with peer_task_status, write to it with peer_task_send, stop it with peer_task_stop. Starting the same task again while it works returns the running one.",
      parameters: {
        type: "object",
        properties: {
          peer: { type: "string", description: "The computer's name or id." },
          folder: {
            type: "string",
            description:
              "A folder peer_list shows for its tasks; where any folder is allowed, any path there.",
          },
          engine: {
            type: "string",
            enum: ["vidar", "claude", "omp"],
            description:
              "vidar: Vidar's own agent (model as provider/model from its list). claude: Claude Code, the CLI (its own model names or none); not a Claude model on vidar.",
          },
          model: { type: "string", description: "From peer_list's models for vidar; required there." },
          title: { type: "string", description: "One line for the board." },
          prompt: { type: "string", description: "Everything the other agent needs, self-contained." },
          approvals: {
            type: "string",
            enum: ["always-ask", "write", "yolo", "plan"],
            description: "Its approval mode; never looser than this turn's (capped). Default: this turn's.",
          },
          thinking: { type: "string", enum: ["low", "medium", "high"], description: "vidar only." },
        },
        required: ["peer", "folder", "engine", "title", "prompt"],
        additionalProperties: false,
      },
    },
    // Work leaves this computer and changes files there: asked in every mode but yolo.
    tier: "exec",
    async prepare(args, context) {
      const peer = resolvePeer(access, stringArg(args, "peer"));
      if (!peer.tasks)
        throw new ToolError(
          `${peer.name} does not let this computer start tasks there${peer.folders.length ? " (consulting its folders is a separate permission)" : ""}.`,
        );
      const folder = stringArg(args, "folder").trim();
      if (!peer.tasks.anyFolder && !peer.tasks.folders.some((f) => f.path === folder))
        throw new ToolError(
          `${peer.name} does not let you start tasks in "${folder}". Folders: ${peer.tasks.folders.map((f) => f.path).join(", ") || "none"}.`,
        );
      const engine = stringArg(args, "engine") as EngineId;
      const thinking = optionalString(args, "thinking") as ThinkingEffort | undefined;
      const checked = checkPeerTask(peer, {
        engine,
        ...(optionalString(args, "model") === undefined
          ? {}
          : { model: optionalString(args, "model") as string }),
        ...(thinking === undefined ? {} : { thinking }),
      });
      if (!checked.ok) throw new ToolError(checked.error);
      const asked = optionalString(args, "approvals") as ApprovalMode | undefined;
      const approvals = cappedApprovals(asked, context.approvals);
      if (engine === "omp" && (asked !== undefined || thinking !== undefined))
        throw new ToolError("omp takes no approval mode or thinking level from here; leave them out.");
      const title = stringArg(args, "title").trim();
      const prompt = stringArg(args, "prompt").trim();
      if (title === "" || prompt === "") throw new ToolError("The title and the prompt must not be empty.");
      const controls: PeerTaskControls | undefined =
        engine === "omp" ? undefined : { approvals, ...(thinking === undefined ? {} : { thinking }) };
      const request: PeerTaskRequest = {
        folder,
        engine,
        ...(checked.model === undefined ? {} : { model: checked.model }),
        title,
        prompt,
        ...(controls ? { controls } : {}),
      };
      const capped =
        asked !== undefined && asked !== approvals ? ` (asked ${asked}, capped to this turn's)` : "";
      return {
        summary: `Start a task on ${peer.name} in ${folder} with ${engine}${checked.model ? ` ${checked.model}` : ""}${controls ? `, approvals ${approvals}${capped}` : ""}:\n${title}\n\n${prompt}`,
        run: () => outcome(() => tasks.start(peer.id, request, context.signal)),
      };
    },
  };
  const status: HarnessTool = {
    definition: {
      name: "peer_task_status",
      description:
        "How a task you handed to another computer is doing: its run's status, what it waits for (an approval or a question the user answers there), its error and its last answer.",
      parameters: {
        type: "object",
        properties: { task: taskId },
        required: ["task"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const id = stringArg(args, "task").trim();
      return { summary: `Follow task ${id}`, run: () => outcome(() => tasks.status(id)) };
    },
  };
  const send: HarnessTool = {
    definition: {
      name: "peer_task_send",
      description:
        "Write a follow-up to a task you handed to another computer: it goes to its run as the next message (queued while it works).",
      parameters: {
        type: "object",
        properties: { task: taskId, text: { type: "string" } },
        required: ["task", "text"],
        additionalProperties: false,
      },
    },
    tier: "exec",
    async prepare(args) {
      const id = stringArg(args, "task").trim();
      const text = stringArg(args, "text").trim();
      if (text === "") throw new ToolError("The message is empty.");
      return { summary: `Write to task ${id}:\n${text}`, run: () => outcome(() => tasks.send(id, text)) };
    },
  };
  const stop: HarnessTool = {
    definition: {
      name: "peer_task_stop",
      description: "Stop the turn a task you handed to another computer is working on; the task stays.",
      parameters: {
        type: "object",
        properties: { task: taskId },
        required: ["task"],
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const id = stringArg(args, "task").trim();
      return { summary: `Stop task ${id}`, run: () => outcome(() => tasks.stop(id)) };
    },
  };
  return [list, consult, start, status, send, stop];
}
