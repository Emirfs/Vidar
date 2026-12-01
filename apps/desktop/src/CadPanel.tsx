/**
 * The CAD pane (ADR 0023): one design in SolidCraft's editor, framed from the service (`/cad/host`). The
 * editor is the design's live session: it loads the latest revision, every hand edit is saved back as the
 * next revision a moment after the design stops changing, and the agent's calls (`cad_call`) run here too,
 * so the user watches each step: SolidCraft's agent cursor glides to every command, and the Steps strip
 * lists them as they happen. Loads, saves and the agent's calls take turns (`exclusive`).
 */
import {
  type CadCall,
  type CadView,
  type DesignDetail,
  type DesignSummary,
  designFacts,
  type RunEvent,
} from "@cockpit/protocol";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { serviceHttp } from "./Artifacts.tsx";
import { CommentLayer, CommentList, useDesignComments } from "./CadComments.tsx";
import { CadBridge } from "./cadBridge.ts";
import { msg, t } from "./i18n.tsx";
import { CubeIcon } from "./icons.tsx";
import { leaves, sameView } from "./layout.ts";
import { useNav } from "./nav.tsx";
import { BoardPane } from "./PcbPanel.tsx";
import { useStore } from "./store.tsx";
import { timeAgo } from "./ui.tsx";

/** How often the pane asks the editor whether the design changed. */
const WATCH_MS = 700;
/** How long the design must stay still before a hand edit is saved. */
const SETTLE_MS = 1_200;

type SaveState = "loading" | "saved" | "changed" | "saving" | "conflict" | "failed";

const SAVE_LABEL: Record<SaveState, string> = {
  loading: msg("Opening…"),
  saved: msg("Saved"),
  changed: msg("Changed"),
  saving: msg("Saving…"),
  conflict: msg("Changed somewhere else"),
  failed: msg("Not saved"),
};

/** One of the agent's calls, as the Steps strip shows it. */
export interface AgentStep {
  id: string;
  label: string;
  state: "running" | "done" | "failed";
  at: number;
  detail?: string;
}

/** What the Steps strip says for a call; nothing for the command list it reads once. */
export function stepLabel(call: CadCall): string | undefined {
  const step = call.summary?.trim();
  switch (call.op) {
    case "execute":
      return step && step !== call.command ? `${step} · ${call.command}` : (call.command ?? t("Command"));
    case "request": {
      if (call.method === "engine.batch") {
        const count = Array.isArray((call.params as { commands?: unknown[] } | undefined)?.commands)
          ? (call.params as { commands: unknown[] }).commands.length
          : 0;
        return `${step ?? t("Batch")} · ${t("{count} commands", { count })}`;
      }
      if (call.method === "ui.view") return t("Turned the view");
      if (call.method === "document.inspect") return t("Read the design");
      if (call.method === "engine.describe") return undefined;
      return step ?? call.method;
    }
    case "capture":
      return t("Looked at the model");
    case "save":
      return undefined;
    case "commands":
      return undefined;
  }
}

/**
 * A design that comes in keeps no camera: the view is fitted to it, again as SolidCraft finishes drawing
 * its bodies (they are tessellated a moment after the import, and a fit before that frames nothing).
 */
async function frameWhenDrawn(cad: CadBridge): Promise<void> {
  for (const wait of [0, 400, 1_200, 2_500]) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    await cad.request("ui.view", { view: "fit", animate: false }).catch(() => undefined);
  }
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

/** The formats a design is exported to, as the Export menu offers them (phase 5). */
const EXPORT_CHOICES = [
  ["step", "STEP (.step)"],
  ["stl", "STL (.stl)"],
  ["3mf", "3MF (.3mf)"],
  ["iges", "IGES (.igs)"],
  ["obj", "OBJ (.obj)"],
  ["glb", "glTF (.glb)"],
  ["json", "SolidCraft (.json)"],
] as const;

