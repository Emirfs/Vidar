/**
 * Artifacts, as in Claude: what the agent made with its `artifact` tool. A card in the thread, a panel
 * beside the conversation with Preview and Code, versions, copy and download, and the Artifacts page that
 * lists them all. Pages and images preview in an iframe the service hosts (`artifact_preview`), so their
 * scripts run in an opaque origin and never in Vidar's own document.
 */
import type { ArtifactSummary, ArtifactType, RunEvent } from "@vidar/protocol";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AsciiScene } from "./AsciiIntro.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import { ArtifactIcon, CheckIcon, CloseIcon, CodeIcon, DocIcon, PickIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { showArtifactInPreview } from "./PreviewPane.tsx";
import { SERVICE_URL } from "./pwa.ts";
import { useStore } from "./store.tsx";

export type ArtifactEvent = Extract<RunEvent, { kind: "artifact" }>;

/** Each artifact's versions, oldest first, in the order the artifacts first appeared. */
export function collectArtifacts(events: Iterable<RunEvent>): Map<string, ArtifactEvent[]> {
  const found = new Map<string, ArtifactEvent[]>();
  for (const event of events) {
    if (event.kind !== "artifact") continue;
    const versions = found.get(event.artifactId) ?? [];
    versions.push(event);
    found.set(event.artifactId, versions);
  }
  return found;
}

// --- Which artifact a conversation shows, per window ------------------------------------------------

interface Shown {
  artifactId: string;
  /** A version's index; the latest when undefined. */
  version?: number;
}

const shown = new Map<string, Shown | undefined>();
const listeners = new Set<() => void>();
let snapshot = new Map(shown);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Shows an artifact beside a conversation (`chat:<id>` or `run:<id>`), or closes the panel. */
export function showArtifact(conversation: string, next: Shown | undefined): void {
  shown.set(conversation, next);
  snapshot = new Map(shown);
  for (const listener of listeners) listener();
}

export function useShownArtifact(conversation: string): Shown | undefined {
  return useSyncExternalStore(subscribe, () => snapshot).get(conversation);
}

/**
 * Opens the panel on an artifact the agent makes while the conversation is on screen, as Claude does.
 * Artifacts already there when it loaded stay closed until clicked.
 */
export function useArtifactAutoOpen(
  conversation: string,
  artifacts: Map<string, ArtifactEvent[]>,
  loaded: boolean,
): void {
  const total = [...artifacts.values()].reduce((sum, versions) => sum + versions.length, 0);
  const seen = useRef<number | undefined>(undefined);
  const latest = useRef<string | undefined>(undefined);
  for (const [id, versions] of artifacts) if (versions.length > 0) latest.current = id;
  useEffect(() => {
    if (!loaded) return;
    if (seen.current === undefined) {
      seen.current = total;
      return;
    }
    if (total > seen.current && latest.current) showArtifact(conversation, { artifactId: latest.current });
    seen.current = total;
  }, [conversation, loaded, total]);
}

// --- Helpers -----------------------------------------------------------------------------------------

const TYPE_LABEL: Record<ArtifactType, string> = {
  html: msg("Page"),
  svg: msg("Image"),
  markdown: msg("Document"),
  mermaid: msg("Diagram"),
  code: msg("Code"),
};

const EXTENSIONS: Record<string, string> = {
  ts: "ts",
  typescript: "ts",
  tsx: "tsx",
  js: "js",
  javascript: "js",
  jsx: "jsx",
  py: "py",
  python: "py",
  rust: "rs",
  rs: "rs",
  go: "go",
  sql: "sql",
  json: "json",
  css: "css",
  sh: "sh",
  bash: "sh",
  powershell: "ps1",
  c: "c",
  cpp: "cpp",
  java: "java",
  yaml: "yaml",
};

function fileName(artifact: ArtifactEvent): string {
  const base =
    artifact.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || artifact.artifactId;
  const ext =
    artifact.type === "code"
      ? (EXTENSIONS[artifact.language?.toLowerCase() ?? ""] ?? "txt")
      : { html: "html", svg: "svg", markdown: "md", mermaid: "mmd" }[artifact.type];
  return `${base}.${ext}`;
}

