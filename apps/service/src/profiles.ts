/**
 * Agent profiles on the service's side (F10): listing them for clients, turning a profile name in a chat's
 * or run's controls into the `TurnControls` the agent loop applies, and remembering a run's profile.
 */
import { type AgentProfile, findProfile, loadProfiles, type TurnControls } from "@cockpit/harness";
import type { AgentProfileView, ChatControls, EngineId } from "@cockpit/protocol";
import type { ServiceDatabase } from "./db.ts";
import { resolveFolder } from "./projects.ts";
import { RequestError } from "./runs.ts";

/** The `agent_profiles` answer for `cwd` (home when absent): settings only, the instructions stay here. */
export async function listProfiles(cwd: string | undefined, homeDir: string) {
  const folder = resolveFolder(cwd ?? homeDir);
  const { profiles, problems } = await loadProfiles(folder, homeDir);
  return {
    type: "agent_profiles" as const,
    cwd: folder,
    profiles: profiles.map(({ instructions: _instructions, ...view }): AgentProfileView => view),
    problems,
  };
}

/** The profile `name` for the canonical folder `cwd`; refused when there is none. */
export async function profileNamed(cwd: string, homeDir: string, name: string): Promise<AgentProfile> {
  const profile = await findProfile(cwd, homeDir, name);
  if (!profile) throw new RequestError(`No agent profile named ${name} in this folder.`);
  return profile;
}

/**
 * A chat message's controls as the loop takes them. The composer already filled approvals and thinking
 * from the profile when the user picked it, so those come from the message; the profile adds the rest.
 * The folder (`cwd`, home when absent) is resolved only for a profile, so a chat whose folder was deleted
 * still takes messages without one.
 */
export async function chatTurnControls(
  controls: ChatControls | undefined,
  cwd: string | undefined,
  homeDir: string,
): Promise<TurnControls | undefined> {
  if (controls === undefined) return undefined;
  const { profile: name, ...chosen } = controls;
  if (name === undefined) return chosen;
  return { ...chosen, profile: await profileNamed(resolveFolder(cwd ?? homeDir), homeDir, name) };
}

/** Where a run's profile is kept: the profile as it was when the run started, so a resumed run keeps it. */
const runKey = (runId: string) => `run_profile:${runId}`;

/**
 * The profiles runs started with. A run keeps the profile it was started with, read once at its start
 * and stored in `ui_state`, through releases and restarts; editing the file changes only later runs.
 */
export class RunProfiles {
  constructor(
    private readonly db: ServiceDatabase,
    private readonly homeDir: string,
  ) {}

  /**
   * Checks and stores the profile for a run about to start; returns the id and folder the run must start
   * with, so `RunManager.start` finds the profile under that id when the engine asks for its extras.
   */
  async pin(
    params: { engine: EngineId; cwd?: string; projectId?: string; machineId?: string },
    name: string,
  ): Promise<{ id: string; cwd: string }> {
    if (params.engine !== "cockpit")
      throw new RequestError("Agent profiles work only with cockpit's engine.");
    if (params.machineId !== undefined)
      throw new RequestError("Agent profiles work only for runs on this computer.");
    let folder = params.cwd;
    if (folder === undefined && params.projectId !== undefined) {
      folder = this.db.listProjects().find((p) => p.id === params.projectId)?.path;
      if (folder === undefined) throw new RequestError("That project no longer exists.");
    }
    const cwd = resolveFolder(folder ?? this.homeDir);
    const profile = await profileNamed(cwd, this.homeDir, name);
    const id = crypto.randomUUID();
    this.db.setUiValue(runKey(id), profile);
    return { id, cwd };
  }

  /** A run that could not start after all keeps no profile. */
  unpin(runId: string): void {
    this.db.deleteUiValue(runKey(runId));
  }

  /** The controls every turn of the run gets; undefined for a run without a profile. */
  controls(runId: string): TurnControls | undefined {
    const profile = this.db.getUiValue(runKey(runId)) as AgentProfile | undefined;
    if (profile === undefined) return undefined;
    return {
      approvals: profile.approvals ?? "always-ask",
      ...(profile.thinking === undefined ? {} : { thinking: profile.thinking }),
      profile,
    };
  }
}
