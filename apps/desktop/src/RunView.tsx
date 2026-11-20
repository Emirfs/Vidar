import type { RunEvent, RunSummary, StoredRunEvent } from "@cockpit/protocol";
import { useEffect, useRef, useState } from "react";
import { useNav } from "./nav.tsx";
import { ApprovalButtons } from "./RunsPage.tsx";
import { useStore } from "./store.tsx";
import {
  ENGINE_LABEL,
  formatCost,
  formatTokens,
  isLive,
  projectName,
  StatusMark,
  StatusPill,
  useAction,
  useNow,
} from "./ui.tsx";

type Of<K extends RunEvent["kind"]> = Extract<RunEvent, { kind: K }>;

function toolInputLine(input: unknown): string {
  if (input && typeof input === "object") {
    for (const key of ["command", "file_path", "path", "pattern", "url", "query"]) {
      if (key in input) {
        const value = (input as Record<string, unknown>)[key];
        if (typeof value === "string") return value;
      }
    }
  }
  return JSON.stringify(input) ?? "";
}

function ToolCall({ call, result }: { call: Of<"tool_call">; result?: Of<"tool_result"> }) {
  return (
    <details className="tool">
      <summary>
        <span className="tool-name">{call.name}</span>
        <code className="tool-input">{toolInputLine(call.input)}</code>
        <span className="tool-state" data-ok={result ? result.ok : undefined}>
          {result ? (result.ok ? "done" : "failed") : "running"}
        </span>
      </summary>
      <pre className="tool-output">{result?.output || "No output yet."}</pre>
    </details>
  );
}

function ApprovalCard({
  run,
  approval,
  resolution,
}: {
  run: RunSummary;
  approval: Of<"approval">;
  resolution?: Of<"approval_resolved">;
}) {
  const pending = run.pendingApprovals.find((p) => p.approvalId === approval.approvalId);
  return (
    <div className="approval-card" data-pending={pending ? "true" : undefined}>
      <div className="approval-head">
        <strong>{pending ? "Allow this?" : "Approval"}</strong>
        <span className="muted">{approval.tool}</span>
      </div>
      <pre className="approval-summary">{approval.summary}</pre>
      {pending ? (
        <ApprovalButtons runId={run.id} approval={pending} />
      ) : (
        <span className="muted">
          {resolution ? (resolution.allowed ? "Allowed" : "Denied") : "Not answered before the run ended"}
        </span>
      )}
    </div>
  );
}

function Timeline({ run, events }: { run: RunSummary; events: readonly StoredRunEvent[] }) {
  const results = new Map<string, Of<"tool_result">>();
  const resolutions = new Map<string, Of<"approval_resolved">>();
  for (const { event } of events) {
    if (event.kind === "tool_result") results.set(event.callId, event);
    if (event.kind === "approval_resolved") resolutions.set(event.approvalId, event);
  }
  // The first model event names what the run uses; later ones are switches (fallback, account limit).
  const firstModelSeq = events.find((e) => e.event.kind === "model")?.seq;

  return (
    <ol className="timeline">
      {events.map(({ seq, event }) => {
        switch (event.kind) {
          case "message":
            return (
              <li key={seq} className={`msg msg-${event.role}`}>
                <div className="msg-who">{event.role === "user" ? "You" : "Agent"}</div>
                <div className="msg-text">{event.text}</div>
              </li>
            );
          case "tool_call":
            return (
              <li key={seq}>
                <ToolCall call={event} result={results.get(event.callId)} />
              </li>
            );
          case "approval":
            return (
              <li key={seq}>
                <ApprovalCard run={run} approval={event} resolution={resolutions.get(event.approvalId)} />
              </li>
            );
          case "error":
            return (
              <li key={seq} className="timeline-error" role="alert">
                {event.message}
              </li>
            );
          case "model":
            return event.reason ? (
              <li key={seq} className="timeline-note">
                {seq === firstModelSeq ? "Using" : "Switched to"} {event.model} · {event.reason}
              </li>
            ) : null;
          case "status":
            return event.detail && ["failed", "interrupted", "cancelled"].includes(event.status) ? (
              <li key={seq} className="timeline-note">
                {event.detail}
              </li>
            ) : null;
          default:
            return null;
        }
      })}
    </ol>
  );
}

function Composer({ run }: { run: RunSummary }) {
  const { request } = useStore();
  const [text, setText] = useState("");
  const send = useAction(
    () => request({ type: "run_send", runId: run.id, text: text.trim() }),
    () => setText(""),
  );
  const ready = run.status === "idle";
  const submit = () => {
    if (ready && text.trim() && !send.busy) void send.trigger();
  };
  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <textarea
        value={text}
        rows={2}
        placeholder={
          ready ? "Reply to the agent (Ctrl+Enter to send)" : "You can reply when the agent finishes its turn"
        }
        aria-label="Reply"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <div className="composer-actions">
        {send.error && (
          <span className="inline-error" role="alert">
            {send.error}
          </span>
        )}
        <button
          type="submit"
          className="button button-primary"
          disabled={!ready || !text.trim() || send.busy}
        >
          Send
        </button>
      </div>
    </form>
  );
}

