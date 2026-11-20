import type { EngineId } from "@cockpit/protocol";
import { useEffect, useId, useRef, useState } from "react";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

/** The last model the user ran cockpit's engine with, offered first next time. */
const LAST_MODEL_KEY = "cockpit.lastModel";

/** Start a run: pick a project and an engine, write the prompt. Ctrl+Enter starts it. */
export function NewRunDialog({ projectId, onClose }: { projectId?: string; onClose: () => void }) {
  const { workspace, models, request } = useStore();
  const { go, addAccount } = useNav();
  const projects = workspace?.projects ?? [];
  const engines = workspace?.engines ?? [];
  const accounts = workspace?.accounts ?? [];
  const [project, setProject] = useState(projectId ?? projects[0]?.id ?? "");
  const [engine, setEngine] = useState<EngineId>(
    models.length > 0 ? "cockpit" : (engines.find((e) => e.ok && e.id !== "cockpit")?.id ?? "claude"),
  );
  const [model, setModel] = useState(() => {
    const last = localStorage.getItem(LAST_MODEL_KEY);
    return last && models.some((m) => m.ref === last) ? last : "";
  });
  const [accountId, setAccountId] = useState("");
  const [prompt, setPrompt] = useState("");
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const modelListId = useId();

  const cockpit = engine === "cockpit";
  const chosenModel = models.find((m) => m.ref === model.trim());
  const modelAccounts = chosenModel ? accounts.filter((a) => a.provider === chosenModel.provider) : [];
  const rotation = workspace?.providers.find((p) => p.id === chosenModel?.provider)?.rotation;

  const start = useAction(
    () =>
      request({
        type: "run_start",
        projectId: project,
        engine,
        prompt: prompt.trim(),
        model: model.trim() || undefined,
        accountId: cockpit && accountId ? accountId : undefined,
      }),
    (ack) => {
      if (cockpit) localStorage.setItem(LAST_MODEL_KEY, model.trim());
      onClose();
      if (ack.createdId) go({ page: "run", runId: ack.createdId });
    },
  );

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    promptRef.current?.focus();
    return () => previous?.focus();
  }, []);

  const selectedEngine = engines.find((e) => e.id === engine);
  const canStart = Boolean(
    project && prompt.trim() && selectedEngine?.ok && !start.busy && (!cockpit || chosenModel),
  );
  const submit = () => {
    if (canStart) void start.trigger();
  };

  return (
    <div className="palette-layer">
      <button
        type="button"
        className="palette-backdrop"
        aria-label="Close new run"
        tabIndex={-1}
        onClick={onClose}
      />
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-run-title"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            submit();
          }
        }}
      >
        <h2 id="new-run-title" className="dialog-title">
          New run
        </h2>

        {projects.length === 0 ? (
          <div className="empty">
            <strong>Add a project first.</strong>
            <span className="muted">A run works inside one project folder.</span>
            <div>
              <button
                type="button"
                className="button button-primary"
                onClick={() => {
                  onClose();
                  go({ page: "projects" });
                }}
              >
                Go to projects
              </button>
            </div>
          </div>
        ) : (
          <>
            <label className="field">
              <span className="field-label">Project</span>
              <select value={project} onChange={(event) => setProject(event.target.value)}>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>

            <fieldset className="field">
              <legend className="field-label">Engine</legend>
              <div className="segmented">
                {engines.map((e) => (
                  <label key={e.id} className="segment" data-disabled={!e.ok || undefined} title={e.reason}>
                    <input
                      type="radio"
                      name="engine"
                      value={e.id}
                      checked={engine === e.id}
                      disabled={!e.ok}
                      onChange={() => {
                        setEngine(e.id);
                        setModel("");
                        setAccountId("");
                      }}
                    />
                    {e.label}
                  </label>
                ))}
              </div>
              {selectedEngine && !selectedEngine.ok && (
                <span className="inline-error">
                  {selectedEngine.reason ?? "This engine is not available."}
                </span>
              )}
            </fieldset>

            {cockpit ? (
              models.length === 0 ? (
                <div className="empty">
                  <strong>No model accounts yet.</strong>
                  <span className="muted">
                    cockpit's own agent needs an API key, a subscription login or a local server.
                  </span>
                  <div>
                    <button
                      type="button"
                      className="button button-primary"
                      onClick={() => {
                        onClose();
                        addAccount();
                      }}
                    >
                      Add account
                    </button>
                  </div>
                </div>
              ) : (
                <div className="field-row">
                  <label className="field">
                    <span className="field-label">Model</span>
                    <input
                      value={model}
                      list={modelListId}
                      placeholder="Type to search, e.g. anthropic/claude"
                      onChange={(event) => {
                        setModel(event.target.value);
                        setAccountId("");
                      }}
                    />
                    <datalist id={modelListId}>
                      {models.map((m) => (
                        <option key={m.ref} value={m.ref}>
                          {m.name}
                        </option>
                      ))}
                    </datalist>
                    {model.trim() && !chosenModel && (
                      <span className="inline-error">Pick a model from the list.</span>
                    )}
                  </label>
                  <label className="field">
                    <span className="field-label">Account</span>
                    <select
                      value={accountId}
                      disabled={!chosenModel}
                      onChange={(event) => setAccountId(event.target.value)}
                    >
                      <option value="">
                        Automatic ({rotation === "spread" ? "spread evenly" : "next one on limit"})
                      </option>
                      {modelAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )
            ) : (
              <label className="field">
                <span className="field-label">Model</span>
                <input
                  value={model}
                  placeholder={
                    engine === "claude"
                      ? "Default (e.g. sonnet, opus, haiku)"
                      : "Default (omp's configured model)"
                  }
                  onChange={(event) => setModel(event.target.value)}
                />
              </label>
            )}

            <label className="field">
              <span className="field-label">Prompt</span>
              <textarea
                ref={promptRef}
                value={prompt}
                rows={6}
                placeholder="What should the agent do?"
                onChange={(event) => setPrompt(event.target.value)}
              />
            </label>
          </>
        )}

        <div className="dialog-actions">
          {start.error && (
            <span className="inline-error" role="alert">
              {start.error}
            </span>
          )}
          <button type="button" className="button button-secondary" onClick={onClose}>
            Cancel
          </button>
          {projects.length > 0 && (
            <button type="submit" className="button button-primary" disabled={!canStart}>
              {start.busy ? "Starting…" : "Start run"}
              <kbd className="kbd-on-primary">Ctrl ↵</kbd>
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
