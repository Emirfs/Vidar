import { Notebook } from "@cockpit/protocol";
import { useEffect, useRef, useState } from "react";
import { SERVICE_URL } from "./pwa.ts";
import { useStore } from "./store.tsx";

export function NotebookPage({ paneId }: { paneId: string }) {
  const { workspace } = useStore();
  if (!workspace) return <p role="status">Waiting for the service…</p>;
  const { userId, role } = workspace.team.me;
  const key = JSON.stringify(["cockpit.notebook", new URL(SERVICE_URL).origin, userId, paneId]);
  return <Editor key={key} draftKey={key} readOnly={role === "viewer"} />;
}

function Editor({ draftKey, readOnly }: { draftKey: string; readOnly: boolean }) {
  const { request } = useStore();
  const [base, setBase] = useState<Notebook>();
  const [conflict, setConflict] = useState<Notebook>();
  const [text, setText] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reload` is a refresh trigger; a change means read again.
  useEffect(() => {
    let active = true;
    void request({ type: "notebook_read" }).then((ack) => {
      if (!active) return;
      const latest = ack.notebook;
      if (!ack.ok || !latest) {
        setNotice(ack.error ?? "Could not load notebook.");
        return;
      }
      setBase(latest);
      setText(latest.text);
      setNotice("");
      try {
        const stored = sessionStorage.getItem(draftKey);
        if (!stored || readOnly) return;
        const draft = Notebook.safeParse(JSON.parse(stored));
        if (!draft.success || draft.data.text === latest.text) {
          sessionStorage.removeItem(draftKey);
          return;
        }
        setText(draft.data.text);
        if (draft.data.revision !== latest.revision) {
          setBase({ text: latest.text, revision: draft.data.revision });
          setConflict(latest);
        }
        setNotice("Recovered an unsaved draft from this tab.");
      } catch {
        setNotice("Tab recovery storage is unavailable.");
      }
    });
    return () => {
      active = false;
    };
  }, [request, draftKey, readOnly, reload]);
  function remember(value: string, revision: number) {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ revision, text: value }));
    } catch {
      setNotice("Draft recovery is unavailable. Save or export before leaving.");
    }
  }
  async function save() {
    if (!base || conflict || saving || readOnly) return;
    setSaving(true);
    const ack = await request({ type: "notebook_save", revision: base.revision, text });
    setSaving(false);
    if (!ack.ok || !ack.notebook) {
      setNotice(ack.error ?? "Save failed. Your draft is still here.");
      return;
    }
    if (ack.notebookConflict && ack.notebook.text !== text) {
      setConflict(ack.notebook);
      return;
    }
    setBase(ack.notebook);
    setNotice("");
    try {
      sessionStorage.removeItem(draftKey);
    } catch {
      /* The service copy is committed. */
    }
  }
  function find() {
    const field = editor.current;
    if (!field || !query) return;
    let at = text.indexOf(query, field.selectionEnd);
    if (at < 0) at = text.indexOf(query);
    if (at < 0) {
      setFound("No matches.");
      return;
    }
    field.focus();
    field.setSelectionRange(at, at + query.length);
    setFound(`Match at character ${at + 1}.`);
  }
  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "notebook.md";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section className="panel notebook" aria-label="Private notebook">
      <h2 className="panel-title">Private notebook</h2>
      <p className="muted">
        Only your account can open this notebook. Notes are not sent to agents or teammates.
      </p>
      {!base ? (
        <>
          <p role="status">{notice || "Loading notebook…"}</p>
          {notice && (
            <button type="button" onClick={() => setReload(reload + 1)}>
              Retry
            </button>
          )}
        </>
      ) : (
        <>
          <form
            className="repo-controls"
            onSubmit={(e) => {
              e.preventDefault();
              find();
            }}
          >
            <label>
              Find text{" "}
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setFound("");
                }}
              />
            </label>
            <button type="submit" className="button button-secondary" disabled={!query}>
              Find next
            </button>
            <span role="status">{found}</span>
          </form>
          <label>
            Notebook text
            <textarea
              ref={editor}
              readOnly={readOnly || saving}
              maxLength={100_000}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                remember(e.target.value, base.revision);
              }}
            />
          </label>
          {conflict && (
            <div>
              <p role="alert">A newer revision was saved elsewhere. Compare it before saving your draft.</p>
              <label>
                Saved version
                <textarea readOnly value={conflict.text} />
              </label>
              <button
                type="button"
                className="button button-secondary"
                onClick={() => {
                  setBase(conflict);
                  remember(text, conflict.revision);
                  setConflict(undefined);
                  setNotice("Edit your draft, then save the merged version.");
                }}
              >
                Use this revision as merge base
              </button>
            </div>
          )}
          <div className="repo-controls">
            <button
              type="button"
              className="button"
              disabled={readOnly || saving || !!conflict || text === base.text}
              onClick={() => void save()}
            >
              Save notebook
            </button>
            <button type="button" className="button button-secondary" onClick={download}>
              Export Markdown
            </button>
            <span role="status">
              {saving
                ? "Saving…"
                : conflict
                  ? "Conflict"
                  : text !== base.text
                    ? "Unsaved changes"
                    : `Saved · revision ${base.revision}`}
            </span>
          </div>
          {notice && <p role="status">{notice}</p>}
        </>
      )}
    </section>
  );
}