function RawDrawer({ runId, onClose }: { runId: string; onClose: () => void }) {
  const { raw, request } = useStore();
  const lines = raw.get(runId) ?? [];
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void request({ type: "raw_watch", runId, on: true });
    return () => void request({ type: "raw_watch", runId, on: false });
  }, [runId, request]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on every new line.
  useEffect(() => {
    // Recent Chromium returns a Promise from scrollIntoView; an effect must return nothing or a cleanup.
    end.current?.scrollIntoView({ block: "end" });
  }, [lines.length]);
  return (
    <aside className="raw-drawer" aria-label="Raw engine output">
      <div className="raw-head">
        <strong>Raw engine output</strong>
        <span className="muted">Live from now on, not stored</span>
        <button type="button" className="button button-secondary button-small" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="raw-body">
        {lines.length === 0 ? (
          <p className="muted">Waiting for the next frame from the engine…</p>
        ) : (
          lines.map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines are append-only.
            <div key={index} className="raw-line">
              {line}
            </div>
          ))
        )}
        <div ref={end} />
      </div>
    </aside>
  );
}

/**
 * Shows that a busy run is alive and how long it has been since its last event, so a slow model
 * (a local one on the CPU can take minutes) does not look like a hang.
 */
function WorkingLine({
  since,
  rawOpen,
  onOpenRaw,
}: {
  since: string;
  rawOpen: boolean;
  onOpenRaw: () => void;
}) {
  const now = useNow(1000);
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  const elapsed = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return (
    <p className="working-line" aria-live="off">
      <StatusMark status="working" />
      Working · {elapsed} since the last step
      {!rawOpen && (
        <button type="button" className="link-button" onClick={onOpenRaw}>
          Watch it write
        </button>
      )}
    </p>
  );
}

export function RunView({
  runId,
  rawOpen,
  onToggleRaw,
}: {
  runId: string;
  rawOpen: boolean;
  onToggleRaw: () => void;
}) {
  const { workspace, events, openRun, request } = useStore();
  const { go } = useNav();
  const run = workspace?.runs.find((r) => r.id === runId);
  const runEvents = events.get(runId);
  const stop = useAction(() => request({ type: "run_stop", runId }));
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    openRun(runId);
  }, [runId, openRun]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow new events.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [runEvents?.length]);

  if (!run) {
    return (
      <div className="canvas-inner">
        <h1>Run not found</h1>
        <p className="title-line">It may be older than the 50 runs the service lists.</p>
        <div>
          <button type="button" className="button button-secondary" onClick={() => go({ page: "runs" })}>
            Back to runs
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={rawOpen ? "run-layout with-raw" : "run-layout"}>
      <div className="canvas-inner run-main">
        <div className="title-row">
          <div className="run-heading">
            <button type="button" className="link-button" onClick={() => go({ page: "runs" })}>
              ← Runs
            </button>
            <h1 className="run-h1">{run.title}</h1>
            <p className="title-line">
              {projectName(workspace?.projects ?? [], run.projectId)} · {ENGINE_LABEL[run.engine]}
              {run.model ? ` · ${run.model}` : ""} · {formatTokens(run.inputTokens + run.outputTokens)} tokens
              · {formatCost(run)}
            </p>
          </div>
          <div className="title-actions">
            <StatusPill status={run.status} />
            <button
              type="button"
              className="button button-secondary"
              aria-pressed={rawOpen}
              onClick={onToggleRaw}
            >
              {rawOpen ? "Hide raw" : "Raw output"}
            </button>
            {isLive(run) && (
              <button
                type="button"
                className="button button-secondary"
                disabled={stop.busy}
                onClick={() => stop.trigger()}
              >
                {run.status === "idle" ? "Finish run" : "Stop"}
              </button>
            )}
          </div>
        </div>
        {stop.error && (
          <p className="inline-error" role="alert">
            {stop.error}
          </p>
        )}
        {runEvents ? <Timeline run={run} events={runEvents} /> : <p className="muted">Loading the run…</p>}
        {(run.status === "working" || run.status === "starting") && runEvents && (
          <WorkingLine
            since={runEvents.at(-1)?.at ?? run.updatedAt}
            rawOpen={rawOpen}
            onOpenRaw={onToggleRaw}
          />
        )}
        <div ref={bottom} />
        {isLive(run) && <Composer run={run} />}
      </div>
      {rawOpen && <RawDrawer runId={runId} onClose={onToggleRaw} />}
    </div>
  );
}
