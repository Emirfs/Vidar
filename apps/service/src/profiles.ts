/**
 * Agent profiles on the service's side (F10): listing them for clients, writing and removing their files
 * from the in-app editor, turning a profile name in a chat's or run's controls into the `TurnControls`
 * the agent loop applies, and remembering a run's controls.
 */

import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  type AgentProfile,
  findProfile,
  formatProfile,
  loadProfiles,
  loadScope,
  PROFILE_MAX_BYTES,
  profileFileName,
  profileFolder,
  TOOL_NAMES,
  type TurnControls,
} from "@vidar/harness";
import type { AgentProfileScope, AgentProfileSettings, ChatControls, EngineId } from "@vidar/protocol";
import type { ServiceDatabase } from "./db.ts";
import { pathKey, resolveFolder } from "./projects.ts";
import { RequestError } from "./runs.ts";

/** The `agent_profiles` answer for `cwd` (home when absent), with every tool name a profile may list. */
export async function listProfiles(cwd: string | undefined, homeDir: string) {
  const folder = resolveFolder(cwd ?? homeDir);
  const { profiles, problems } = await loadProfiles(folder, homeDir);
  return { type: "agent_profiles" as const, cwd: folder, profiles, problems, tools: [...TOOL_NAMES] };
}

/**
 * The folder whose `.vidar/agents` a scope means: home for the user's, the given folder for a project's.
 * Home as a project would be the user's folder under another name, so it is refused.
 */
function scopeRoot(scope: AgentProfileScope, cwd: string | undefined, homeDir: string): string {
  const home = resolveFolder(homeDir);
  if (scope === "user") return home;
  if (cwd === undefined) throw new RequestError("Choose the folder the profile belongs to.");
  const root = resolveFolder(cwd);
  if (pathKey(root) === pathKey(home))
    throw new RequestError("Profiles in your home folder are yours: save it under Yours instead.");
  return root;
}

/**
 * Writes a profile's file in its scope and returns the folder to list again. Existing profiles are found
 * by scope and name on disk, never by a path from the client; a rename writes the new file before it
 * removes the old one.
 */
export async function saveProfile(
  params: { scope: AgentProfileScope; cwd?: string; originalName?: string; profile: AgentProfileSettings },
  homeDir: string,
): Promise<string> {
  const root = scopeRoot(params.scope, params.cwd, homeDir);
  const { profiles } = await loadScope(root, params.scope);
  const { name } = params.profile;
  const original =
    params.originalName === undefined ? undefined : profiles.find((p) => p.name === params.originalName);
  if (params.originalName !== undefined && original === undefined)
    throw new RequestError(
      `No profile named ${params.originalName} here any more; it was renamed or deleted.`,
    );
  if (name !== params.originalName && profiles.some((p) => p.name === name))
    throw new RequestError(`A profile named ${name} already exists here.`);

  let text: string;
  try {
    text = formatProfile(params.profile);
  } catch (error) {
    throw new RequestError((error as Error).message);
  }
  if (Buffer.byteLength(text) > PROFILE_MAX_BYTES)
    throw new RequestError(`The profile is larger than ${PROFILE_MAX_BYTES / 1024} KB.`);

  const folder = profileFolder(root);
  // An edit that keeps the name keeps its file, whatever that file is called.
  const path = original?.name === name ? original.path : join(folder, profileFileName(name));
  const replacing = original !== undefined && pathKey(original.path) === pathKey(path);
  if (!replacing) {
    if (existsSync(path))
      throw new RequestError(`${basename(path)} already exists in ${folder}; choose another name.`);
  }
  await mkdir(folder, { recursive: true });
  await writeFile(path, text);
  if (original !== undefined && !replacing) await rm(original.path, { force: true });
  return root;
}

