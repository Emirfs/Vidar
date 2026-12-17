/**
 * Team: the people who use this Vidar and the second PCs that work for it (ADR 0015, ADR 0016). The owner
 * invites someone with a role, which opens a pairing code bound to them; their devices act with that role,
 * and the service decides every request by it. Second PCs join with a code of their own and run work this
 * computer sends them. Changes to who may connect are made only on the computer Vidar runs on.
 */
import {
  type InvitedRole,
  OWNER_USER_ID,
  type Role,
  type UserView,
  type WorkspaceState,
} from "@vidar/protocol";
import { useState } from "react";
import { formatClock } from "./format.ts";
import { locale, msg, plural, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { PeerTaskRow } from "./PeerTask.tsx";
import { servedRemotely } from "./pwa.ts";
import { useStore } from "./store.tsx";
import { ENGINE_LABEL, timeAgo, useAction, useNow } from "./ui.tsx";

export const ROLE_LABEL: Record<Role, string> = {
  owner: msg("Owner"),
  member: msg("Member"),
  viewer: msg("Viewer"),
};

const ROLE_HINT: Record<InvitedRole, string> = {
  member: msg("their own chats, runs and tasks, the shared board, and approvals of their own runs"),
  viewer: msg("looks at what a member sees, changes nothing"),
};

function ErrorLine({ error }: { error: string | undefined }) {
  return error ? (
    <span className="inline-error" role="alert">
      {error}
    </span>
  ) : null;
}

/** The open pairing code, when it pairs a device of `user`. */
function PairingBox({ workspace, user }: { workspace: WorkspaceState; user: UserView }) {
  const pairing = workspace.remote.pairing;
  if (!pairing || pairing.userId !== user.id) return null;
  return (
    <div className="qr-box">
      {pairing.qrSvg && (
        <img
          className="qr-image"
          alt={t("QR code that pairs a device of {name}", { name: user.name })}
          src={`data:image/svg+xml;utf8,${encodeURIComponent(pairing.qrSvg)}`}
        />
      )}
      <p>
        {t("For one device of {name}, until {time}.", {
          name: user.name,
          time: formatClock(pairing.expiresAt),
        })}
        <br />
        <code className="pairing-command">{pairing.url}</code>
        <br />
        {t("Code:")} <code>{pairing.code}</code>
      </p>
    </div>
  );
}

function PeopleSection({ workspace }: { workspace: WorkspaceState }) {
  const { request } = useStore();
  const now = useNow(30_000);
  const { team, remote } = workspace;
  const manage = team.me.role === "owner" && !servedRemotely;
  const pair = useAction((userId: string) => request({ type: "remote_pair", userId }));
  const revoke = useAction((deviceId: string) => request({ type: "remote_revoke", deviceId }));
  const setRole = useAction((userId: string, role: InvitedRole) =>
    request({ type: "team_set_role", userId, role }),
  );
  const remove = useAction((userId: string) => request({ type: "team_remove", userId }));

  return (
    <section className="panel" aria-labelledby="people-title">
      <div className="panel-head">
        <h2 className="panel-title" id="people-title">
          {t("People")}
        </h2>
        <span className="account-status">
          {t("You are {name}, {role}", {
            name: team.me.name,
            role: t(ROLE_LABEL[team.me.role]).toLocaleLowerCase(locale()),
          })}
        </span>
      </div>
      <ul className="device-list">
        {team.users.map((user) => {
          const devices = remote.devices.filter((d) => d.userId === user.id);
          const invited = user.id !== OWNER_USER_ID;
          return (
            <li key={user.id} className="team-person">
              <div className="device-row">
                <div className="device-text">
                  <strong>{user.name}</strong>
                  <span className="muted">
                    {t(ROLE_LABEL[user.role])}
                    {invited
                      ? ` · ${t(ROLE_HINT[user.role === "viewer" ? "viewer" : "member"])}`
                      : ` · ${t("everything")}`}
                  </span>
                </div>
                {manage && invited && (
                  <>
                    <select
                      aria-label={t("Role of {name}", { name: user.name })}
                      value={user.role}
                      disabled={setRole.busy}
                      onChange={(event) => void setRole.trigger(user.id, event.target.value as InvitedRole)}
                    >
                      <option value="member">{t("Member")}</option>
                      <option value="viewer">{t("Viewer")}</option>
                    </select>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      disabled={remove.busy}
                      onClick={() => void remove.trigger(user.id)}
                    >
                      {t("Remove")}
                    </button>
                  </>
                )}
                {manage && (
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    disabled={pair.busy || remote.listening === undefined}
                    onClick={() => void pair.trigger(user.id)}
                  >
                    {t("Pair a device")}
                  </button>
                )}
              </div>
              <PairingBox workspace={workspace} user={user} />
              {devices.length > 0 && (
                <ul className="device-list team-devices">
                  {devices.map((device) => (
                    <li key={device.id} className="device-row">
                      <div className="device-text">
                        <span>{device.name}</span>
                        <span className="muted">
                          {t("Paired {time}", { time: timeAgo(device.pairedAt, now) })} ·{" "}
                          {device.lastSeenAt
                            ? t("last seen {time}", { time: timeAgo(device.lastSeenAt, now) })
                            : t("not seen since")}
                        </span>
                      </div>
                      {manage && (
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={revoke.busy}
                          onClick={() => void revoke.trigger(device.id)}
                        >
                          {t("Revoke")}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <ErrorLine error={pair.error ?? revoke.error ?? setRole.error ?? remove.error} />
      {manage && (
        <p className="field-hint">
          {t("Removing someone revokes their devices at once; their chats, runs and tasks pass to you.")}
        </p>
      )}
    </section>
  );
}

function InviteSection({ workspace }: { workspace: WorkspaceState }) {
  const { request } = useStore();
  const nav = useNav();
  const [name, setName] = useState("");
  const [role, setRole] = useState<InvitedRole>("member");
  const invite = useAction(
    () => request({ type: "team_invite", name: name.trim(), role }),
    () => setName(""),
  );
  const listening = workspace.remote.listening !== undefined;
  return (
    <section className="panel" aria-labelledby="invite-title">
      <div className="panel-head">
        <h2 className="panel-title" id="invite-title">
          {t("Invite someone")}
        </h2>
      </div>
      <p className="field-hint">
        {t(
          "Each person gets a one-time pairing code with a QR code, like a phone of yours. Their devices reach Vidar through remote access and act with the role you give them; the service checks it on every request.",
        )}
      </p>
      {!listening && (
        <div className="team-first-step">
          <p>{t("Turn remote access on first.")}</p>
          <button
            type="button"
            className="button button-primary button-small"
            onClick={() => nav.go({ page: "remote" })}
          >
            {t("Open remote access")}
          </button>
        </div>
      )}
      <form
        className="remote-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) void invite.trigger();
        }}
      >
        <div className="field-row">
          <label className="field">
            <span className="field-label">{t("Name")}</span>
            <input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">{t("Role")}</span>
            <select value={role} onChange={(event) => setRole(event.target.value as InvitedRole)}>
              <option value="member">{t("Member")}</option>
              <option value="viewer">{t("Viewer")}</option>
            </select>
          </label>
        </div>
        <span className="field-hint">
          {t("{role}: {hint}.", { role: t(ROLE_LABEL[role]), hint: t(ROLE_HINT[role]) })}
        </span>
        <div className="row-actions">
          <button
            type="submit"
            className="button button-primary"
            disabled={!listening || !name.trim() || invite.busy}
          >
            {invite.busy ? t("Inviting…") : t("Invite")}
          </button>
          <ErrorLine error={invite.error} />
        </div>
      </form>
    </section>
  );
}

function SharingSection({ workspace }: { workspace: WorkspaceState }) {
  const { request } = useStore();
  const nav = useNav();
  const share = useAction((engines: WorkspaceState["team"]["sharedEngines"]) =>
    request({ type: "team_share_engines", engines }),
  );
  const shared = workspace.team.sharedEngines;
  return (
    <section className="panel" aria-labelledby="sharing-title">
      <div className="panel-head">
        <h2 className="panel-title" id="sharing-title">
          {t("Shared with members")}
        </h2>
      </div>
      <p className="field-hint">
        {t(
          "Claude Code and omp use this computer's own logins. Members may start them only when you share them here. Vidar's own engine uses accounts: share each one on the Accounts page. Each person can have a daily budget under Usage › Details.",
        )}
      </p>
      {(["claude", "omp"] as const).map((engine) => (
        <label key={engine} className="check">
          <input
            type="checkbox"
            checked={shared.includes(engine)}
            disabled={share.busy}
            onChange={(event) =>
              void share.trigger(
                event.target.checked ? [...shared, engine] : shared.filter((e) => e !== engine),
              )
            }
          />
          {ENGINE_LABEL[engine]}
        </label>
      ))}
      <ErrorLine error={share.error} />
      <div className="row-actions team-sharing-accounts">
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() => nav.go({ page: "accounts" })}
        >
          {t("Open Accounts")}
        </button>
      </div>
    </section>
  );
}

function MachinesSection({ workspace }: { workspace: WorkspaceState }) {
  const { request } = useStore();
  const now = useNow(30_000);
  const { machines } = workspace;
  const pair = useAction(() => request({ type: "worker_pair" }));
  const remove = useAction((workerId: string) => request({ type: "worker_remove", workerId }));
  const consult = useAction(({ machineId, projectIds }: { machineId: string; projectIds: string[] }) =>
    request({ type: "machine_consult_set", machineId, projectIds }),
  );
  const tasks = useAction(({ machineId, projectIds }: { machineId: string; projectIds: string[] }) =>
    request({ type: "machine_task_set", machineId, projectIds }),
  );
  const listening = workspace.remote.listening !== undefined;
  return (
    <section className="panel" aria-labelledby="machines-title">
      <div className="panel-head">
        <h2 className="panel-title" id="machines-title">
          {t("Machines")}
        </h2>
        <span className="account-status">
          {t("{online} of {total} online", {
            online: machines.list.filter((m) => m.online).length,
            total: machines.list.length,
          })}
        </span>
      </div>
      <p className="field-hint">
        {t(
          "A second PC with Vidar can run work for this one. It connects out to remote access (through the tunnel too, no open port on it), tells which engines and folders it has, and runs the runs and tasks you start on it; their events and approvals show here. When it goes offline, its live runs are marked interrupted.",
        )}
      </p>
      <p className="field-hint">
        {t(
          "Agents in your chats can ask a joined computer one question at a time about one of its projects, after you approve the exact question. The answering agent only reads and searches that folder. A second PC may consult this computer only in the projects you tick for it below.",
        )}
      </p>
      <p className="field-hint">
        {t(
          "Agents can also hand a joined computer a task: it lands on this board with who asked, where it runs and the engine and model, and they follow it by its id. Starting tasks is a separate permission: a second PC may start tasks here only in the projects you tick under “Projects it may start tasks in”, never in the ones it may only consult.",
        )}
      </p>
      {machines.list.length > 0 && (
        <ul className="device-list">
          {machines.list.map((machine) => (
            <li key={machine.id} className="device-row">
              <div className="device-text">
                <strong>{machine.name}</strong>
                <span className="muted">
                  {machine.online
                    ? t("Online")
                    : machine.lastSeenAt
                      ? t("Offline · last seen {time}", { time: timeAgo(machine.lastSeenAt, now) })
                      : t("Not connected yet")}
                  {machine.info
                    ? ` · ${
                        machine.info.engines
                          .filter((e) => e.ok)
                          .map((e) => ENGINE_LABEL[e.id])
                          .join(", ") || t("no engine")
                      } · ${plural(machine.info.projects.length, "{count} project", "{count} projects")}${
                        machine.info.models
                          ? ` · ${plural(machine.info.models.length, "{count} model", "{count} models")}`
                          : ""
                      }`
                    : ""}
                </span>
                {workspace.projects.length > 0 && (
                  <details>
                    <summary>
                      {t("Projects it may consult here ({count} of {total})", {
                        count: machine.consultProjectIds.length,
                        total: workspace.projects.length,
                      })}
                    </summary>
                    {workspace.projects.map((project) => (
                      <label key={project.id} className="check">
                        <input
                          type="checkbox"
                          checked={machine.consultProjectIds.includes(project.id)}
                          disabled={consult.busy || servedRemotely}
                          onChange={(event) =>
                            void consult.trigger({
                              machineId: machine.id,
                              projectIds: event.target.checked
                                ? [...machine.consultProjectIds, project.id]
                                : machine.consultProjectIds.filter((id) => id !== project.id),
                            })
                          }
                        />
                        {project.name} <span className="muted num">{project.path}</span>
                      </label>
                    ))}
                  </details>
                )}
                {workspace.projects.length > 0 && (
                  <details>
                    <summary>
                      {t("Projects it may start tasks in here ({count} of {total})", {
                        count: machine.taskProjectIds.length,
                        total: workspace.projects.length,
                      })}
                    </summary>
                    {workspace.projects.map((project) => (
                      <label key={project.id} className="check">
                        <input
                          type="checkbox"
                          checked={machine.taskProjectIds.includes(project.id)}
                          disabled={tasks.busy || servedRemotely}
                          onChange={(event) =>
                            void tasks.trigger({
                              machineId: machine.id,
                              projectIds: event.target.checked
                                ? [...machine.taskProjectIds, project.id]
                                : machine.taskProjectIds.filter((id) => id !== project.id),
                            })
                          }
                        />
                        {project.name} <span className="muted num">{project.path}</span>
                      </label>
                    ))}
                  </details>
                )}
              </div>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={remove.busy || servedRemotely}
                onClick={() => void remove.trigger(machine.id)}
              >
                {t("Remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {machines.pairing && (
        <div className="pairing-code">
          {t("On the second PC, with its Vidar service running, run once (valid until {time}):", {
            time: formatClock(machines.pairing.expiresAt),
          })}
          <code className="shell-command pairing-command">{machines.pairing.command}</code>
          {t("or enter this address and code on its Team page.")}
        </div>
      )}
      <div className="row-actions">
        <button
          type="button"
          className="button button-primary"
          disabled={!listening || pair.busy || servedRemotely}
          onClick={() => void pair.trigger()}
        >
          {machines.pairing ? t("New code") : t("Add a second PC")}
        </button>
        {!listening && <span className="muted">{t("Turn remote access on first.")}</span>}
        <ErrorLine error={pair.error ?? remove.error ?? consult.error ?? tasks.error} />
      </div>
    </section>
  );
}

/** This computer as the second PC of another Vidar. */
function WorkerSection({ workspace }: { workspace: WorkspaceState }) {
  const { request } = useStore();
  const [form, setForm] = useState({ url: "", code: "", name: "" });
  const join = useAction(
    () =>
      request({
        type: "worker_join",
        url: form.url.trim(),
        code: form.code.trim(),
        ...(form.name.trim() ? { name: form.name.trim() } : {}),
      }),
    () => setForm({ url: "", code: "", name: "" }),
  );
  const leave = useAction(() => request({ type: "worker_leave" }));
  const view = workspace.worker;
  const STATE_TEXT = {
    off: t("Not a worker"),
    connecting: t("Connecting…"),
    online: t("Online"),
    error: t("Not connected"),
  };
  return (
    <section className="panel" aria-labelledby="worker-title">
      <div className="panel-head">
        <h2 className="panel-title" id="worker-title">
          {t("This computer as a second PC")}
        </h2>
        <span className="account-status" data-tone={view.state === "error" ? "negative" : undefined}>
          {STATE_TEXT[view.state]}
        </span>
      </div>
      {view.state === "off" ? (
        <form
          className="remote-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (form.url.trim() && form.code.trim()) void join.trigger();
          }}
        >
          <p className="field-hint">
            {t(
              "Let another Vidar (the main computer) run work here: open “Add a second PC” on its Team page and enter the address and code it shows.",
            )}
          </p>
          <div className="field-row">
            <label className="field">
              <span className="field-label">{t("Main computer's address")}</span>
              <input
                value={form.url}
                placeholder="https://main-pc.example.ts.net"
                onChange={(event) => setForm((now) => ({ ...now, url: event.target.value }))}
              />
            </label>
            <label className="field">
              <span className="field-label">{t("Code")}</span>
              <input
                value={form.code}
                onChange={(event) => setForm((now) => ({ ...now, code: event.target.value }))}
              />
            </label>
            <label className="field">
              <span className="field-label">{t("This computer's name")}</span>
              <input
                value={form.name}
                maxLength={60}
                placeholder={t("Its host name")}
                onChange={(event) => setForm((now) => ({ ...now, name: event.target.value }))}
              />
            </label>
          </div>
          <div className="row-actions">
            <button
              type="submit"
              className="button button-primary"
              disabled={!form.url.trim() || !form.code.trim() || join.busy || servedRemotely}
            >
              {join.busy ? t("Joining…") : t("Join")}
            </button>
            <ErrorLine error={join.error} />
          </div>
        </form>
      ) : (
        <>
          <p>
            {t("Works for {url} as {name}. Runs it sends show in this computer's run list too.", {
              url: view.url ?? "",
              name: view.name ?? "",
            })}
          </p>
          {view.state === "online" && (
            <>
              <p className="field-hint">
                {view.consultable?.length
                  ? t("Agents in your chats here may consult the main computer about: {names}.", {
                      names: view.consultable.map((f) => f.name).join(", "),
                    })
                  : t("The main computer has not opened any project for consultation from here.")}
              </p>
              <p className="field-hint">
                {view.taskable?.length
                  ? t("Agents here may start tasks on the main computer in: {names}.", {
                      names: view.taskable.map((f) => f.name).join(", "),
                    })
                  : t("The main computer has not opened any project for tasks from here.")}
              </p>
            </>
          )}
          {view.tasks && view.tasks.length > 0 && (
            <div className="peer-tasks">
              <h3 className="panel-subtitle">{t("Tasks handed to the main computer")}</h3>
              <ul className="peer-task-list">
                {view.tasks.map((task) => (
                  <PeerTaskRow key={task.taskId} task={task} />
                ))}
              </ul>
            </div>
          )}
          {view.error && (
            <p className="inline-error" role="alert">
              {view.error}
            </p>
          )}
          <div className="row-actions">
            <button
              type="button"
              className="button button-secondary"
              disabled={leave.busy || servedRemotely}
              onClick={() => void leave.trigger()}
            >
              {t("Stop being a second PC")}
            </button>
            <ErrorLine error={leave.error} />
          </div>
        </>
      )}
    </section>
  );
}

export function TeamPage() {
  const { workspace } = useStore();
  const owner = workspace?.team.me.role === "owner";
  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Team")}</h1>
        </div>
      </div>
      {owner && servedRemotely && (
        <p className="pairing-code">
          {t(
            "You are on a paired device. The team and second PCs are changed only on the computer Vidar runs on.",
          )}
        </p>
      )}
      {workspace && (
        <>
          <PeopleSection workspace={workspace} />
          {owner && (
            <>
              <InviteSection workspace={workspace} />
              <SharingSection workspace={workspace} />
              <MachinesSection workspace={workspace} />
              <WorkerSection workspace={workspace} />
            </>
          )}
        </>
      )}
    </div>
  );
}
