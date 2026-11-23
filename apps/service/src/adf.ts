/**
 * Jira's Atlassian Document Format (ADF) and Markdown, both ways: issue descriptions and comments arrive as
 * ADF and are shown as Markdown; comments written in Markdown are sent as ADF. Enough for what people write
 * in comments (paragraphs, headings, lists, code, quotes, links, mentions, tables); an unknown block keeps
 * its text.
 */

/** One ADF node; Jira adds attributes cockpit ignores. */
export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: AdfNode[];
  /** Only on the document node: ADF's version, always 1. */
  version?: number;
}

const INLINE_MARKS: Record<string, string> = { strong: "**", em: "*", strike: "~~", code: "`" };

const str = (value: unknown): string => (typeof value === "string" ? value : "");

function inline(nodes: readonly AdfNode[] | undefined): string {
  let out = "";
  for (const node of nodes ?? []) {
    const attrs = node.attrs ?? {};
    switch (node.type) {
      case "text": {
        let text = node.text ?? "";
        for (const mark of node.marks ?? []) {
          const wrap = INLINE_MARKS[mark.type];
          if (wrap) text = `${wrap}${text}${wrap}`;
          else if (mark.type === "link" && str(mark.attrs?.href))
            text = `[${text}](${str(mark.attrs?.href)})`;
        }
        out += text;
        break;
      }
      case "hardBreak":
        out += "  \n";
        break;
      case "mention": {
        const name = str(attrs.text);
        out += name.startsWith("@") ? name : `@${name || "someone"}`;
        break;
      }
      case "emoji":
        out += str(attrs.text) || str(attrs.shortName);
        break;
      case "status":
        out += `\`${str(attrs.text)}\``;
        break;
      case "inlineCard":
      case "blockCard":
        out += str(attrs.url);
        break;
      case "date": {
        const ms = Number(attrs.timestamp);
        out += Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : "";
        break;
      }
      default:
        out += inline(node.content);
    }
  }
  return out;
}

