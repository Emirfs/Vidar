/**
 * Settings › Agent › Behaviour › Agent profiles (F10): the user's profiles (`~/.vidar/agents/`, offered in every
 * folder) or one folder's own (`<folder>/.vidar/agents/`), the files there that are not valid profiles,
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
} from "@vidar/protocol";
import { useCallback, useEffect, useState } from "react";
import { FolderInput } from "./FolderInput.tsx";
import { msg, plural, t } from "./i18n.tsx";
import { offeredModels } from "./offeredModels.ts";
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
  plan: msg("Plan first"),
  "always-ask": msg("Always ask"),
  write: msg("Write"),
  yolo: "YOLO",
};
const THINKING_LABEL: Record<ThinkingEffort, string> = {
  low: msg("Low"),
  medium: msg("Medium"),
  high: msg("High"),
};

/** One line of what a profile sets, e.g. "anthropic/… · approvals always-ask · 3 tools". */
function settingsLine(profile: AgentProfileView): string {
  return [
    profile.model,
    profile.approvals && t("approvals {value}", { value: profile.approvals }),
    profile.thinking && t("thinking {value}", { value: profile.thinking }),
    profile.tools && plural(profile.tools.length, "{count} tool", "{count} tools"),
    profile.advisor && t("advisor {value}", { value: profile.advisor }),
    profile.prewalk && t("prewalk {value}", { value: profile.prewalk }),
    profile.helpers && t("helpers {value}", { value: profile.helpers }),
    profile.summarizer && t("summaries {value}", { value: profile.summarizer }),
    profile.reviewer && t("review {value}", { value: profile.reviewer }),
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
      placeholder={t("Search models, or type provider/model")}
      current={value}
      options={(query) => {
        const typed = query.trim();
        const list: PickerOption[] = [];
        if (MODEL_REF.test(typed) && !models.some((m) => m.ref === typed))
          list.push({ id: typed, label: t("Use {ref}", { ref: typed }), group: t("Type a model") });
        if (matchesQuery(none, query)) list.push({ id: "", label: none, group: t("None") });
        if (value && !current && matchesQuery(value, query))
          list.push({
            id: value,
            label: value,
            hint: t("Not among your accounts' models"),
            group: t("Chosen"),
          });
        const sorted = offeredModels(models, value).sort((a, b) => a.provider.localeCompare(b.provider));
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
  const [advisor, setAdvisor] = useState(initial?.advisor ?? "");
  const [prewalk, setPrewalk] = useState(initial?.prewalk ?? "");
  const [helpers, setHelpers] = useState(initial?.helpers ?? "");
  const [summarizer, setSummarizer] = useState(initial?.summarizer ?? "");
  const [reviewer, setReviewer] = useState(initial?.reviewer ?? "");
  const [instructions, setInstructions] = useState(initial?.instructions ?? "");

  const profile: AgentProfileSettings = {
    name: name.trim(),
    ...(description.trim() ? { description: description.trim() } : {}),
    ...(model ? { model } : {}),
    ...(approvals ? { approvals: ApprovalMode.parse(approvals) } : {}),
    ...(thinking ? { thinking: ThinkingEffort.parse(thinking) } : {}),
    ...(limited ? { tools: tools.filter((tool) => allowed.includes(tool)) } : {}),
    ...(advisor ? { advisor } : {}),
    ...(prewalk ? { prewalk } : {}),
    ...(helpers ? { helpers } : {}),
    ...(summarizer ? { summarizer } : {}),
    ...(reviewer ? { reviewer } : {}),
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
  const ready = profile.name !== "" && !save.busy;

  return (
    <form
      className="dialog-form profile-editor"
      aria-label={initial ? t("Edit profile {name}", { name: initial.name }) : t("New profile")}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void save.trigger();
      }}
    >
      <div className="field-row">
        <label className="field">
          <span className="field-label">{t("Name")}</span>
          <input
            value={name}
            maxLength={80}
            required
            placeholder="reviewer"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      </div>
      <label className="field">
        <span className="field-label">{t("Description")}</span>
        <input
          value={description}
          placeholder={t("What it is for, shown in the Profile picker")}
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      <div className="profile-editor-pickers">
        <ModelRefPicker
          label={t("Model")}
          none={t("The conversation's model")}
          value={model}
          onChange={setModel}
        />
        <ModelRefPicker label={t("Advisor")} none={t("No advisor")} value={advisor} onChange={setAdvisor} />
        <ModelRefPicker label={t("Prewalk")} none={t("No prewalk")} value={prewalk} onChange={setPrewalk} />
        <ModelRefPicker
          label={t("Helpers")}
          none={t("The turn's model")}
          value={helpers}
          onChange={setHelpers}
        />
        <ModelRefPicker
          label={t("Summaries")}
          none={t("The turn's model")}
          value={summarizer}
          onChange={setSummarizer}
        />
        <ModelRefPicker
          label={t("Completion review")}
          none={t("The advisor, else the turn's model")}
          value={reviewer}
          onChange={setReviewer}
        />
      </div>
      <div className="field-row">
        <label className="field">
          <span className="field-label">{t("Approvals")}</span>
          <select value={approvals} onChange={(event) => setApprovals(event.target.value)}>
            <option value="">{t("As chosen in the composer")}</option>
            {ApprovalMode.options.map((mode) => (
              <option key={mode} value={mode}>
                {t(APPROVAL_LABEL[mode])}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">{t("Thinking")}</span>
          <select value={thinking} onChange={(event) => setThinking(event.target.value)}>
            <option value="">{t("The model's default")}</option>
            {ThinkingEffort.options.map((level) => (
              <option key={level} value={level}>
                {t(THINKING_LABEL[level])}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="field">
        <legend className="field-label">{t("Tools")}</legend>
        <label className="check">
          <input type="checkbox" checked={limited} onChange={(event) => setLimited(event.target.checked)} />
          {t("Only the tools checked below")}
          {limited && allowed.length === 0 ? t(" (none: the agent can only ask you)") : ""}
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
        <span className="field-label">{t("Instructions")}</span>
        <textarea
          value={instructions}
          rows={8}
          placeholder={t("Added to the agent's system prompt while the profile is in use")}
          onChange={(event) => setInstructions(event.target.value)}
        />
      </label>
      <div className="row-actions">
        <button type="submit" className="button button-primary" disabled={!ready}>
          {initial ? t("Save changes") : t("Create profile")}
        </button>
        <button type="button" className="button button-secondary" onClick={onDone}>
          {t("Cancel")}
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
              {t("Delete {name}", { name })}
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => setConfirming(false)}
            >
              {t("Keep")}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="button button-secondary button-small" onClick={onEdit}>
              {t("Edit")}
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => setConfirming(true)}
            >
              {t("Delete…")}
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
        <span className="muted">{settingsLine(profile) || t("Instructions only")}</span>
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
          {t("Agent profiles")}
        </h2>
        <div className="row-actions">
          <span className="pill">{profiles.length}</span>
          <button type="button" className="button button-secondary button-small" onClick={refresh}>
            {t("Reload")}
          </button>
          {target && editing === undefined && (
            <button
              type="button"
              className="button button-primary button-small"
              onClick={() => setEditing(null)}
            >
              {t("New profile")}
            </button>
          )}
        </div>
      </div>
      <div className="profile-scope">
        <div className="segmented" role="radiogroup" aria-label={t("Whose profiles")}>
          {(
            [
              ["user", msg("Yours (every folder)")],
              ["project", msg("A folder")],
            ] as const
          ).map(([value, text]) => (
            <label key={value} className="segment">
              <input type="radio" checked={scope === value} onChange={() => switchTo({ scope: value })} />
              {t(text)}
            </label>
          ))}
        </div>
        {scope === "project" && (
          <FolderInput
            value={folder}
            placeholder={t("A folder, e.g. ~/GitHub/project")}
            aria-label={t("Folder whose profiles to show")}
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
        <p className="muted empty-line">{t("Choose a folder to see the profiles only it offers.")}</p>
      ) : profiles.length === 0 ? (
        <p className="muted empty-line">
          {scope === "user" ? t("No profiles of yours yet.") : t("This folder has no profiles of its own.")}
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
        <ul className="profile-problems" aria-label={t("Files that are not valid profiles")}>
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
        <summary>{t("Where profiles live")}</summary>
        <p>
          {t(
            "Each profile is a Markdown file in {user} (yours) or a folder's {folder} (that folder only; it hides one of yours with the same name). The editor writes them; you can also write one by hand:",
            { user: "~/.vidar/agents", folder: ".vidar/agents" },
          )}
        </p>
        <pre className="profile-example">{EXAMPLE}</pre>
      </details>
    </section>
  );
}