function TypeIcon({ type }: { type: ArtifactType }) {
  return type === "code" ? <CodeIcon /> : type === "markdown" ? <DocIcon /> : <ArtifactIcon />;
}

/** The service's HTTP address, where previews live: the WebSocket's origin. */
export function serviceHttp(): string {
  const url = new URL(SERVICE_URL);
  return `${url.protocol === "wss:" ? "https:" : "http:"}//${url.host}`;
}

/** An image becomes a page, so one sandboxed document type shows both. */
export function previewPage(artifact: ArtifactEvent): string {
  if (artifact.type === "html") return artifact.content;
  return `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{display:grid;place-items:center;background:#fff}svg{max-width:100%;max-height:100vh}</style>${artifact.content}`;
}

// --- Preview -----------------------------------------------------------------------------------------

function FramePreview({ artifact }: { artifact: ArtifactEvent }) {
  const { request } = useStore();
  const [src, setSrc] = useState<string>();
  const [error, setError] = useState<string>();
  const page = previewPage(artifact);
  useEffect(() => {
    let live = true;
    setSrc(undefined);
    setError(undefined);
    void request({ type: "artifact_preview", html: page }).then((ack) => {
      if (!live) return;
      if (ack.ok && ack.createdId) setSrc(`${serviceHttp()}/artifacts/${ack.createdId}`);
      else setError(ack.error ?? t("The preview could not be prepared."));
    });
    return () => {
      live = false;
    };
  }, [page, request]);
  if (error) return <p className="inline-error artifact-message">{error}</p>;
  if (!src) return <p className="muted artifact-message">{t("Preparing the preview…")}</p>;
  return (
    <iframe
      className="artifact-frame"
      title={artifact.title}
      src={src}
      sandbox="allow-scripts allow-modals allow-downloads"
      referrerPolicy="no-referrer"
    />
  );
}

function ArtifactBody({ artifact, view }: { artifact: ArtifactEvent; view: "preview" | "code" }) {
  if (view === "code") {
    return (
      <pre className="artifact-code">
        <code>{artifact.content}</code>
      </pre>
    );
  }
  switch (artifact.type) {
    case "html":
    case "svg":
      return <FramePreview artifact={artifact} />;
    case "markdown":
      return <MarkdownText text={artifact.content} className="artifact-doc" />;
    case "mermaid":
      return <MarkdownText text={`\`\`\`mermaid\n${artifact.content}\n\`\`\``} className="artifact-doc" />;
    case "code":
      return (
        <MarkdownText
          text={`\`\`\`${artifact.language ?? ""}\n${artifact.content}\n\`\`\``}
          className="artifact-doc artifact-doc-code"
        />
      );
  }
}

// --- Panel -------------------------------------------------------------------------------------------

