import type { EngineId } from "@cockpit/protocol";
import { useEffect, useRef, useState } from "react";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

/** Start a run: pick a project and an engine, write the prompt. Ctrl+Enter starts it. */
export function NewRunDialog({ projectId, onClose }: { projectId?: string; onClose: () => void }) {
  const { workspace, request } = useStore();
  const { go } = useNav();
  const projects = workspace?.projects ?? [];
  const engines = workspace?.engines ?? [];
  const [project, setProject] = useState(projectId ?? projects[0]?.id ?? "");
  const [engine, setEngine] = useState<EngineId>(engines.find((e) => e.ok)?.id ?? "claude");
  const [model, setModel] = useState("");
  const [prompt, setPrompt] = useState("");
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const start = useAction(
    () =>
      request({
        type: "run_start",
        projectId: project,
        engine,
        prompt: prompt.trim(),
        model: model.trim() || undefined,
      }),
    (ack) => {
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
  const canStart = Boolean(project && prompt.trim() && selectedEngine?.ok && !start.busy);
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
                      onChange={() => setEngine(e.id)}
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