/** Removes a profile's file, found by scope and name; returns the folder to list again. */
export async function deleteProfile(
  params: { scope: AgentProfileScope; cwd?: string; name: string },
  homeDir: string,
): Promise<string> {
  const root = scopeRoot(params.scope, params.cwd, homeDir);
  const profile = (await loadScope(root, params.scope)).profiles.find((p) => p.name === params.name);
  if (profile === undefined) throw new RequestError(`No profile named ${params.name} here.`);
  await rm(profile.path, { force: true });
  return root;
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

/** Where a run's controls are kept: approvals, thinking and the profile as it was when it was picked. */
const controlsKey = (runId: string) => `run_controls:${runId}`;
/** Where runs from before run controls kept their profile alone. */
const legacyProfileKey = (runId: string) => `run_profile:${runId}`;

/**
 * The controls of Vidar's runs on this computer. A run keeps the controls it was started or last messaged
 * with, in `ui_state`, through releases and restarts: a resumed run and messages without controls (gateways,
 * schedules, tasks) go on with them. A profile is read from its file when it is picked; editing the file
 * changes only later picks.
 */
export class RunControls {
  constructor(
    private readonly db: ServiceDatabase,
    private readonly homeDir: string,
  ) {}

  /**
   * Checks and stores the controls for a run about to start; returns the id and folder the run must start
   * with, so `RunManager.start` finds them under that id when the engine asks for its extras. `id` is given
   * when someone else chose the run's id (a worker runs a forwarded run under the main computer's).
   */
  async pin(
    params: { engine: EngineId; cwd?: string; projectId?: string; machineId?: string },
    controls: ChatControls,
    id: string = crypto.randomUUID(),
  ): Promise<{ id: string; cwd: string }> {
    this.#check(params, controls);
    let folder = params.cwd;
    if (folder === undefined && params.projectId !== undefined) {
      folder = this.db.listProjects().find((p) => p.id === params.projectId)?.path;
      if (folder === undefined) throw new RequestError("That project no longer exists.");
    }
    const cwd = resolveFolder(folder ?? this.homeDir);
    const resolved = await chatTurnControls(controls, cwd, this.homeDir);
    this.db.setUiValue(controlsKey(id), resolved);
    return { id, cwd };
  }

  /** A run that could not start after all keeps no controls. */
  unpin(runId: string): void {
    this.db.deleteUiValue(controlsKey(runId));
  }

  /**
   * A message's controls become the run's from now on: approvals and thinking replace the stored ones, and
   * the profile stays unless `controls.profile` names another, looked up in the run's folder.
   */
  async update(
    run: { id: string; engine: EngineId; machineId?: string; cwd: string },
    controls: ChatControls,
  ): Promise<void> {
    this.#check(run, controls);
    const { profile: name, ...chosen } = controls;
    const profile =
      name === undefined
        ? this.controls(run.id)?.profile
        : await profileNamed(resolveFolder(run.cwd), this.homeDir, name);
    const next: TurnControls = { ...chosen, ...(profile === undefined ? {} : { profile }) };
    this.db.setUiValue(controlsKey(run.id), next);
  }

  /** The controls every turn of the run gets; undefined for a run without any (always-ask). */
  controls(runId: string): TurnControls | undefined {
    const stored = this.db.getUiValue(controlsKey(runId)) as TurnControls | undefined;
    if (stored !== undefined) return stored;
    const profile = this.db.getUiValue(legacyProfileKey(runId)) as AgentProfile | undefined;
    if (profile === undefined) return undefined;
    return {
      approvals: profile.approvals ?? "always-ask",
      ...(profile.thinking === undefined ? {} : { thinking: profile.thinking }),
      profile,
    };
  }

  #check(run: { engine: EngineId; machineId?: string }, controls: ChatControls): void {
    // Claude Code takes the approval mode (its permission requests are settled by it); the rest is Vidar's.
    const claudeOk =
      run.engine === "claude" && controls.thinking === undefined && controls.profile === undefined;
    if (run.engine !== "vidar" && !claudeOk)
      throw new RequestError(
        run.engine === "claude"
          ? "Claude Code takes the approval mode; thinking and agent profiles work only with Vidar's engine."
          : "Approvals, thinking and agent profiles work only with Vidar's engine and Claude Code.",
      );
    if (run.machineId !== undefined)
      throw new RequestError("Approvals, thinking and agent profiles work only for runs on this computer.");
  }
}
