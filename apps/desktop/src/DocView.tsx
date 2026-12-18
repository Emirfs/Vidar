/**
 * The Markdown reader: one document from the service's disk, set for reading, in a pane or in the right
 * panel beside the panes. It is read again when the window gets the focus back (the file may have been
 * edited elsewhere) or on Reload. Links to other Markdown files open them (in a new tab from a pane, in
 * the panel's place from the panel: `onOpenDoc`), web links open in the browser, `#anchors` scroll. "Save
 * as PDF" prints the document alone (`printMarkdown`).
 */
import type { Ack } from "@vidar/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Components } from "react-markdown";
import { resolveDocPath } from "./docPath.ts";
import { locale, t } from "./i18n.tsx";
import { MarkdownText, printMarkdown, useMarkdownComponents } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { folderLabel, useAction } from "./ui.tsx";

type Doc = NonNullable<Ack["doc"]>;

/** Sent by the "Reload documents" command; every open document reads its file again. */
const RELOAD_EVENT = "vidar:reload-docs";

export const reloadDocs = () => window.dispatchEvent(new Event(RELOAD_EVENT));

const MARKDOWN_FILE = /\.(md|markdown)$/i;
/** `https:` and the like; at least two letters, so `C:\` stays a Windows path. */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]+:/i;

/** An image next to the document, fetched through the service: the app may only show `data:` images. */
function DocImage({ docPath, src, alt }: { docPath: string; src: string; alt: string }) {
  const { request } = useStore();
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    void request({ type: "doc_asset", path: resolveDocPath(docPath, src) }).then((ack) => {
      if (!live) return;
      if (ack.ok && ack.dataUrl) setUrl(ack.dataUrl);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [request, docPath, src]);
  if (failed) return <span className="doc-missing">{alt || src}</span>;
  return url ? (
    <img src={url} alt={alt} />
  ) : (
    <span className="doc-missing">{alt || t("Loading image…")}</span>
  );
}

export function DocPane({ path, onOpenDoc }: { path: string; onOpenDoc?: (path: string) => void }) {
  const { request, workspace } = useStore();
  const { open } = useNav();
  const base = useMarkdownComponents();
  const [doc, setDoc] = useState<Doc>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const ack = await request({ type: "doc_read", path });
    setLoading(false);
    if (ack.ok && ack.doc) {
      const next = ack.doc;
      setError(undefined);
      // Same file, same time: keep the old object so nothing re-renders.
      setDoc((current) => (current?.path === next.path && current.mtime === next.mtime ? current : next));
    } else setError(ack.error ?? t("The document could not be read."));
  }, [request, path]);

  useEffect(() => {
    setDoc(undefined);
    void load();
  }, [load]);

  useEffect(() => {
    const again = () => void load();
    window.addEventListener("focus", again);
    window.addEventListener(RELOAD_EVENT, again);
    return () => {
      window.removeEventListener("focus", again);
      window.removeEventListener(RELOAD_EVENT, again);
    };
  }, [load]);

  const docPath = doc?.path ?? path;
  const components = useMemo<Components>(
    () => ({
      ...base,
      a: ({ href, children }) => (
        <a
          href={href}
          title={href}
          onClick={(event) => {
            event.preventDefault();
            if (!href) return;
            if (href.startsWith("#")) {
              const id = decodeURIComponent(href.slice(1));
              scroller.current?.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: "start" });
            } else if (/^https?:/i.test(href)) void request({ type: "open_external", url: href });
            else if (!HAS_SCHEME.test(href)) {
              const file = href.split(/[?#]/, 1)[0] ?? "";
              if (!MARKDOWN_FILE.test(file)) return;
              const target = resolveDocPath(docPath, file);
              if (onOpenDoc) onOpenDoc(target);
              else open({ page: "doc", path: target }, "tab");
            }
          }}
        >
          {children}
        </a>
      ),
      img: ({ src, alt }) => {
        if (typeof src !== "string" || src === "") return null;
        // The desktop app's CSP shows no images from the web: offer the link instead.
        if (HAS_SCHEME.test(src))
          return /^https?:/i.test(src) ? (
            <a
              href={src}
              className="doc-missing"
              onClick={(event) => {
                event.preventDefault();
                void request({ type: "open_external", url: src });
              }}
            >
              {alt || src}
            </a>
          ) : null;
        return <DocImage docPath={docPath} src={src} alt={alt ?? ""} />;
      },
    }),
    [base, request, open, docPath, onOpenDoc],
  );

  return (
    <div ref={scroller} className="pane-scroll doc-pane">
      <div className="doc-bar">
        <span className="doc-path num" title={docPath}>
          {folderLabel(docPath, workspace?.homeDir)}
        </span>
        {doc && (
          <span className="doc-time muted">
            {t("Changed {when}", {
              when: new Date(doc.mtime).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" }),
            })}
          </span>
        )}
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={loading}
          onClick={() => void load()}
        >
          {loading ? t("Reading…") : t("Reload")}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={!doc}
          onClick={() => {
            if (article.current)
              void printMarkdown(
                article.current,
                docPath.split(/[\\/]/).pop()?.replace(MARKDOWN_FILE, "") ?? "",
              );
          }}
        >
          {t("Save as PDF")}
        </button>
      </div>
      {error && (
        <p className="timeline-error doc-error" role="alert">
          {error}
        </p>
      )}
      {doc ? (
        <article ref={article} className="doc">
          <MarkdownText text={doc.text} className="doc-markdown" components={components} headingIds />
        </article>
      ) : (
        !error && <p className="muted doc-loading">{t("Reading the document…")}</p>
      )}
    </div>
  );
}

/** "Open a Markdown file…": a path on the service's machine (`~` is the home folder), checked before it opens. */
export function OpenDocDialog({ onOpen, onClose }: { onOpen: (path: string) => void; onClose: () => void }) {
  const { request } = useStore();
  const [path, setPath] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const read = useAction(
    () => request({ type: "doc_read", path: path.trim() }),
    (ack) => {
      onClose();
      if (ack.doc) onOpen(ack.doc.path);
    },
  );

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => previous?.focus();
  }, []);

  return (
    <div className="palette-layer">
      <button
        type="button"
        className="palette-backdrop"
        aria-label={t("Close open document")}
        tabIndex={-1}
        onClick={onClose}
      />
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="open-doc-title"
        onSubmit={(event) => {
          event.preventDefault();
          if (path.trim() && !read.busy) void read.trigger();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
      >
        <h2 id="open-doc-title" className="dialog-title">
          {t("Open a Markdown file")}
        </h2>
        <label className="field">
          <span className="field-label">{t("Path")}</span>
          <input
            ref={input}
            value={path}
            spellCheck={false}
            placeholder="~/notes/README.md"
            onChange={(event) => {
              setPath(event.target.value);
              read.clear();
            }}
          />
        </label>
        <div className="dialog-actions">
          {read.error && (
            <span className="inline-error" role="alert">
              {read.error}
            </span>
          )}
          <button type="button" className="button button-secondary" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button type="submit" className="button button-primary" disabled={!path.trim() || read.busy}>
            {read.busy ? t("Opening…") : t("Open")}
          </button>
        </div>
      </form>
    </div>
  );
}
