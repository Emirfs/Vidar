/**
 * Settings › Workspace › Agent profiles (F10): the user's profiles (`~/.cockpit/agents/`, offered in every
 * folder) or one folder's own (`<folder>/.cockpit/agents/`), the files there that are not valid profiles,
 * and, for the owner, an editor that creates, changes and deletes them. The service writes the files
 * (`agent_profile_save`/`agent_profile_delete`) and answers with the folder's fresh `agent_profiles`.
 */
import {
  type AgentProfileDetail,
  type AgentProfileScope,
  type AgentProfileSettings,
  type AgentProfileView,
  ApprovalMode,
  ThinkingEffort,
} from "@cockpit/protocol";
import { useCallback, useEffect, useState } from "react";
import { FolderInput } from "./FolderInput.tsx";
import { matchesQuery, Picker, type PickerOption } from "./Picker.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

const MODEL_REF = /^[^/\s]+\/\S+$/;
/** How long the folder must stay as typed before its profiles are asked for. */
const LIST_DELAY_MS = 300;

const EXAMPLE = `---
description: Reviews changes, never edits
model: anthropic/claude-sonnet-4-5
approvals: always-ask
tools: [read, glob, grep]
---
Review the change the user names. Point out bugs first, then risks.`;

const APPROVAL_LABEL: Record<ApprovalMode, string> = {
  "always-ask": "Always ask",
  write: "Write",
  yolo: "YOLO",
};
const THINKING_LABEL: Record<ThinkingEffort, string> = { low: "Low", medium: "Medium", high: "High" };

