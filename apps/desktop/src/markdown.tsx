/**
 * Markdown as chats, runs and the document reader show it: GitHub's dialect (tables, task lists,
 * strikethrough), code blocks with a copy button, links that leave the app through the system browser.
 * One renderer and one `.markdown` style for all three.
 */
import { type ReactNode, useMemo, useRef, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useStore } from "./store.tsx";

/** Links open in the system browser: navigating the app's own window would leave cockpit. */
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
      pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
    }),
    [request],
  );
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
 * and images); `headingIds` gives headings anchors.
 */
export function MarkdownText({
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
  return (
    <div className={className ? `markdown ${className}` : "markdown"}>
      <Markdown remarkPlugins={headingIds ? PLUGINS_WITH_IDS : PLUGINS} components={components ?? defaults}>
        {text}
      </Markdown>
    </div>
  );
}