function blockMarkdown(node: AdfNode, indent: string): string {
  const attrs = node.attrs ?? {};
  const content = node.content ?? [];
  switch (node.type) {
    case "doc":
    case "panel":
    case "layoutSection":
    case "layoutColumn":
    case "expand":
    case "nestedExpand": {
      const blocks = content.map((child) => blockMarkdown(child, indent));
      if ((node.type === "expand" || node.type === "nestedExpand") && str(attrs.title))
        blocks.unshift(`**${str(attrs.title)}**`);
      return blocks.filter(Boolean).join("\n\n");
    }
    case "paragraph":
      return inline(content);
    case "heading": {
      const level = Math.min(Math.max(Number(attrs.level) || 1, 1), 6);
      return `${"#".repeat(level)} ${inline(content)}`;
    }
    case "bulletList":
    case "orderedList": {
      const start = Number(attrs.order) || 1;
      return content
        .map((item, n) => {
          const bullet = node.type === "orderedList" ? `${start + n}. ` : "- ";
          const body = (item.content ?? []).map((child) => blockMarkdown(child, `${indent}  `)).join("\n");
          return `${indent}${bullet}${body.trimStart()}`;
        })
        .join("\n");
    }
    case "codeBlock":
      return `\`\`\`${str(attrs.language)}\n${inline(content)}\n\`\`\``;
    case "blockquote":
      return content
        .map((child) => blockMarkdown(child, ""))
        .join("\n\n")
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "rule":
      return "---";
    case "table": {
      const rows = content.map((row) =>
        (row.content ?? []).map((cell) =>
          (cell.content ?? [])
            .map((child) => blockMarkdown(child, ""))
            .join(" ")
            .replace(/\n+/g, " ")
            .replaceAll("|", "\\|"),
        ),
      );
      if (rows.length === 0) return "";
      const width = Math.max(...rows.map((row) => row.length));
      const pad = (row: string[]) => [...row, ...Array(width - row.length).fill("")];
      const line = (row: string[]) => `| ${pad(row).join(" | ")} |`;
      return [line(rows[0] ?? []), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n");
    }
    case "mediaSingle":
    case "mediaGroup":
    case "media":
      return "*[attachment]*";
    default:
      return content.length > 0 ? inline(content) : "";
  }
}

/** ADF (a description or a comment body) as Markdown; anything that is not a node gives "". */
export function adfToMarkdown(doc: unknown): string {
  if (typeof doc !== "object" || doc === null || typeof (doc as AdfNode).type !== "string") return "";
  return blockMarkdown(doc as AdfNode, "").trim();
}

// Markdown → ADF

const INLINE =
  /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|~~(.+?)~~|(?<![\w*])[*_]([^*_\s][^*_]*?)[*_](?![\w*])/g;

function markdownInline(text: string): AdfNode[] {
  const out: AdfNode[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0;
    if (start > at) out.push({ type: "text", text: text.slice(at, start) });
    const [, strong, code, label, href, strike, em] = match;
    if (strong !== undefined) out.push({ type: "text", text: strong, marks: [{ type: "strong" }] });
    else if (code !== undefined) out.push({ type: "text", text: code, marks: [{ type: "code" }] });
    else if (label !== undefined && href !== undefined)
      out.push({ type: "text", text: label, marks: [{ type: "link", attrs: { href } }] });
    else if (strike !== undefined) out.push({ type: "text", text: strike, marks: [{ type: "strike" }] });
    else if (em !== undefined) out.push({ type: "text", text: em, marks: [{ type: "em" }] });
    at = start + match[0].length;
  }
  if (at < text.length) out.push({ type: "text", text: text.slice(at) });
  return out;
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)]) +(.*)$/;
const BLOCK_START = /^(```|#{1,6} |\s*([-*+]|\d+[.)]) |> ?|(-{3,}|\*{3,})\s*$)/;

/** Markdown as an ADF document: paragraphs (lines kept with hard breaks), headings, lists, code, quotes, rules. */
export function markdownToAdf(markdown: string): AdfNode {
  const lines = markdown.replace(/\r\n?/g, "\n").trim().split("\n");
  return { type: "doc", version: 1, content: blocks(lines) };
}

function blocks(lines: readonly string[]): AdfNode[] {
  const out: AdfNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      let end = i + 1;
      while (end < lines.length && !(lines[end] ?? "").startsWith("```")) end++;
      const code = lines.slice(i + 1, end).join("\n");
      const language = line.slice(3).trim();
      out.push({
        type: "codeBlock",
        ...(language ? { attrs: { language } } : {}),
        content: code ? [{ type: "text", text: code }] : [],
      });
      i = end + 1;
      continue;
    }
    const heading = /^(#{1,6}) +(.*)$/.exec(line);
    if (heading) {
      out.push({
        type: "heading",
        attrs: { level: heading[1]?.length ?? 1 },
        content: markdownInline(heading[2] ?? ""),
      });
      i++;
      continue;
    }
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
      out.push({ type: "rule" });
      i++;
      continue;
    }
    if (/^> ?/.test(line)) {
      const quoted: string[] = [];
      for (; i < lines.length && /^> ?/.test(lines[i] ?? ""); i++)
        quoted.push((lines[i] ?? "").replace(/^> ?/, ""));
      out.push({ type: "blockquote", content: blocks(quoted) });
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      const [list, next] = listAt(lines, i, item[1]?.length ?? 0);
      out.push(list);
      i = next;
      continue;
    }
    const paragraph: AdfNode[] = [];
    while (i < lines.length && (lines[i] ?? "").trim() && !BLOCK_START.test(lines[i] ?? "")) {
      if (paragraph.length > 0) paragraph.push({ type: "hardBreak" });
      paragraph.push(...markdownInline((lines[i] ?? "").trim()));
      i++;
    }
    out.push({ type: "paragraph", content: paragraph });
  }
  return out;
}

/** A list starting at line `start` with items indented by `indent`; nested deeper items become sublists. */
function listAt(lines: readonly string[], start: number, indent: number): [AdfNode, number] {
  const first = LIST_ITEM.exec(lines[start] ?? "");
  const ordered = /^\d/.test(first?.[2] ?? "");
  const items: AdfNode[] = [];
  let i = start;
  while (i < lines.length) {
    const match = LIST_ITEM.exec(lines[i] ?? "");
    if (!match || (match[1]?.length ?? 0) < indent) break;
    if ((match[1]?.length ?? 0) > indent) {
      const last = items.at(-1);
      const [sub, next] = listAt(lines, i, match[1]?.length ?? 0);
      last?.content?.push(sub);
      i = next;
      continue;
    }
    if (/^\d/.test(match[2] ?? "") !== ordered) break;
    items.push({
      type: "listItem",
      content: [{ type: "paragraph", content: markdownInline(match[3] ?? "") }],
    });
    i++;
  }
  const list: AdfNode = { type: ordered ? "orderedList" : "bulletList", content: items };
  if (ordered) {
    const order = Number.parseInt(first?.[2] ?? "1", 10);
    if (order !== 1) list.attrs = { order };
  }
  return [list, i];
}
