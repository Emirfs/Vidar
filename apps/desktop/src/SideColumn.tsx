/**
 * The side column (ADR 0043): one tabbed column beside a conversation, never a pane of its own. The Flow tab
 * (the plan and what the agent does now) comes first; each artifact the conversation made is a tab after it.
 * A tab that arrives while another is open gets a dot and never takes the focus; with the column closed, a
 * new artifact opens it, as in Claude. While another tab is open the plan drops to the flow strip above the
 * composer. Enlarge gives an artifact the main stage (focus): the thread becomes a narrow column beside it.
 */
import type { TodoItem } from "@vidar/protocol";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type ArtifactEvent, ArtifactPanel, showArtifact, useShownArtifact } from "./Artifacts.tsx";
import { t } from "./i18n.tsx";
import { CloseIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { peek } from "./Peek.tsx";
import type { EditedFile } from "./RunView.tsx";

// --- Focus, per conversation in this window ---------------------------------------------------------

const focused = new Set<string>();
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set(focused);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setFocus(conversation: string, on: boolean): void {
  if (on) focused.add(conversation);
  else focused.delete(conversation);
  snapshot = new Set(focused);
  for (const listener of listeners) listener();
}

function useFocus(conversation: string): boolean {
  return useSyncExternalStore(subscribe, () => snapshot).has(conversation);
}

// --- The column --------------------------------------------------------------------------------------

interface SideColumnInput {
  /** `chat:<id>` or `run:<id>`. */
  conversation: string;
  artifacts: Map<string, ArtifactEvent[]>;
  /** The files the agent changed here, the last changed first. */
  files: readonly EditedFile[];
  /** The agent's plan, when it keeps one. */
  plan: readonly TodoItem[] | undefined;
  /** Whether the conversation's events have arrived: what was there before is not news. */
  loaded: boolean;
  flowOpen: boolean;
  setFlowOpen: (open: boolean) => void;
  /** The Flow tab's content (the workflow panel). */
  flow: ReactNode;
}

export interface SideColumn {
  /** The column, for `FlowLayout`'s panel; undefined while it is closed. */
  panel: ReactNode;
  /** Whether an artifact has the main stage. */
  focus: boolean;
  /** Whether the column is open: the plan is in it (or in the strip), not pinned over the thread. */
  open: boolean;
  /** The plan in one line above the composer while another tab is open. */
  strip: ReactNode;
}

const DONE = new Set(["done", "untried", "dropped"]);

/** The side column of a conversation, its focus and its flow strip. */
export function useSideColumn({
  conversation,
  artifacts,
  files,
  plan,
  loaded,
  flowOpen,
  setFlowOpen,
  flow,
}: SideColumnInput): SideColumn {
  const shown = useShownArtifact(conversation);
  const focus = useFocus(conversation);
  const artifactShown = shown !== undefined && artifacts.has(shown.artifactId);
  const open = artifactShown || flowOpen;
  /** The Files tab is open in place of Flow; an artifact shown wins over both. */
  const [filesShown, setFilesShown] = useState(false);
  const active =
    artifactShown && shown ? shown.artifactId : filesShown && files.length > 0 ? "files" : "flow";
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());

  // What arrives while the conversation is on screen: a new artifact opens a closed column on itself and
  // waits behind a dot in an open one; a first plan opens the Flow tab.
  const known = useRef<ReadonlySet<string> | undefined>(undefined);
  const hadPlan = useRef<boolean | undefined>(undefined);
  const hasPlan = (plan?.length ?? 0) > 0;
  const ids = [...artifacts.keys()].join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the set of artifacts or the plan changes.
  useEffect(() => {
    if (!loaded) return;
    const now = new Set(artifacts.keys());
    if (known.current === undefined) {
      known.current = now;
      hadPlan.current = hasPlan;
      return;
    }
    const arrived = [...now].filter((id) => !known.current?.has(id));
    known.current = now;
    if (arrived.length > 0) {
      const last = arrived.at(-1) as string;
      if (!open) showArtifact(conversation, { artifactId: last });
      else setFresh((before) => new Set([...before, ...arrived.filter((id) => id !== active)]));
    }
    if (hasPlan && !hadPlan.current && !open && arrived.length === 0) setFlowOpen(true);
    hadPlan.current = hasPlan;
  }, [ids, hasPlan, loaded]);

  // Leaving an artifact's tab leaves its stage too.
  useEffect(() => {
    if (!artifactShown && focus) setFocus(conversation, false);
  }, [artifactShown, focus, conversation]);

  const pick = (id: string) => {
    setFresh((before) => {
      const next = new Set(before);
      next.delete(id);
      return next;
    });
    if (id === "flow" || id === "files") {
      setFilesShown(id === "files");
      setFlowOpen(true);
      showArtifact(conversation, undefined);
    } else showArtifact(conversation, { artifactId: id });
  };
  const close = () => {
    setFilesShown(false);
    setFocus(conversation, false);
    showArtifact(conversation, undefined);
    setFlowOpen(false);
  };

  const tabs = [
    { id: "flow", label: t("Flow") },
    ...(files.length > 0 ? [{ id: "files", label: `${t("Files")} ${files.length}` }] : []),
    ...[...artifacts].map(([id, versions]) => ({ id, label: versions.at(-1)?.title ?? id })),
  ];
  const panel = open ? (
    <aside
      className="side-column"
      data-tab={active === "flow" || active === "files" ? "flow" : "artifact"}
      aria-label={t("Side column")}
    >
      <div className="side-tabs" role="tablist" aria-label={t("Side column")}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            className="side-tab"
            aria-selected={tab.id === active}
            title={tab.label}
            onClick={() => pick(tab.id)}
          >
            <span className="side-tab-name">{tab.label}</span>
            {fresh.has(tab.id) && <span className="side-tab-dot" title={t("New")} />}
          </button>
        ))}
        <span className="side-tabs-end">
          {artifactShown && (
            <button
              type="button"
              className="side-action"
              aria-pressed={focus}
              onClick={() => setFocus(conversation, !focus)}
            >
              {focus ? t("Shrink") : t("Enlarge")}
            </button>
          )}
          <IconButton label={t("Close the side column")} onClick={close}>
            <CloseIcon />
          </IconButton>
        </span>
      </div>
      <div className="side-body">
        {active === "flow" ? (
          flow
        ) : active === "files" ? (
          <FilesTab files={files} />
        ) : (
          <ArtifactPanel conversation={conversation} artifacts={artifacts} />
        )}
      </div>
    </aside>
  ) : undefined;

  const strip =
    artifactShown && plan && plan.length > 0 ? (
      <FlowStrip items={plan} compact={focus} onOpen={() => pick("flow")} />
    ) : undefined;

  return { panel, focus: focus && artifactShown, open, strip };
}

