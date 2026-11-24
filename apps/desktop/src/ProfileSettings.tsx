/**
 * The user's agent profiles (F10): Markdown files in `~/.cockpit/agents/` that every folder offers, and the
 * files there that are not valid profiles, with why. A folder's own profiles live in its
 * `.cockpit/agents/` and show in the composer's Profile picker there; this page lists the user's only.
 */
import type { AgentProfileView } from "@cockpit/protocol";
import { useCallback, useEffect, useState } from "react";
import { useStore } from "./store.tsx";

const EXAMPLE = `---
description: Reviews changes, never edits
model: anthropic/claude-sonnet-4-5
approvals: always-ask
thinking: high
tools: [read, glob, grep]
maxCalls: 40
---
Review the change the user names. Point out bugs first, then risks.`;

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

export function ProfileSettings() {
  const { workspace, agentProfiles, listProfiles } = useStore();
  const [listing, setListing] = useState<{ cwd: string } | { error: string }>();
  const refresh = useCallback(() => void listProfiles().then(setListing), [listProfiles]);
  useEffect(refresh, [refresh]);
  const listed = listing && "cwd" in listing ? agentProfiles.get(listing.cwd) : undefined;
  const profiles = listed?.profiles ?? [];
  const problems = listed?.problems ?? [];
  const home = workspace?.homeDir ?? "~";
  const separator = home.includes("\\") ? "\\" : "/";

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
        </div>
      </div>
      {profiles.length === 0 ? (
        <p className="muted empty-line">No profiles of yours yet.</p>
      ) : (
        <ul className="project-list">
          {profiles.map((profile) => (
            <li key={profile.name} className="project-row">
              <div className="project-text">
                <span className="project-name">{profile.name}</span>
                <span className="muted">{profile.description ?? settingsLine(profile)}</span>
                {profile.description && <span className="muted">{settingsLine(profile)}</span>}
              </div>
            </li>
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
      <p className="field-hint">
        A profile is a Markdown file in <code>{`${home}${separator}.cockpit${separator}agents`}</code> (yours,
        in every folder) or in a folder's <code>.cockpit{separator}agents</code> (that folder only; it hides
        one of yours with the same name). The settings go between <code>---</code> lines, all optional; the
        text below them is added to the agent's instructions. Pick one in the composer's Profile chip.
      </p>
      <pre className="profile-example">{EXAMPLE}</pre>
    </section>
  );
}