/** One line of what a profile sets, e.g. "anthropic/… · approvals always-ask · 3 tools". */
function settingsLine(profile: AgentProfileView): string {
  return [
    profile.model,
    profile.approvals && `approvals ${profile.approvals}`,
    profile.thinking && `thinking ${profile.thinking}`,
    profile.tools && `${profile.tools.length} ${profile.tools.length === 1 ? "tool" : "tools"}`,
    profile.maxCalls && `at most ${profile.maxCalls} calls a turn`,
    profile.advisor && `advisor ${profile.advisor}`,
    profile.prewalk && `prewalk ${profile.prewalk}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A model reference, or none: the models of the accounts, or any `provider/model` typed in. */
function ModelRefPicker({
  label,
  none,
  value,
  onChange,
}: {
  label: string;
  /** What no choice means, e.g. "The chat's model". */
  none: string;
  value: string;
  onChange: (ref: string) => void;
}) {
  const { models, workspace } = useStore();
  const providerName = (id: string) => workspace?.providers.find((p) => p.id === id)?.name ?? id;
  const current = models.find((m) => m.ref === value);
  return (
    <Picker
      label={label}
      showLabel
      chip={value ? (current?.name ?? value) : none}
      chipTitle={value || none}
      placeholder="Search models, or type provider/model"
      current={value}
      options={(query) => {
        const typed = query.trim();
        const list: PickerOption[] = [];
        if (MODEL_REF.test(typed) && !models.some((m) => m.ref === typed))
          list.push({ id: typed, label: `Use ${typed}`, group: "Type a model" });
        if (matchesQuery(none, query)) list.push({ id: "", label: none, group: "None" });
        if (value && !current && matchesQuery(value, query))
          list.push({ id: value, label: value, hint: "Not among your accounts' models", group: "Chosen" });
        const sorted = [...models].sort((a, b) => a.provider.localeCompare(b.provider));
        for (const m of sorted)
          if (matchesQuery(`${m.name} ${m.ref}`, query))
            list.push({ id: m.ref, label: m.name, hint: m.ref, group: providerName(m.provider) });
        return list;
      }}
      onPick={({ id }) => onChange(id)}
    />
  );
}

/** The form for a new profile (no `initial`) or one being changed; a rename is a change of its name. */
function ProfileEditor({
  initial,
  tools,
  target,
  onDone,
}: {
  initial: AgentProfileDetail | undefined;
  /** Every tool name a profile may list, from the service. */
  tools: readonly string[];
  /** Where the file goes: the user's folder, or a folder's own. */
  target: { scope: AgentProfileScope; cwd?: string };
  onDone: () => void;
}) {
  const { request } = useStore();
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [model, setModel] = useState(initial?.model ?? "");
  const [approvals, setApprovals] = useState(initial?.approvals ?? "");
  const [thinking, setThinking] = useState(initial?.thinking ?? "");
  /** Off: every tool. On: only the checked ones (none checked leaves only `ask`). */
  const [limited, setLimited] = useState(initial?.tools !== undefined);
  const [allowed, setAllowed] = useState<readonly string[]>(initial?.tools ?? []);
  const [maxCalls, setMaxCalls] = useState(initial?.maxCalls?.toString() ?? "");
  const [advisor, setAdvisor] = useState(initial?.advisor ?? "");
  const [prewalk, setPrewalk] = useState(initial?.prewalk ?? "");
  const [instructions, setInstructions] = useState(initial?.instructions ?? "");

  const calls = maxCalls.trim() === "" ? undefined : Number(maxCalls);
  const callsValid = calls === undefined || (Number.isInteger(calls) && calls > 0);
  const profile: AgentProfileSettings = {
    name: name.trim(),
    ...(description.trim() ? { description: description.trim() } : {}),
    ...(model ? { model } : {}),
    ...(approvals ? { approvals: ApprovalMode.parse(approvals) } : {}),
    ...(thinking ? { thinking: ThinkingEffort.parse(thinking) } : {}),
    ...(limited ? { tools: tools.filter((tool) => allowed.includes(tool)) } : {}),
    ...(calls !== undefined && callsValid ? { maxCalls: calls } : {}),
    ...(advisor ? { advisor } : {}),
    ...(prewalk ? { prewalk } : {}),
    instructions,
  };
  const save = useAction(
    () =>
      request({
        type: "agent_profile_save",
        ...target,
        ...(initial ? { originalName: initial.name } : {}),
        profile,
      }),
    onDone,
  );
  const ready = profile.name !== "" && callsValid && !save.busy;

  return (
    <form
      className="dialog-form profile-editor"
      aria-label={initial ? `Edit profile ${initial.name}` : "New profile"}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void save.trigger();
      }}
    >
      <div className="field-row">
        <label className="field">
          <span className="field-label">Name</span>
          <input
            value={name}
            maxLength={80}
            required
            placeholder="reviewer"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">Max calls a turn</span>
          <input
            type="number"
            min={1}
            step={1}
            value={maxCalls}
            placeholder="Default"
            aria-invalid={!callsValid || undefined}
            onChange={(event) => setMaxCalls(event.target.value)}
          />
        </label>
      </div>
      <label className="field">
        <span className="field-label">Description</span>
        <input
          value={description}
          placeholder="What it is for, shown in the Profile picker"
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      <div className="profile-editor-pickers">
        <ModelRefPicker label="Model" none="The conversation's model" value={model} onChange={setModel} />
        <ModelRefPicker label="Advisor" none="No advisor" value={advisor} onChange={setAdvisor} />
        <ModelRefPicker label="Prewalk" none="No prewalk" value={prewalk} onChange={setPrewalk} />
      </div>
      <div className="field-row">
        <label className="field">
          <span className="field-label">Approvals</span>
          <select value={approvals} onChange={(event) => setApprovals(event.target.value)}>
            <option value="">As chosen in the composer</option>
            {ApprovalMode.options.map((mode) => (
              <option key={mode} value={mode}>
                {APPROVAL_LABEL[mode]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Thinking</span>
          <select value={thinking} onChange={(event) => setThinking(event.target.value)}>
            <option value="">The model's default</option>
            {ThinkingEffort.options.map((level) => (
              <option key={level} value={level}>
                {THINKING_LABEL[level]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="field">
        <legend className="field-label">Tools</legend>
        <label className="check">
          <input type="checkbox" checked={limited} onChange={(event) => setLimited(event.target.checked)} />
          Only the tools checked below
          {limited && allowed.length === 0 ? " (none: the agent can only ask you)" : ""}
        </label>
        {limited && (
          <div className="profile-tools">
            {tools.map((tool) => (
              <label key={tool} className="check">
                <input
                  type="checkbox"
                  checked={allowed.includes(tool)}
                  onChange={(event) =>
                    setAllowed((now) =>
                      event.target.checked ? [...now, tool] : now.filter((other) => other !== tool),
                    )
                  }
                />
                <code>{tool}</code>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <label className="field">
        <span className="field-label">Instructions</span>
        <textarea
          value={instructions}
          rows={8}
          placeholder="Added to the agent's system prompt while the profile is in use"
          onChange={(event) => setInstructions(event.target.value)}
        />
      </label>
      <div className="row-actions">
        <button type="submit" className="button button-primary" disabled={!ready}>
          {initial ? "Save changes" : "Create profile"}
        </button>
        <button type="button" className="button button-secondary" onClick={onDone}>
          Cancel
        </button>
      </div>
      {save.error && (
        <p className="inline-error" role="alert">
          {save.error}
        </p>
      )}
    </form>
  );
}

type Target = { scope: AgentProfileScope; cwd?: string };

/** The owner's Edit and Delete for one profile; Delete asks once more. */
function ProfileActions({ name, target, onEdit }: { name: string; target: Target; onEdit: () => void }) {
  const { request } = useStore();
  const [confirming, setConfirming] = useState(false);
  const remove = useAction(() => request({ type: "agent_profile_delete", ...target, name }));
  return (
    <>
      <div className="row-actions">
        {confirming ? (
          <>
            <button
              type="button"
              className="button button-primary button-small"
              disabled={remove.busy}
              onClick={() => void remove.trigger()}
            >
              Delete {name}
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => setConfirming(false)}
            >
              Keep
            </button>
          </>
        ) : (
          <>
            <button type="button" className="button button-secondary button-small" onClick={onEdit}>
              Edit
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => setConfirming(true)}
            >
              Delete…
            </button>
          </>
        )}
      </div>
      {remove.error && (
        <span className="inline-error project-error" role="alert">
          {remove.error}
        </span>
      )}
    </>
  );
}

function ProfileRow({
  profile,
  target,
  onEdit,
}: {
  profile: AgentProfileDetail;
  /** Where the owner changes it; absent for everyone else. */
  target: Target | undefined;
  onEdit: () => void;
}) {
  return (
    <li className="project-row">
      <div className="project-text">
        <span className="project-name">{profile.name}</span>
        {profile.description && <span className="muted">{profile.description}</span>}
        <span className="muted">{settingsLine(profile) || "Instructions only"}</span>
      </div>
      <span />
      {target ? <ProfileActions name={profile.name} target={target} onEdit={onEdit} /> : <span />}
    </li>
  );
}

export function ProfileSettings() {
  const { workspace, agentProfiles, listProfiles } = useStore();
  const owner = (workspace?.team.me.role ?? "owner") === "owner";
  const [scope, setScope] = useState<AgentProfileScope>("user");
  const [folder, setFolder] = useState("");
  const [listing, setListing] = useState<{ cwd: string } | { error: string }>();
  /** The profile open in the editor; `null` for a new one. */
  const [editing, setEditing] = useState<AgentProfileDetail | null>();

  const typedFolder = folder.trim();
  const refresh = useCallback(() => {
    if (scope === "project" && typedFolder === "") {
      setListing(undefined);
      return;
    }
    void listProfiles(scope === "project" ? typedFolder : undefined).then(setListing);
  }, [scope, typedFolder, listProfiles]);
  useEffect(() => {
    const timer = window.setTimeout(refresh, LIST_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const listed = listing && "cwd" in listing ? agentProfiles.get(listing.cwd) : undefined;
  const profiles = (listed?.profiles ?? []).filter((p) => p.source === scope);
  // A folder's listing also carries the user's broken files; this view shows the folder's own only.
  const problems = (listed?.problems ?? []).filter(
    (p) => scope === "user" || p.path.toLowerCase().startsWith(listed?.cwd.toLowerCase() ?? ""),
  );
  // The service writes into the folder the list shows, by its canonical path.
  const target: Target | undefined =
    owner && listed ? { scope, ...(scope === "project" ? { cwd: listed.cwd } : {}) } : undefined;
  /** Another scope or folder: the old list must not be shown or written to while the new one loads. */
  const switchTo = (next: { scope?: AgentProfileScope; folder?: string }) => {
    if (next.scope !== undefined) setScope(next.scope);
    if (next.folder !== undefined) setFolder(next.folder);
    setListing(undefined);
    setEditing(undefined);
  };
  const close = () => setEditing(undefined);

  return (
    <section className="panel" aria-labelledby="agent-profiles-title">
      <div className="panel-head">
        <h2 className="panel-title" id="agent-profiles-title">
          Agent profiles
        </h2>
        <div className="row-actions">
          <span className="pill">{profiles.length}</span>
          <button type="button" className="button button-secondary button-small" onClick={refresh}>
            Reload
          </button>
          {target && editing === undefined && (
            <button
              type="button"
              className="button button-primary button-small"
              onClick={() => setEditing(null)}
            >
              New profile
            </button>
          )}
        </div>
      </div>
      <div className="profile-scope">
        <div className="segmented" role="radiogroup" aria-label="Whose profiles">
          {(
            [
              ["user", "Yours (every folder)"],
              ["project", "A folder"],
            ] as const
          ).map(([value, text]) => (
            <label key={value} className="segment">
              <input type="radio" checked={scope === value} onChange={() => switchTo({ scope: value })} />
              {text}
            </label>
          ))}
        </div>
        {scope === "project" && (
          <FolderInput
            value={folder}
            placeholder="A folder, e.g. ~/GitHub/project"
            aria-label="Folder whose profiles to show"
            onChange={(next) => switchTo({ folder: next })}
          />
        )}
      </div>
      {editing !== undefined && target && listed && (
        <ProfileEditor
          key={editing?.name ?? ""}
          initial={editing ?? undefined}
          tools={listed.tools}
          target={target}
          onDone={close}
        />
      )}
      {scope === "project" && typedFolder === "" ? (
        <p className="muted empty-line">Choose a folder to see the profiles only it offers.</p>
      ) : profiles.length === 0 ? (
        <p className="muted empty-line">
          {scope === "user" ? "No profiles of yours yet." : "This folder has no profiles of its own."}
        </p>
      ) : (
        <ul className="project-list">
          {profiles.map((profile) => (
            <ProfileRow
              key={profile.name}
              profile={profile}
              target={target}
              onEdit={() => setEditing(profile)}
            />
          ))}
        </ul>
      )}
      {problems.length > 0 && (
        <ul className="profile-problems" aria-label="Files that are not valid profiles">
          {problems.map((problem) => (
            <li key={problem.path}>
              <code>{problem.path}</code>
              <span className="inline-error">{problem.error}</span>
            </li>
          ))}
        </ul>
      )}
      {listing && "error" in listing && (
        <p className="inline-error" role="alert">
          {listing.error}
        </p>
      )}
      <details className="field-hint profile-format">
        <summary>Where profiles live</summary>
        <p>
          Each profile is a Markdown file in <code>~/.cockpit/agents</code> (yours) or a folder's{" "}
          <code>.cockpit/agents</code> (that folder only; it hides one of yours with the same name). The
          editor writes them; you can also write one by hand:
        </p>
        <pre className="profile-example">{EXAMPLE}</pre>
      </details>
    </section>
  );
}