/** The artifact beside a conversation: Preview or Code, its versions, copy, download, close. */
export function ArtifactPanel({
  conversation,
  artifacts,
}: {
  conversation: string;
  artifacts: Map<string, ArtifactEvent[]>;
}) {
  const { request, workspace } = useStore();
  const current = useShownArtifact(conversation);
  const versions = current ? (artifacts.get(current.artifactId) ?? []) : [];
  const index = Math.min(current?.version ?? versions.length - 1, versions.length - 1);
  const artifact = versions[index];
  const [view, setView] = useState<"preview" | "code">("preview");
  const [copied, setCopied] = useState(false);
  // Code has no separate preview; a new artifact starts on its preview.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when another artifact is shown.
  useEffect(() => setView("preview"), [current?.artifactId]);
  if (!current || !artifact) return null;
  const close = () => showArtifact(conversation, undefined);
  const others = [...artifacts.keys()].filter((id) => id !== current.artifactId);
  return (
    <aside
      className="flow-panel artifact-panel"
      aria-label={t("Artifact: {title}", { title: artifact.title })}
    >
      <header className="artifact-head">
        <span className="artifact-type" title={t(TYPE_LABEL[artifact.type])}>
          <TypeIcon type={artifact.type} />
        </span>
        <div className="artifact-heading">
          <strong title={artifact.title}>{artifact.title}</strong>
          <span className="muted">
            {t(TYPE_LABEL[artifact.type])}
            {artifact.language ? ` · ${artifact.language}` : ""}
          </span>
        </div>
        {versions.length > 1 && (
          <select
            className="artifact-version"
            aria-label={t("Version")}
            value={index}
            onChange={(event) =>
              showArtifact(conversation, {
                artifactId: current.artifactId,
                version: Number(event.target.value),
              })
            }
          >
            {versions.map((_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: versions are numbered by their position.
              <option key={i} value={i}>
                {i === versions.length - 1
                  ? t("Version {n} (latest)", { n: i + 1 })
                  : t("Version {n}", { n: i + 1 })}
              </option>
            ))}
          </select>
        )}
        {artifact.type !== "code" && (
          <fieldset className="segmented artifact-views">
            <legend className="visually-hidden">{t("Show")}</legend>
            {(["preview", "code"] as const).map((choice) => (
              <label key={choice} className="segment">
                <input
                  type="radio"
                  className="visually-hidden"
                  name={`artifact-view-${conversation}`}
                  checked={view === choice}
                  onChange={() => setView(choice)}
                />
                {choice === "preview" ? t("Preview") : t("Code")}
              </label>
            ))}
          </fieldset>
        )}
        {(artifact.type === "html" || artifact.type === "svg") && workspace?.team.me.role === "owner" && (
          <IconButton
            label={t("Pin changes: show it in the UI preview")}
            onClick={() => void showArtifactInPreview(request, conversation, artifact)}
          >
            <PickIcon />
          </IconButton>
        )}
        <IconButton
          label={copied ? t("Copied") : t("Copy")}
          onClick={() => {
            void navigator.clipboard.writeText(artifact.content).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? <CheckIcon /> : <CopyGlyph />}
        </IconButton>
        <IconButton
          label={t("Download {name}", { name: fileName(artifact) })}
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob([artifact.content], { type: "text/plain;charset=utf-8" }),
            );
            const link = document.createElement("a");
            link.href = url;
            link.download = fileName(artifact);
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          <DownloadGlyph />
        </IconButton>
        <IconButton label={t("Close")} onClick={close}>
          <CloseIcon />
        </IconButton>
      </header>
      <div className="artifact-body">
        <ArtifactBody artifact={artifact} view={artifact.type === "code" ? "preview" : view} />
      </div>
      {others.length > 0 && (
        <footer className="artifact-others">
          {others.map((id) => {
            const latest = artifacts.get(id)?.at(-1);
            return latest ? (
              <button
                key={id}
                type="button"
                className="chip"
                onClick={() => showArtifact(conversation, { artifactId: id })}
              >
                <TypeIcon type={latest.type} />
                {latest.title}
              </button>
            ) : null;
          })}
        </footer>
      )}
    </aside>
  );
}

const CopyGlyph = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    aria-hidden="true"
  >
    <rect x="5" y="5" width="9" height="9" rx="1.5" />
    <path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5" />
  </svg>
);

const DownloadGlyph = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M8 2v8.5M4.5 7L8 10.5 11.5 7M2.5 13.5h11" />
  </svg>
);

// --- Card in the thread ------------------------------------------------------------------------------

/** One version of an artifact in the thread: clicking it shows that version beside the conversation. */
export function ArtifactCard({
  conversation,
  artifact,
  artifacts,
}: {
  conversation: string;
  artifact: ArtifactEvent;
  artifacts: Map<string, ArtifactEvent[]>;
}) {
  const versions = artifacts.get(artifact.artifactId) ?? [artifact];
  const found = versions.indexOf(artifact);
  const version = found === -1 ? versions.length - 1 : found;
  const current = useShownArtifact(conversation);
  const open =
    current?.artifactId === artifact.artifactId && (current.version ?? versions.length - 1) === version;
  return (
    <button
      type="button"
      className="artifact-card"
      aria-pressed={open}
      onClick={() =>
        showArtifact(conversation, open ? undefined : { artifactId: artifact.artifactId, version })
      }
    >
      <span className="artifact-card-icon">
        <TypeIcon type={artifact.type} />
      </span>
      <span className="artifact-card-text">
        <strong>{artifact.title}</strong>
        <span className="muted">
          {t(TYPE_LABEL[artifact.type])}
          {versions.length > 1 ? ` · ${t("Version {n}", { n: version + 1 })}` : ""}
          {" · "}
          {open ? t("Shown beside the chat") : t("Click to open")}
        </span>
      </span>
    </button>
  );
}

