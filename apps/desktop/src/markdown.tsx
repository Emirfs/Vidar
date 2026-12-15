/**
 * Markdown as chats, runs and the document reader show it: GitHub's dialect (tables, task lists,
 * strikethrough), code blocks with a copy button, ```mermaid fences as diagrams, links that leave the app
 * through the system browser. One renderer and one `.markdown` style for all three; `printMarkdown` prints
 * one piece of it on its own (to paper or a PDF).
 */
import { memo, type ReactNode, useMemo, useRef, useState } from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { MermaidDiagram, renderMermaid } from "./Mermaid.tsx";
import { useStore } from "./store.tsx";

/** Links open in the system browser: navigating the app's own window would leave Vidar. */
export function useMarkdownComponents(): Components {
  const { request } = useStore();
  return useMemo<Components>(
    () => ({
      a: ({ href, children }) => (
        <a
          href={href}
          onClick={(event) => {
            event.preventDefault();
            if (href && /^https?:/i.test(href)) void request({ type: "open_external", url: href });
          }}
        >
          {children}
        </a>
      ),
      pre: ({ node, children }) => {
        const source = mermaidSource(node);
        return source === undefined ? (
          <CodeBlock>{children}</CodeBlock>
        ) : (
          <MermaidDiagram source={source} fallback={<CodeBlock>{children}</CodeBlock>} />
        );
      },
    }),
    [request],
  );
}

/** The source of a ```mermaid fence, read from the `pre` around its `code`; undefined for any other block. */
function mermaidSource(pre: ExtraProps["node"]): string | undefined {
  const code = pre?.children[0];
  if (code?.type !== "element" || code.tagName !== "code") return undefined;
  const classes = code.properties.className;
  if (!Array.isArray(classes) || !classes.includes("language-mermaid")) return undefined;
  return code.children
    .map((child) => (child.type === "text" ? child.value : ""))
    .join("")
    .trimEnd();
}

export function CodeBlock({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="code-block">
      <button
        type="button"
        className="code-copy"
        onClick={() => {
          void navigator.clipboard.writeText(ref.current?.textContent ?? "").then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
      <pre ref={ref}>{children}</pre>
    </div>
  );
}

/** The parts of a Markdown syntax tree the heading plugin reads. */
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hProperties?: Record<string, unknown> };
}

const textOf = (node: MdNode): string => node.value ?? (node.children ?? []).map(textOf).join("");

/** GitHub's heading anchors: lower case, punctuation dropped, each space a hyphen. */
export const slug = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

/** Gives every heading GitHub's id, so `#anchor` links in a document find their place (repeats get `-1`, `-2`). */
function remarkHeadingIds() {
  return (tree: MdNode) => {
    const seen = new Map<string, number>();
    const visit = (node: MdNode) => {
      if (node.type === "heading") {
        const base = slug(textOf(node));
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        node.data = {
          ...node.data,
          hProperties: { ...node.data?.hProperties, id: count ? `${base}-${count}` : base },
        };
      }
      for (const child of node.children ?? []) visit(child);
    };
    visit(tree);
  };
}

const PLUGINS = [remarkGfm];
const PLUGINS_WITH_IDS = [remarkGfm, remarkHeadingIds];

/**
 * Markdown text in the shared style. `components` replace the defaults (a document resolves its own links
 * and images); `headingIds` gives headings anchors. Parsing is the costly part, so it runs again only when
 * the text (or how it is drawn) changes, not each time the store or the view around it redraws.
 */
export const MarkdownText = memo(function MarkdownText({
  text,
  className,
  components,
  headingIds,
}: {
  text: string;
  className?: string;
  components?: Components;
  headingIds?: boolean;
}) {
  const defaults = useMarkdownComponents();
  const plugins = headingIds ? PLUGINS_WITH_IDS : PLUGINS;
  const shown = components ?? defaults;
  const rendered = useMemo(
    () => (
      <Markdown remarkPlugins={plugins} components={shown}>
        {text}
      </Markdown>
    ),
    [text, plugins, shown],
  );
  return <div className={className ? `markdown ${className}` : "markdown"}>{rendered}</div>;
});

const PRINT_ROOT = "print-root";

/**
 * Prints one piece of rendered Markdown on its own through the system print dialog, where "Save as PDF" or
 * "Microsoft Print to PDF" makes a PDF of it. A copy goes into `#print-root`, and the print styles hide
 * everything else while `<html>` has `printing`; plain Ctrl+P still prints the window. Diagrams in the copy
 * are drawn again in the light theme, because paper is white. `title` becomes the PDF's suggested name.
 */
export async function printMarkdown(content: HTMLElement, title: string): Promise<void> {
  document.getElementById(PRINT_ROOT)?.remove();
  const root = document.createElement("div");
  root.id = PRINT_ROOT;
  root.append(content.cloneNode(true));
  await Promise.all(
    Array.from(root.querySelectorAll<HTMLElement>("[data-mermaid]"), async (diagram) => {
      const source = diagram.dataset.mermaid ?? "";
      try {
        diagram.innerHTML = await renderMermaid(source, "light");
      } catch {
        // Not drawn on screen yet (a streamed answer) and not a diagram: print its source instead.
        const code = document.createElement("pre");
        code.textContent = source;
        diagram.replaceWith(code);
      }
    }),
  );
  const html = document.documentElement;
  const appTitle = document.title;
  document.body.append(root);
  html.classList.add("printing");
  document.title = title;
  window.addEventListener(
    "afterprint",
    () => {
      html.classList.remove("printing");
      root.remove();
      // The app may have retitled the window meanwhile (waiting count); keep that.
      if (document.title === title) document.title = appTitle;
    },
    { once: true },
  );
  window.print();
}