/** Exports the design as a file on this computer and says where it went. */
function ExportMenu({ designId, disabled }: { designId: string; disabled: boolean }) {
  const { request, workspace } = useStore();
  const [state, setState] = useState<{ busy?: boolean; path?: string; error?: string }>({});
  const firstTime = workspace?.cad.cli !== "ready";
  return (
    <>
      <select
        className="cad-export"
        aria-label={t("Export")}
        value=""
        disabled={disabled || state.busy}
        title={
          firstTime ? t("The first export downloads SolidCraft's command-line program (100 MB).") : undefined
        }
        onChange={(event) => {
          const format = event.target.value as (typeof EXPORT_CHOICES)[number][0];
          if (!format) return;
          setState({ busy: true });
          void request({ type: "design_export", designId, format }).then((ack) =>
            setState(
              ack.ok && ack.createdId
                ? { path: ack.createdId }
                : { error: ack.error ?? t("The design could not be exported.") },
            ),
          );
        }}
      >
        <option value="">{state.busy ? t("Exporting…") : t("Export")}</option>
        {EXPORT_CHOICES.map(([format, label]) => (
          <option key={format} value={format}>
            {label}
          </option>
        ))}
      </select>
      {state.path && (
        <button
          type="button"
          className="cad-export-note muted"
          title={t("Copy the path")}
          onClick={() => void navigator.clipboard.writeText(state.path ?? "")}
        >
          {t("Saved to {path}", { path: state.path })}
        </button>
      )}
      {state.error && <span className="inline-error cad-export-note">{state.error}</span>}
    </>
  );
}
const message = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));

/** SolidCraft is downloaded once, on the first design opened. */
function CadInstall({ cad }: { cad: CadView }) {
  const { request } = useStore();
  const [error, setError] = useState<string>();
  const start = () => {
    setError(undefined);
    void request({ type: "cad_prepare" }).then((ack) => {
      if (!ack.ok) setError(ack.error ?? t("The download could not start."));
    });
  };
  const busy = cad.state === "downloading" || cad.state === "unpacking";
  return (
    <div className="cad-install">
      <h2 className="cad-install-title">SolidCraft {cad.version}</h2>
      <p className="muted">
        {t(
          "The CAD pane runs SolidCraft, an open-source parametric CAD (MIT or Apache-2.0). It is downloaded once from its GitHub release ({size}), checked against its published checksum and kept on this computer.",
          { size: megabytes(cad.downloadBytes) },
        )}
      </p>
      {cad.state === "downloading" && (
        <progress max={1} value={cad.progress ?? undefined} aria-label={t("Downloading SolidCraft")} />
      )}
      {cad.state === "unpacking" && <p className="muted">{t("Checking and unpacking…")}</p>}
      {cad.state === "failed" && <p className="inline-error">{cad.error ?? t("The download failed.")}</p>}
      {error && <p className="inline-error">{error}</p>}
      {!busy && (
        <button type="button" className="button button-primary" onClick={start}>
          {cad.state === "failed"
            ? t("Try again")
            : t("Download SolidCraft ({size})", { size: megabytes(cad.downloadBytes) })}
        </button>
      )}
    </div>
  );
}

export function HistoryList({
  design,
  onRestore,
}: {
  design: DesignDetail | undefined;
  onRestore: (revision: number) => void;
}) {
  if (!design) return null;
  if (design.revisions.length === 0)
    return <p className="muted cad-history-empty">{t("Nothing saved yet.")}</p>;
  return (
    <ol className="cad-history">
      {design.revisions.map((r) => (
        <li key={r.revision} className="cad-history-item">
          <div className="cad-history-text">
            <strong>{t("Revision {n}", { n: r.revision })}</strong>
            <span className="muted">
              {r.summary} · {r.authorName}
              {r.source === "agent" ? ` ${t("(agent)")}` : ""} · {timeAgo(r.at)}
            </span>
          </div>
          {r.revision !== design.revision && (
            <button type="button" className="button button-secondary" onClick={() => onRestore(r.revision)}>
              {t("Go back to this")}
            </button>
          )}
        </li>
      ))}
    </ol>
  );
}