// --- The Artifacts page ------------------------------------------------------------------------------

const updated = (iso: string) =>
  new Date(iso).toLocaleDateString(locale(), {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/** Every artifact in the user's conversations, newest first, like Claude's Artifacts page. */
export function ArtifactsPage() {
  const { request } = useStore();
  const { open } = useNav();
  const [list, setList] = useState<ArtifactSummary[]>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  const [type, setType] = useState<ArtifactType | "all">("all");
  useEffect(() => {
    let live = true;
    void request({ type: "artifact_list" }).then((ack) => {
      if (!live) return;
      if (ack.ok) setList(ack.artifacts ?? []);
      else setError(ack.error ?? t("Could not list the artifacts."));
    });
    return () => {
      live = false;
    };
  }, [request]);
  const shownList = useMemo(() => {
    const words = query.trim().toLowerCase();
    return (list ?? []).filter(
      (item) =>
        (type === "all" || item.type === type) &&
        (!words || `${item.title} ${item.conversation.title}`.toLowerCase().includes(words)),
    );
  }, [list, query, type]);
  return (
    <section className="artifacts-page" aria-label={t("Artifacts")}>
      <header className="page-hero">
        <h1>{t("Artifacts")}</h1>
        <p className="muted" data-about="">
          {t("Pages, images, documents and files the agent made in your conversations.")}
        </p>
      </header>
      <div className="artifacts-tools">
        <input
          type="search"
          placeholder={t("Search artifacts")}
          aria-label={t("Search artifacts")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          aria-label={t("Type")}
          value={type}
          onChange={(event) => setType(event.target.value as typeof type)}
        >
          <option value="all">{t("All types")}</option>
          {(Object.keys(TYPE_LABEL) as ArtifactType[]).map((key) => (
            <option key={key} value={key}>
              {t(TYPE_LABEL[key])}
            </option>
          ))}
        </select>
      </div>
      {error && <p className="inline-error">{error}</p>}
      {!list && !error && <p className="muted">{t("Loading…")}</p>}
      {list && shownList.length === 0 && (
        <div className="empty">
          {list.length === 0 && <AsciiScene scene="mark" />}
          <strong>{list.length === 0 ? t("No artifacts yet") : t("Nothing matches")}</strong>
          <span className="muted">
            {list.length === 0
              ? t("Ask the agent for a page, a chart, a diagram or a document, and it shows up here.")
              : t("Try another word or type.")}
          </span>
        </div>
      )}
      <ul className="artifact-grid">
        {shownList.map((item) => {
          const key = `${item.conversation.kind}:${item.conversation.id}`;
          return (
            <li key={`${key}:${item.artifactId}`}>
              <button
                type="button"
                className="artifact-tile"
                onClick={(event) => {
                  showArtifact(key, { artifactId: item.artifactId });
                  open(
                    item.conversation.kind === "chat"
                      ? { page: "chat", chatId: item.conversation.id }
                      : { page: "run", runId: item.conversation.id },
                    event,
                  );
                }}
              >
                <span className="artifact-tile-preview" data-type={item.type}>
                  {item.excerpt}
                </span>
                <span className="artifact-tile-meta">
                  <span className="artifact-card-icon">
                    <TypeIcon type={item.type} />
                  </span>
                  <span className="artifact-card-text">
                    <strong>{item.title}</strong>
                    <span className="muted">
                      {t(TYPE_LABEL[item.type])}
                      {item.versions > 1
                        ? ` · ${plural(item.versions, "{count} version", "{count} versions")}`
                        : ""}{" "}
                      · {updated(item.updatedAt)}
                    </span>
                    <span className="muted artifact-tile-from">{item.conversation.title}</span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
