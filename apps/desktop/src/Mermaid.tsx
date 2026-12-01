/**
 * Mermaid diagrams for ```mermaid fences in Markdown. The library is large, so it is imported only when the
 * first diagram appears and stays out of the main bundle. Diagrams follow the app's light or dark theme and
 * are drawn again when it changes; a fence Mermaid cannot read stays a code block with a short error line.
 */
import type { Mermaid } from "mermaid";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { t } from "./i18n.tsx";

export type DiagramTheme = "light" | "dark";

let library: Promise<Mermaid> | undefined;

/** Mermaid's settings are global, so renders run one after another: each sets its theme, then draws. */
let queue: Promise<unknown> = Promise.resolve();
let renders = 0;

/**
 * Draws one diagram as an SVG string. `strict` keeps scripts, click handlers and raw HTML out of the
 * diagram's labels. Rejects with Mermaid's parse error when the source is not a diagram it knows.
 */
export function renderMermaid(source: string, theme: DiagramTheme): Promise<string> {
  const job = queue.then(async () => {
    library ??= import("mermaid").then((module) => module.default);
    const mermaid = await library;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      // The error is shown by the caller; Mermaid's own error picture would land in the page.
      suppressErrorRendering: true,
      theme: theme === "dark" ? "dark" : "default",
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font").trim() || undefined,
    });
    renders += 1;
    const { svg } = await mermaid.render(`mermaid-${renders}`, source);
    return svg;
  });
  queue = job.catch(() => undefined);
  return job;
}

const appTheme = (): DiagramTheme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

/** The app keeps its theme in `<html data-theme>`; watching the attribute follows every switch. */
function watchTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

/** A streamed answer changes its fence many times a second; drawing waits until it holds still briefly. */
const SETTLE_MS = 200;

type Drawn = { svg: string } | { error: string };

/** A diagram from a fence's source; `fallback` is the plain code block, shown when the source is invalid. */
export function MermaidDiagram({ source, fallback }: { source: string; fallback: ReactNode }) {
  const theme = useSyncExternalStore(watchTheme, appTheme);
  const [drawn, setDrawn] = useState<Drawn>();

  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      renderMermaid(source, theme).then(
        (svg) => live && setDrawn({ svg }),
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          // Mermaid's first line names the place ("Parse error on line 3:"); the rest is a caret picture.
          const first = message.split("\n", 1)[0]?.replace(/:\s*$/, "");
          if (live) setDrawn({ error: first || t("Not a diagram Mermaid can read") });
        },
      );
    }, SETTLE_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [source, theme]);

  if (drawn && "error" in drawn)
    return (
      <>
        {fallback}
        <p className="mermaid-error">{t("Diagram not drawn: {error}", { error: drawn.error })}</p>
      </>
    );
  return (
    <div
      className="mermaid-diagram"
      // The print copy draws the diagram again from here, in the light theme (`printMarkdown`).
      data-mermaid={source}
      role="img"
      aria-label={t("Mermaid diagram")}
      // Mermaid's own SVG, sanitised by its `strict` security level.
      // biome-ignore lint/security/noDangerouslySetInnerHtml: the SVG comes from Mermaid's strict renderer.
      dangerouslySetInnerHTML={{ __html: drawn?.svg ?? "" }}
    />
  );
}