/** The files the agent changed here: a row each, the last changed first; a click peeks at the change. */
function FilesTab({ files }: { files: readonly EditedFile[] }) {
  return (
    <ul className="files-tab">
      {files.map((file) => {
        const parts = file.path.split(/[\\/]/);
        const name = parts.pop() ?? file.path;
        return (
          <li key={file.path}>
            <button
              type="button"
              className="files-tab-row"
              data-ok={file.ok}
              title={file.path}
              onClick={() =>
                peek({
                  title: file.path,
                  kind: t("Last change"),
                  body: <pre className="peek-pre">{file.output || t("No output yet.")}</pre>,
                })
              }
            >
              <span className="files-tab-name">{name}</span>
              <span className="files-tab-dir">{parts.join("/")}</span>
              {file.edits > 1 && <span className="files-tab-count">×{file.edits}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The plan in one line above the composer: done steps with ✓, the current one in bold, the rest by number,
 * and a meter. In focus, where the thread is narrow, only the current step and the meter.
 */
function FlowStrip({
  items,
  compact,
  onOpen,
}: {
  items: readonly TodoItem[];
  compact: boolean;
  onOpen: () => void;
}) {
  const done = items.filter((item) => DONE.has(item.status)).length;
  const current = items.findIndex((item) => item.status === "in_progress");
  // Done steps fold into one ✓ count, so the current one always has the room.
  const open = items.filter((item) => !DONE.has(item.status));
  const shown = compact ? items.filter((_, i) => i === current) : open;
  return (
    <button type="button" className="flow-strip" onClick={onOpen} title={t("Show the agent's flow")}>
      <span className="flow-strip-label">{t("Flow")}</span>
      <span className="flow-strip-steps">
        {!compact && done > 0 && (
          <span className="flow-strip-step" data-status="done">
            <span className="flow-strip-mark">✓</span>
            {done}
          </span>
        )}
        {shown.map((item) => {
          const n = items.indexOf(item) + 1;
          const status = DONE.has(item.status) ? "done" : item.status === "in_progress" ? "current" : "open";
          return (
            <span key={`${n}:${item.text}`} className="flow-strip-step" data-status={status}>
              <span className="flow-strip-mark">
                {status === "done" ? "✓" : status === "current" ? "•" : String(n).padStart(2, "0")}
              </span>
              {item.text}
            </span>
          );
        })}
      </span>
      <span className="flow-strip-meter" aria-hidden="true">
        <span style={{ transform: `scaleX(${items.length === 0 ? 0 : done / items.length})` }} />
      </span>
      <span className="flow-strip-count">
        {done} / {items.length}
      </span>
    </button>
  );
}
