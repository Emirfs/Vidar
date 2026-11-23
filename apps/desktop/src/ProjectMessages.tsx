import type { RoomPage, RoomSend, WorkspaceState } from "@cockpit/protocol";
import { useEffect, useState } from "react";
import { useNav } from "./nav.tsx";
import { servedRemotely } from "./pwa.ts";
import { useStore, type Request } from "./store.tsx";

export function ProjectMessages({ workspace }: { workspace: WorkspaceState }) {
  const [project, setProject] = useState("");
  return (
    <section className="panel" aria-label="Project messages">
      <div className="panel-head">
        <h2 className="panel-title">Project messages</h2>
        <label>
          Project room{" "}
          <select value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">Choose a project</option>
            {workspace.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {project && workspace.projects.some((p) => p.id === project) ? (
        <Room key={project} projectId={project} workspace={workspace} />
      ) : (
        <p className="muted">
          Open a project to exchange notes, task links and results with named teammates.
        </p>
      )}
    </section>
  );
}
function Room({ projectId, workspace }: { projectId: string; workspace: WorkspaceState }) {
  const { request } = useStore(),
    { open } = useNav();
  const { me, users, roomRevision } = workspace.team;
  const [page, setPage] = useState<RoomPage>(),
    [before, setBefore] = useState<number>(),
    [error, fail] = useState(""),
    [notice, setNotice] = useState("");
  const [text, setText] = useState(""),
    [kind, setKind] = useState<RoomSend["kind"]>("message"),
    [recipients, setRecipients] = useState<string[]>([]),
    [taskId, setTask] = useState(""),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `roomRevision` is the service's refresh signal; posts never travel in state.
  useEffect(() => {
    let active = true;
    // Refreshes keep the current page on screen so open forms and disclosures survive; a refusal
    // (for example, revoked membership) clears it.
    void request({ type: "room_read", projectId, before }).then((a) => {
      if (!active) return;
      fail(a.ok && a.room ? "" : (a.error ?? "Room unavailable."));
      setPage(a.ok ? a.room : undefined);
    });
    return () => {
      active = false;
    };
  }, [projectId, before, request, roomRevision]);
  const name = (id: string) => users.find((u) => u.id === id)?.name ?? "Removed person";
  async function act(req: Request) {
    setBusy(true);
    const a = await request(req);
    setBusy(false);
    setConfirm("");
    if (!a.ok) {
      setNotice(a.error ?? "Action refused.");
      return false;
    }
    return true;
  }
  const memberIds = page?.members ?? [],
    tasks = workspace.tasks.filter((t) => t.projectId === projectId);
  if (!page) return <p role="status">{error || "Loading room…"}</p>;
  return (
    <div className="notebook">
      {me.role === "owner" && !servedRemotely && (
        <details>
          <summary>Manage room access</summary>
          <p className="muted">
            Removing someone erases their room deliveries and messages they authored. Rejoining does not
            restore them.
          </p>
          {users
            .filter((u) => u.id !== me.userId)
            .map((u) => {
              const joined = memberIds.includes(u.id);
              return (
                <div key={u.id} className="repo-controls">
                  <span>{u.name}</span>
                  <button
                    type="button"
                    className="button button-secondary"
                    disabled={busy}
                    onClick={() => {
                      if (joined && confirm !== u.id) {
                        setConfirm(u.id);
                        return;
                      }
                      void act({ type: "room_membership", projectId, userId: u.id, join: !joined });
                    }}
                  >
                    {joined
                      ? confirm === u.id
                        ? `Confirm remove ${u.name}`
                        : `Remove ${u.name}`
                      : `Add ${u.name}`}
                  </button>
                </div>
              );
            })}
          {users.length === 1 && <p>Invite a teammate in Team settings first.</p>}
        </details>
      )}
      {me.role !== "viewer" && (
        <form
          className="notebook"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              await act({
                type: "room_send",
                post: { projectId, kind, text, recipients, ...(kind === "task" ? { taskId } : {}) },
              })
            ) {
              setText("");
              setBefore(undefined);
              setNotice("Sent to the selected recipients.");
            }
          }}
        >
          <fieldset>
            <legend>Recipients</legend>
            {memberIds
              .filter((id) => id !== me.userId)
              .map((id) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={recipients.includes(id)}
                    disabled={busy || (!recipients.includes(id) && recipients.length >= 8)}
                    onChange={(e) =>
                      setRecipients(
                        e.target.checked ? [...recipients, id] : recipients.filter((r) => r !== id),
                      )
                    }
                  />
                  {name(id)}
                </label>
              ))}
            {memberIds.length === 1 && <span className="muted">No other room members yet.</span>}
          </fieldset>
          <label>
            Share as{" "}
            <select value={kind} onChange={(e) => setKind(e.target.value as RoomSend["kind"])}>
              {["message", "note", "result", "task"].map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </label>
          {kind === "task" && (
            <label>
              Linked board task{" "}
              <select required value={taskId} onChange={(e) => setTask(e.target.value)}>
                <option value="">Choose a task</option>
                {tasks.map((t) => (
                  <option key={t.task.id} value={t.task.id}>
                    {t.task.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Message{" "}
            <textarea required maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <button
            className="button"
            type="submit"
            disabled={
              busy ||
              !text.trim() ||
              !recipients.length ||
              recipients.some((id) => !memberIds.includes(id)) ||
              (kind === "task" && !taskId)
            }
          >
            Send to recipients
          </button>
        </form>
      )}
      <p role="status">{notice}</p>
      {page.posts.length === 0 ? (
        <p className="muted">No messages on this page.</p>
      ) : (
        <ul className="repo-entries">
          {page.posts.map((p) => (
            <li key={p.seq}>
              <span>{p.kind}</span>
              <div>
                <strong>
                  {name(p.sender)} → {p.recipients.map(name).join(", ") || "Removed recipients"}
                </strong>
                <p>{p.text}</p>
                <small>{new Date(p.at).toLocaleString()}</small>
                {p.taskId && tasks.some((t) => t.task.id === p.taskId) && (
                  <button
                    type="button"
                    className="button button-secondary"
                    onClick={() => p.taskId && open({ page: "task", taskId: p.taskId })}
                  >
                    Open linked task
                  </button>
                )}
                {p.sender === me.userId && me.role !== "viewer" && (
                  <button
                    type="button"
                    disabled={busy}
                    className="button button-secondary"
                    onClick={() => {
                      const key = `post:${p.seq}`;
                      if (confirm !== key) setConfirm(key);
                      else void act({ type: "room_retract", projectId, seq: p.seq });
                    }}
                  >
                    {confirm === `post:${p.seq}` ? "Confirm withdrawal" : "Withdraw"}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="repo-controls">
        {before !== undefined && (
          <button type="button" onClick={() => setBefore(undefined)}>
            Newest messages
          </button>
        )}
        {page.more && (
          <button type="button" onClick={() => setBefore(page.posts.at(-1)?.seq)}>
            Older messages
          </button>
        )}
      </div>
    </div>
  );
}