export function StepsStrip({
  steps,
  open,
  onToggle,
}: {
  steps: AgentStep[];
  open: boolean;
  onToggle: () => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  // The newest step stays in sight while the agent works.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when a step is added or changes.
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [steps, open]);
  if (steps.length === 0) return null;
  const running = steps.some((step) => step.state === "running");
  return (
    <section className="cad-steps" aria-label={t("The agent's steps")}>
      <button type="button" className="cad-steps-head" aria-expanded={open} onClick={onToggle}>
        <span className={running ? "cad-steps-live" : undefined}>
          {running ? t("Agent working") : t("Agent's steps")}
        </span>
        <span className="muted">{steps.length}</span>
      </button>
      {open && (
        <ol ref={list} className="cad-steps-list">
          {steps.map((step) => (
            <li key={step.id} className="cad-step" data-state={step.state} title={step.detail}>
              <span className="cad-step-mark" aria-hidden="true" />
              <span className="cad-step-label">{step.label}</span>
              {step.detail && <span className="cad-step-detail">{step.detail}</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** The editor and its live session. */
function CadEditor({ summary, extra }: { summary: DesignSummary; extra?: ReactNode }) {
  const { request, workspace, onCadCall } = useStore();
  const frame = useRef<HTMLIFrameElement>(null);
  const bridge = useRef<CadBridge>(undefined);
  const [hostReady, setHostReady] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("loading");
  const [error, setError] = useState<string>();
  const [detail, setDetail] = useState<DesignDetail>();
  /** What the side of the pane shows: the revisions, the comments, or nothing. */
  const [side, setSide] = useState<"history" | "comments">();
  const historyOpen = side === "history";
  /** Comment mode: a click on the model pins a comment there. */
  const [pinning, setPinning] = useState(false);
  const [selectedComment, setSelectedComment] = useState<string>();
  const { comments } = useDesignComments(summary);
  const [name, setName] = useState(summary.name);
  /** The editor holds the design: from here on it can be saved and the agent may work in it. */
  const [loaded, setLoaded] = useState(false);
  const [steps, setSteps] = useState<AgentStep[]>([]);
  const [stepsOpen, setStepsOpen] = useState(true);
  /** The service revision the editor holds, the JSON saved last, and the editor's own revision then. */
  const session = useRef({ base: -1, text: "", editorRevision: -1, busy: false, changedAt: 0 });
  const origin = serviceHttp();
  const designId = summary.id;
  const mine = summary.ownerUserId === workspace?.team.me.userId;
  const viewer = workspace?.team.me.role === "viewer";

  useEffect(() => setName(summary.name), [summary.name]);

  // One bridge per frame; it lives as long as the pane shows this design.
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const created = new CadBridge(element, origin, (state) => setHostReady(state === "ready"));
    bridge.current = created;
    return () => {
      created.dispose();
      bridge.current = undefined;
    };
  }, [origin]);

  /** One thing at a time in the editor: loads, saves and the agent's calls wait for each other. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const exclusive = useCallback(<T,>(job: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(job, job);
    queue.current = next.catch(() => undefined);
    return next;
  }, []);

  /** Puts the service's latest revision into the editor. */
  const load = useCallback(
    () =>
      exclusive(async () => {
        const cad = bridge.current;
        const s = session.current;
        if (!cad?.ready) return;
        s.busy = true;
        setSaveState("loading");
        try {
          const ack = await request({ type: "design_read", designId });
          if (!ack.ok || !ack.design) throw new Error(ack.error ?? t("The design could not be read."));
          const design = ack.design;
          // A new design opens on the editor's own empty design.
          if (design.text) {
            await cad.request("document.import", { text: design.text, name: design.name });
            void frameWhenDrawn(cad);
          }
          const now = await cad.request<{ revision: number }>("document.revision");
          session.current = {
            base: design.revision,
            text: design.text ?? "",
            editorRevision: now.revision,
            busy: false,
            changedAt: 0,
          };
          setDetail(design);
          setError(undefined);
          setSaveState("saved");
          setLoaded(true);
        } catch (failure) {
          s.busy = false;
          setError(message(failure));
          setSaveState("failed");
        }
      }),
    [designId, exclusive, request],
  );

  useEffect(() => {
    if (hostReady) void load();
  }, [hostReady, load]);

  /** Makes what the editor holds the next revision; `saved` is false when nothing changed. */
  const persist = useCallback(
    async (source: "user" | "agent", summaryText?: string): Promise<{ saved: boolean; revision: number }> => {
      const cad = bridge.current;
      const s = session.current;
      if (!cad?.ready || s.base < 0) throw new Error(t("The design is not open yet."));
      setSaveState("saving");
      try {
        const kept = await cad.request<{ revision: number; text: string }>("document.export");
        let saved = false;
        if (kept.text !== s.text) {
          // What this state measures is kept with it, so the design can be found by its sizes later.
          const inspect = await cad
            .request("document.inspect", { measure: true, timeline: "summary" })
            .catch(() => undefined);
          const ack = await request({
            type: "design_save",
            designId,
            baseRevision: s.base,
            text: kept.text,
            source,
            ...(summaryText ? { summary: summaryText } : {}),
            ...(inspect ? { facts: designFacts(inspect) } : {}),
          });
          if (!ack.ok || !ack.design) throw new Error(ack.error ?? t("The design could not be saved."));
          setDetail(ack.design);
          if (ack.designConflict) {
            setSaveState("conflict");
            throw new Error(t("The design was changed somewhere else; load the newer revision first."));
          }
          s.base = ack.design.revision;
          s.text = kept.text;
          saved = true;
        }
        await cad.request("document.saved", { revision: kept.revision }).catch(() => undefined);
        s.editorRevision = kept.revision;
        s.changedAt = 0;
        setError(undefined);
        setSaveState("saved");
        return { saved, revision: s.base };
      } catch (failure) {
        setError(message(failure));
        setSaveState((state) => (state === "conflict" ? state : "failed"));
        throw failure;
      }
    },
    [designId, request],
  );

  /** A hand edit, saved once the design has been still for a moment. */
  const save = useCallback(
    () =>
      exclusive(async () => {
        const s = session.current;
        if (s.busy || s.changedAt === 0) return;
        s.busy = true;
        try {
          await persist("user");
        } catch {
          // The toolbar shows why.
        } finally {
          s.busy = false;
        }
      }),
    [exclusive, persist],
  );

  // Watches the editor: a hand edit is saved once the design has been still for a moment.
  useEffect(() => {
    if (!hostReady || viewer) return;
    const timer = window.setInterval(() => {
      const cad = bridge.current;
      const s = session.current;
      if (!cad?.ready || s.busy || s.base < 0) return;
      void cad
        .request<{ revision: number }>("document.revision")
        .then(({ revision }) => {
          if (s.busy) return;
          if (revision !== s.editorRevision) {
            s.editorRevision = revision;
            s.changedAt = Date.now();
            setSaveState((state) => (state === "conflict" ? state : "changed"));
          } else if (s.changedAt > 0 && Date.now() - s.changedAt >= SETTLE_MS) {
            void save();
          }
        })
        .catch(() => undefined);
    }, WATCH_MS);
    return () => window.clearInterval(timer);
  }, [hostReady, save, viewer]);

  // A revision saved elsewhere (another window, a restore) comes in when nothing here waits to be saved.
  useEffect(() => {
    const s = session.current;
    if (!hostReady || s.busy || s.base < 0 || summary.revision === s.base) return;
    if (s.changedAt > 0 || saveState === "changed") setSaveState("conflict");
    else void load();
  }, [hostReady, load, saveState, summary.revision]);

  // The agent's calls: this pane holds the design once it is loaded, and runs each call here, in turn.
  useEffect(() => {
    if (!loaded || viewer) return;
    void request({ type: "cad_attach", designId });
    // SolidCraft's agent cursor glides to every command the agent runs, so each step can be watched.
    void bridge.current
      ?.request("ui.agent_cursor", { show: true, speed: 2, follow_camera: false })
      .catch(() => undefined);
    const off = onCadCall(({ designId: target, callId, call }) => {
      if (target !== designId) return;
      const label = stepLabel(call);
      if (label)
        setSteps((list) => [...list.slice(-80), { id: callId, label, state: "running", at: Date.now() }]);
      const settle = (state: AgentStep["state"], detail?: string) => {
        if (!label) return;
        setSteps((list) =>
          list.map((step) => (step.id === callId ? { ...step, state, ...(detail ? { detail } : {}) } : step)),
        );
      };
      void exclusive(async () => {
        const s = session.current;
        const live = bridge.current;
        if (!live?.ready) throw new Error("SolidCraft is not ready in the CAD pane.");
        s.busy = true;
        try {
          // A hand edit not saved yet is saved as the user's before the agent works on top of it.
          if (s.changedAt > 0) await persist("user").catch(() => undefined);
          if (call.op === "save") return await persist("agent", call.summary);
          const result =
            call.op === "request"
              ? await live.request(call.method ?? "", call.params)
              : call.op === "execute"
                ? await live.call({ op: "execute", command: call.command ?? "", params: call.params })
                : call.op === "commands"
                  ? await live.call({ op: "commands" })
                  : await live.call({ op: "capture", ...(call.maxWidth ? { maxWidth: call.maxWidth } : {}) });
          // The agent saves its own change (`save`): the watcher must not take it for a hand edit.
          const now = await live.request<{ revision: number }>("document.revision");
          if (now.revision !== s.editorRevision) setSaveState("changed");
          s.editorRevision = now.revision;
          s.changedAt = 0;
          return result;
        } finally {
          s.busy = false;
        }
      }).then(
        (result) => {
          settle("done");
          void request({ type: "cad_result", callId, ok: true, result });
        },
        (failure: unknown) => {
          const text = message(failure);
          settle("failed", text);
          void request({ type: "cad_result", callId, ok: false, error: text.slice(0, 10_000) });
        },
      );
    });
    return () => {
      off();
      void request({ type: "cad_detach", designId });
    };
  }, [designId, exclusive, loaded, onCadCall, persist, request, viewer]);

  const restore = async (revision: number) => {
    const ack = await request({ type: "design_restore", designId, revision });
    if (!ack.ok) setError(ack.error ?? t("The revision could not be restored."));
    else setSide(undefined);
  };

  /** Shows a comment's thread and selects the face it is pinned to in the editor. */
  const selectComment = (commentId: string) => {
    setSelectedComment(commentId);
    setSide("comments");
    const anchor = comments.find((c) => c.id === commentId)?.anchor;
    if (anchor?.body !== undefined && anchor.face !== undefined)
      void bridge.current
        ?.call({
          op: "execute",
          command: "select.set",
          params: { items: [{ type: "face", body: anchor.body, index: anchor.face }] },
        })
        .catch(() => undefined);
  };

  const rename = () => {
    const next = name.trim();
    if (!next || next === summary.name) return setName(summary.name);
    void request({ type: "design_set", designId, name: next }).then((ack) => {
      if (!ack.ok) {
        setError(ack.error ?? t("The design could not be renamed."));
        setName(summary.name);
      }
    });
  };

  return (
    <div className="cad-pane">
      <header className="cad-toolbar">
        <input
          className="cad-name"
          aria-label={t("Design name")}
          value={name}
          disabled={viewer}
          onChange={(event) => setName(event.target.value)}
          onBlur={rename}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") setName(summary.name);
          }}
        />
        <span className={`cad-save cad-save-${saveState}`} title={error}>
          {t(SAVE_LABEL[saveState])}
          {summary.revision > 0 ? ` · ${t("revision {n}", { n: summary.revision })}` : ""}
        </span>
        {saveState === "conflict" && (
          <button
            type="button"
            className="button button-secondary"
            onClick={() => {
              session.current.changedAt = 0;
              void load();
            }}
          >
            {t("Load the newer revision")}
          </button>
        )}
        <span className="cad-spacer" />
        {workspace?.team.me.role === "owner" && (
          <ExportMenu designId={designId} disabled={summary.revision === 0} />
        )}
        {mine && (
          <label className="cad-share">
            <input
              type="checkbox"
              checked={summary.sharing === "team"}
              onChange={(event) =>
                void request({
                  type: "design_set",
                  designId,
                  sharing: event.target.checked ? "team" : "private",
                }).then((ack) => {
                  if (!ack.ok) setError(ack.error ?? t("Sharing could not be changed."));
                })
              }
            />
            {t("Shared with the team")}
          </label>
        )}
        {!viewer && (
          <button
            type="button"
            className={`button ${pinning ? "button-primary" : "button-secondary"}`}
            aria-pressed={pinning}
            title={t("Click on the model to pin a comment there")}
            disabled={!loaded}
            onClick={() => setPinning((on) => !on)}
          >
            {pinning ? t("Done commenting") : t("Comment")}
          </button>
        )}
        <button
          type="button"
          className="button button-secondary"
          aria-expanded={side === "comments"}
          onClick={() => setSide((open) => (open === "comments" ? undefined : "comments"))}
        >
          {t("Comments")}
          {summary.openComments > 0 ? ` (${summary.openComments})` : ""}
        </button>
        <button
          type="button"
          className="button button-secondary"
          aria-expanded={historyOpen}
          onClick={() => {
            setSide((open) => (open === "history" ? undefined : "history"));
            if (!historyOpen)
              void request({ type: "design_read", designId }).then((ack) => {
                if (ack.ok && ack.design) setDetail(ack.design);
              });
          }}
        >
          {t("History")}
        </button>
        {extra}
      </header>
      {error && saveState === "failed" && <p className="inline-error cad-error">{error}</p>}
      <div className="cad-body">
        <div className="cad-stage">
          <iframe
            ref={frame}
            className="cad-frame"
            title={t("CAD: {name}", { name: summary.name })}
            src={`${origin}/cad/host`}
            allow="clipboard-read; clipboard-write; fullscreen"
          />
          {!hostReady && <p className="cad-starting muted">{t("Starting SolidCraft…")}</p>}
          <StepsStrip steps={steps} open={stepsOpen} onToggle={() => setStepsOpen((open) => !open)} />
          <CommentLayer
            designId={designId}
            bridge={bridge}
            ready={loaded}
            comments={comments}
            pinning={pinning}
            selected={selectedComment}
            onSelect={selectComment}
            onPinned={() => setSide("comments")}
            revision={summary.revision}
          />
        </div>
        {historyOpen && (
          <aside className="cad-side" aria-label={t("Revisions")}>
            <HistoryList design={detail} onRestore={(revision) => void restore(revision)} />
          </aside>
        )}
        {side === "comments" && (
          <aside className="cad-side">
            <CommentList
              summary={summary}
              comments={comments}
              selected={selectedComment}
              onSelect={selectComment}
            />
          </aside>
        )}
      </div>
    </div>
  );
}

/** A design pane: the editor once SolidCraft is here, else its download. */
/** `extra`: buttons the place showing the pane adds to its toolbar (the chat's Hide and Enlarge). */
export function DesignPane({ designId, extra }: { designId: string; extra?: ReactNode }) {
  const { workspace } = useStore();
  const summary = workspace?.designs.find((d) => d.id === designId);
  if (!workspace) return <p className="muted cad-message">{t("Connecting…")}</p>;
  if (!summary)
    return <p className="muted cad-message">{t("This design was deleted, or it is not shared with you.")}</p>;
  // A circuit board opens in the board pane (ADR 0027), which needs no SolidCraft.
  if (summary.kind === "board") return <BoardPane key={summary.id} summary={summary} extra={extra} />;
  if (workspace.cad.state !== "ready") return <CadInstall cad={workspace.cad} />;
  // A new key per design: the editor holds one design's session.
  return <CadEditor key={summary.id} summary={summary} extra={extra} />;
}

type DesignEvent = Extract<RunEvent, { kind: "design" }>;

/** How a chat shows its drawing area: open or hidden, its share of the width, and whether it is enlarged. */
interface DrawingSide {
  open: boolean;
  /** The drawing's share of the chat's width, 0.25 to 0.85. */
  ratio: number;
  /** Enlarged: the drawing takes all but a narrow column for the conversation. */
  wide: boolean;
}

const DRAWING_KEY = "cockpit.drawing.";
/** The drawing leads: most of the width is the model, the conversation runs beside it. */
const DEFAULT_SIDE: DrawingSide = { open: true, ratio: 0.64, wide: false };
const MIN_RATIO = 0.25;
const MAX_RATIO = 0.85;

export const clampRatio = (ratio: number): number => Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));

function readSide(conversation: string): DrawingSide {
  try {
    const saved = JSON.parse(
      localStorage.getItem(DRAWING_KEY + conversation) ?? "null",
    ) as Partial<DrawingSide> | null;
    if (!saved) return DEFAULT_SIDE;
    return {
      open: saved.open !== false,
      ratio: clampRatio(typeof saved.ratio === "number" ? saved.ratio : DEFAULT_SIDE.ratio),
      wide: saved.wide === true,
    };
  } catch {
    return DEFAULT_SIDE;
  }
}

/** The chat's drawing side, kept per chat in this browser: coming back to the chat brings it back as it was. */
function useDrawingSide(conversation: string): [DrawingSide, (change: Partial<DrawingSide>) => void] {
  const [side, setSide] = useState(() => readSide(conversation));
  useEffect(() => setSide(readSide(conversation)), [conversation]);
  const change = useCallback(
    (next: Partial<DrawingSide>) =>
      setSide((current) => {
        const merged = { ...current, ...next };
        try {
          localStorage.setItem(DRAWING_KEY + conversation, JSON.stringify(merged));
        } catch {
          // Not remembered after a reload; the chat still shows it now.
        }
        return merged;
      }),
    [conversation],
  );
  return [side, change];
}

/**
 * A conversation that works on a design shows it beside the thread, inside the chat's own pane, so the
 * drawing is there every time the chat is: opening something else in a pane cannot lose it. The design is
 * the one the agent touched last. The drawing leads (about two thirds of the width); the divider resizes
 * it, Enlarge leaves the conversation a narrow column, Hide folds it away and the Design pane button on the
 * thread brings it back. A new design event opens it again. When another pane of the tab already shows the
 * design, that pane holds the live session and this one stays folded.
 */
export function ChatDrawing({
  conversation,
  events,
  loaded,
  children,
}: {
  /** `chat:<id>` or `run:<id>`: whose drawing side this is. */
  conversation: string;
  events: readonly RunEvent[];
  loaded: boolean;
  children: ReactNode;
}) {
  const { workspace } = useStore();
  const { view } = useNav();
  const designEvents = events.filter((event): event is DesignEvent => event.kind === "design");
  const latest = designEvents.at(-1);
  const [side, change] = useDrawingSide(conversation);
  const split = useRef<HTMLDivElement>(null);
  const seen = useRef<number | undefined>(undefined);

  // The agent starting on a design (again) opens the drawing; events already there when the chat loaded
  // keep whatever the user chose.
  useEffect(() => {
    if (!loaded) return;
    if (seen.current === undefined) {
      seen.current = designEvents.length;
      return;
    }
    if (designEvents.length > seen.current) change({ open: true });
    seen.current = designEvents.length;
  }, [designEvents.length, loaded, change]);

  if (!latest) return <>{children}</>;
  const designId = latest.designId;
  const tab = workspace?.layout?.tabs.find((t) => leaves(t.root).some((leaf) => sameView(leaf.view, view)));
  const elsewhere =
    tab !== undefined &&
    leaves(tab.root).some((leaf) => leaf.view.page === "design" && leaf.view.designId === designId);
  const showing = side.open && !elsewhere;

  const drag = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = split.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    // No text gets selected on the way, and the editor's frame does not take the moves.
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (moved: PointerEvent) =>
      change({ ratio: clampRatio((box.right - moved.clientX) / box.width), wide: false });
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  return (
    <div
      ref={split}
      className="draw-split"
      data-open={showing}
      data-wide={side.wide}
      style={{ "--draw-ratio": String(side.ratio) } as React.CSSProperties}
    >
      <div className="draw-chat">
        {/* A bar of its own above the thread, so it never covers the thread's first lines. Nothing while
            another pane shows the design. */}
        {!showing && !elsewhere && (
          <div className="draw-reopen-bar">
            <button
              type="button"
              className="button button-secondary draw-reopen"
              title={t("Show the design beside the chat")}
              onClick={() => change({ open: true })}
            >
              <CubeIcon />
              {t("Design pane")}
            </button>
          </div>
        )}
        {children}
      </div>
      {showing && (
        <>
          {/* biome-ignore lint/a11y/useSemanticElements: the ARIA splitter pattern; an <hr> cannot take focus or be dragged. */}
          <div
            className="draw-divider"
            role="separator"
            tabIndex={0}
            aria-label={t("Resize the design pane")}
            aria-orientation="vertical"
            aria-valuemin={MIN_RATIO * 100}
            aria-valuemax={MAX_RATIO * 100}
            aria-valuenow={Math.round(side.ratio * 100)}
            onPointerDown={drag}
            onDoubleClick={() => change({ ratio: DEFAULT_SIDE.ratio, wide: false })}
            onKeyDown={(event) => {
              const step = event.key === "ArrowLeft" ? 0.05 : event.key === "ArrowRight" ? -0.05 : 0;
              if (step === 0) return;
              event.preventDefault();
              change({ ratio: clampRatio(side.ratio + step), wide: false });
            }}
          />
          <section className="draw-area" aria-label={t("Design pane")}>
            <DesignPane
              designId={designId}
              extra={
                <>
                  <button
                    type="button"
                    className="button button-secondary"
                    aria-pressed={side.wide}
                    title={
                      side.wide
                        ? t("Give the conversation its width back")
                        : t("Make the design pane as large as it gets")
                    }
                    onClick={() => change({ wide: !side.wide })}
                  >
                    {side.wide ? t("Shrink") : t("Enlarge")}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary"
                    title={t("Hide the design; the Design pane button brings it back")}
                    onClick={() => change({ open: false })}
                  >
                    {t("Hide")}
                  </button>
                </>
              }
            />
          </section>
        </>
      )}
    </div>
  );
}

/** The thread's card for a `design` event: which design the agent works on, and a way to open it. */
export function DesignCard({ event }: { event: DesignEvent }) {
  const { open } = useNav();
  const { workspace } = useStore();
  const design = workspace?.designs.find((d) => d.id === event.designId);
  return (
    <button
      type="button"
      className="design-card"
      onClick={() => open({ page: "design", designId: event.designId }, "right")}
    >
      <CubeIcon />
      <span className="design-card-text">
        <strong>{design?.name ?? event.name}</strong>
        <span className="muted">
          {design
            ? design.kind === "board"
              ? t("Circuit board · revision {n}", { n: design.revision })
              : t("CAD design · revision {n}", { n: design.revision })
            : t("This design is gone or not shared with you.")}
        </span>
      </span>
    </button>
  );
}
