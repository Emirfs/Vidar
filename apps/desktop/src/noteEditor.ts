/**
 * The notes app's editor (ADR 0048): CodeMirror 6 over the note's Markdown, drawn as it will read. The text
 * stays Markdown, so saving, drafts and revision conflicts work on plain text; decorations only change how
 * it shows. Marks (`**`, `` ` ``, `[[ ]]`, link addresses) hide until the cursor reaches them; headings keep a
 * faint `##` in the margin; a checklist box ticks with a click and writes `[x]` back; a code block shows its
 * language and a copy button; an image line shows the image; `[[Title]]` links to another note; VID-123 and
 * PR #12 become chips; `#tags` take their colour.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { Compartment, EditorSelection, EditorState, type Range, type Text } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  type KeyBinding,
  keymap,
  placeholder,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { NOTE_TAG } from "@vidar/protocol";
import { t } from "./i18n.tsx";
import { tagColour } from "./notesStore.ts";

/** What the editor tells the page. */
export interface NoteEditorHooks {
  /** The text changed (typing, a ticked box, a format). */
  change(text: string): void;
  /** The selection: a range's screen box while one is selected in a focused editor, else undefined. */
  select(box: { left: number; right: number; top: number; bottom: number } | undefined): void;
  /** A `[[Title]]` link was clicked. */
  wiki(title: string): void;
  /** A VID-123 or PR #12 chip was clicked. */
  reference(kind: "issue" | "pull", id: string): void;
  /** A `#tag` was clicked. */
  tag(tag: string): void;
  /** Ctrl+S. */
  save(): void;
}

/** The kinds of change the formatting bar and the shortcuts make. */
export type NoteFormat =
  | "bold"
  | "italic"
  | "underline"
  | "strike"
  | "code"
  | "link"
  | "heading"
  | "list"
  | "task";

const ISSUE = /\b[A-Z][A-Z0-9]{1,9}-\d+\b/g;
const PULL = /\bPR #(\d+)\b/g;
const WIKI = /\[\[([^[\]\n]+)\]\]/g;
const UNDERLINE = /<u>(.+?)<\/u>/g;
const KEYWORDS =
  /\b(if|else|for|while|do|return|switch|case|break|continue|const|let|var|function|class|struct|enum|typedef|static|void|int|char|bool|float|double|uint8_t|uint16_t|uint32_t|int32_t|size_t|true|false|null|NULL|import|from|export|def|async|await|new|try|catch|throw|public|private|fn|pub|use|impl|match|mut)\b/g;
const IMAGE_SRC = /^(https?:|data:image\/)/;
/** A line that holds only `#tags`. */
export const TAG_LINE = /^\s*(#\p{L}[\p{L}\p{N}_\-/]*\s*)+$/u;

const hide = Decoration.replace({});
const mark = (className: string) => Decoration.mark({ class: className });
const line = (className: string) => Decoration.line({ class: className });

class TickWidget extends WidgetType {
  constructor(readonly done: boolean) {
    super();
  }
  override eq(other: TickWidget): boolean {
    return other.done === this.done;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("span");
    box.className = "cm-tick";
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.done));
    box.setAttribute("aria-label", t("Done"));
    box.addEventListener("mousedown", (event) => {
      event.preventDefault();
      if (view.state.readOnly) return;
      toggleTaskAt(view, view.posAtDOM(box));
    });
    return box;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

class BulletWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const dot = document.createElement("span");
    dot.className = "cm-bullet";
    return dot;
  }
}

class CodeHeadWidget extends WidgetType {
  constructor(
    readonly language: string,
    readonly code: string,
  ) {
    super();
  }
  override eq(other: CodeHeadWidget): boolean {
    return other.language === this.language && other.code === this.code;
  }
  toDOM(): HTMLElement {
    const head = document.createElement("span");
    head.className = "cm-codehead";
    const name = document.createElement("span");
    name.className = "cm-codelang";
    name.textContent = this.language === "log" ? t("serial log") : this.language;
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "cm-codecopy";
    copy.title = t("Copy");
    copy.setAttribute("aria-label", t("Copy"));
    copy.innerHTML = COPY_ICON;
    copy.addEventListener("mousedown", (event) => {
      event.preventDefault();
      void navigator.clipboard?.writeText(this.code).then(() => {
        copy.dataset.done = "";
        window.setTimeout(() => delete copy.dataset.done, 1200);
      });
    });
    head.append(name, copy);
    return head;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly caption: string,
  ) {
    super();
  }
  override eq(other: ImageWidget): boolean {
    return other.src === this.src && other.caption === this.caption;
  }
  toDOM(): HTMLElement {
    const figure = document.createElement("figure");
    figure.className = "cm-figure";
    const image = document.createElement("img");
    image.src = this.src;
    image.alt = this.caption;
    image.loading = "lazy";
    figure.append(image);
    if (this.caption) {
      const caption = document.createElement("figcaption");
      caption.textContent = this.caption;
      figure.append(caption);
    }
    return figure;
  }
}

class ReferenceWidget extends WidgetType {
  constructor(
    readonly kind: "issue" | "pull",
    readonly id: string,
    readonly open: NoteEditorHooks["reference"],
  ) {
    super();
  }
  override eq(other: ReferenceWidget): boolean {
    return other.kind === this.kind && other.id === this.id;
  }
  toDOM(): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "cm-ref";
    chip.dataset.kind = this.kind;
    chip.innerHTML = this.kind === "issue" ? JIRA_ICON : PULL_ICON;
    chip.append(this.kind === "issue" ? this.id : `#${this.id}`);
    chip.addEventListener("mousedown", (event) => {
      event.preventDefault();
      this.open(this.kind, this.id);
    });
    return chip;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const COPY_ICON = svg(
  '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
);
const JIRA_ICON = svg('<path d="M12 3 21 12 12 21 3 12z"/><path d="m12 8 4 4-4 4-4-4z"/>');
const PULL_ICON = svg(
  '<circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/><path d="M6 8v8M18 16V9a3 3 0 0 0-3-3h-3"/>',
);

/** Whether a selection range reaches into `from`–`to`: there the Markdown shows as written. */
function touches(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((range) => range.from <= to && range.to >= from);
}

/** The words of one code line, coloured: keywords, numbers, strings, calls and comments; log lines by level. */
function codeTokens(text: string, from: number, language: string, out: Range<Decoration>[]): void {
  if (language === "log") {
    const level = /^[IWED]\b|^[IWED] \(/.exec(text)?.[0]?.[0];
    if (level) out.push(mark(`cm-log-${level}`).range(from, from + text.length));
    return;
  }
  const comment = /\/\/.*$|#(?!include|define|if|endif|pragma).*$|--\s.*$/.exec(text);
  const end = comment ? comment.index : text.length;
  const body = text.slice(0, end);
  const spans: [number, number, string][] = [];
  for (const match of body.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g))
    spans.push([match.index, match.index + match[0].length, "cm-tok-str"]);
  const free = (at: number, to: number) => !spans.some(([a, b]) => at < b && to > a);
  for (const match of body.matchAll(KEYWORDS))
    if (free(match.index, match.index + match[0].length))
      spans.push([match.index, match.index + match[0].length, "cm-tok-kw"]);
  for (const match of body.matchAll(/\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b/g))
    if (free(match.index, match.index + match[0].length))
      spans.push([match.index, match.index + match[0].length, "cm-tok-num"]);
  for (const match of body.matchAll(/\b([A-Za-z_]\w*)(?=\()/g))
    if (free(match.index, match.index + match[0].length))
      spans.push([match.index, match.index + match[0].length, "cm-tok-fn"]);
  if (comment) spans.push([end, text.length, "cm-tok-cm"]);
  spans.sort((a, b) => a[0] - b[0]);
  for (const [a, b, className] of spans) out.push(mark(className).range(from + a, from + b));
}

function decorate(view: EditorView, hooks: NoteEditorHooks): DecorationSet {
  const { state } = view;
  const doc: Text = state.doc;
  const out: Range<Decoration>[] = [];
  /** Code, where nothing else is drawn. */
  const code: [number, number][] = [];
  const tree = syntaxTree(state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;
        if (name === "FencedCode") {
          code.push([node.from, node.to]);
          const first = doc.lineAt(node.from);
          const last = doc.lineAt(node.to);
          const info = node.node.getChild("CodeInfo");
          const language = info ? doc.sliceString(info.from, info.to).trim().toLowerCase() : "";
          const text = node.node.getChild("CodeText");
          const body = text ? doc.sliceString(text.from, text.to) : "";
          const open = touches(state, node.from, node.to);
          for (let n = first.number; n <= last.number; n++) {
            const row = doc.line(n);
            const edge = n === first.number ? " cm-code-first" : n === last.number ? " cm-code-last" : "";
            out.push(line(`cm-code${edge}`).range(row.from));
            if (n > first.number && (n < last.number || !/^\s*(```|~~~)/.test(row.text)))
              codeTokens(row.text, row.from, language, out);
          }
          if (!open) {
            out.push(
              Decoration.replace({ widget: new CodeHeadWidget(language, body) }).range(first.from, first.to),
            );
            if (last.number > first.number && /^\s*(```|~~~)\s*$/.test(last.text))
              out.push(hide.range(last.from, last.to));
          }
          return false;
        }
        if (name === "InlineCode") {
          code.push([node.from, node.to]);
          out.push(mark("cm-inline-code").range(node.from, node.to));
          if (!touches(state, node.from, node.to))
            for (const part of node.node.getChildren("CodeMark")) out.push(hide.range(part.from, part.to));
          return false;
        }
        const heading = /^ATXHeading(\d)$/.exec(name);
        if (heading) {
          const row = doc.lineAt(node.from);
          out.push(line(`cm-h cm-h${heading[1]}`).range(row.from));
          const head = node.node.getChild("HeaderMark");
          if (head) {
            const end = Math.min(head.to + 1, row.to);
            const here = touches(state, row.from, row.to);
            out.push(mark(here ? "cm-hmark cm-hmark-here" : "cm-hmark").range(head.from, end));
          }
          return;
        }
        if (name === "Task") {
          const row = doc.lineAt(node.from);
          const marker = node.node.getChild("TaskMarker");
          if (!marker) return;
          const done = /x/i.test(doc.sliceString(marker.from, marker.to));
          out.push(line(done ? "cm-task cm-task-done" : "cm-task").range(row.from));
          // The list's dash and the box together become one checkbox.
          const item = node.node.parent;
          const dash = item?.getChild("ListMark");
          const start = dash ? dash.from : marker.from;
          const end = Math.min(marker.to + 1, row.to);
          if (!touches(state, start, marker.to))
            out.push(Decoration.replace({ widget: new TickWidget(done) }).range(start, end));
          return;
        }
        if (name === "ListMark") {
          const item = node.node.parent;
          if (item?.getChild("Task")) return;
          const list = item?.parent?.name;
          const row = doc.lineAt(node.from);
          out.push(line("cm-li").range(row.from));
          if (list === "BulletList" && !touches(state, node.from, node.to + 1))
            out.push(
              Decoration.replace({ widget: new BulletWidget() }).range(
                node.from,
                Math.min(node.to + 1, row.to),
              ),
            );
          return;
        }
        if (name === "Blockquote") {
          for (let n = doc.lineAt(node.from).number; n <= doc.lineAt(node.to).number; n++)
            out.push(line("cm-quote").range(doc.line(n).from));
          return;
        }
        if (name === "QuoteMark") {
          out.push(mark("cm-quote-mark").range(node.from, node.to));
          return;
        }
        if (name === "StrongEmphasis" || name === "Emphasis" || name === "Strikethrough") {
          const className =
            name === "StrongEmphasis" ? "cm-strong" : name === "Emphasis" ? "cm-em" : "cm-strike";
          out.push(mark(className).range(node.from, node.to));
          if (!touches(state, node.from, node.to))
            for (const part of node.node.getChildren(
              name === "Strikethrough" ? "StrikethroughMark" : "EmphasisMark",
            ))
              out.push(hide.range(part.from, part.to));
          return;
        }
        if (name === "Image") {
          const row = doc.lineAt(node.from);
          const url = node.node.getChild("URL");
          const src = url ? doc.sliceString(url.from, url.to) : "";
          const whole = row.text.trim() === doc.sliceString(node.from, node.to).trim();
          if (whole && IMAGE_SRC.test(src) && !touches(state, row.from, row.to)) {
            const text = doc.sliceString(node.from, node.to);
            const caption = /^!\[([^\]]*)\]/.exec(text)?.[1] ?? "";
            out.push(Decoration.replace({ widget: new ImageWidget(src, caption) }).range(row.from, row.to));
          } else out.push(mark("cm-image-src").range(node.from, node.to));
          return false;
        }
        if (name === "Link") {
          out.push(mark("cm-link").range(node.from, node.to));
          if (!touches(state, node.from, node.to)) {
            const marks = node.node.getChildren("LinkMark");
            const open = marks[0];
            const close = marks[1];
            if (open) out.push(hide.range(open.from, open.to));
            if (close) out.push(hide.range(close.from, node.to));
          }
          return false;
        }
        if (name === "HorizontalRule") {
          out.push(line("cm-rule").range(doc.lineAt(node.from).from));
          return;
        }
      },
    });
  }

  // Wiki links, references, tags and underlines: found in the text, outside code.
  const inCode = (from: number, to: number) => code.some(([a, b]) => from < b && to > a);
  for (const { from, to } of view.visibleRanges) {
    for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
      const row = doc.line(n);
      if (inCode(row.from, row.to) && code.some(([a, b]) => a <= row.from && b >= row.to)) continue;
      const text = row.text;
      for (const match of text.matchAll(WIKI)) {
        const a = row.from + match.index;
        const b = a + match[0].length;
        if (inCode(a, b)) continue;
        out.push(
          Decoration.mark({ class: "cm-wiki", attributes: { "data-title": match[1] as string } }).range(a, b),
        );
        if (!touches(state, a, b)) {
          out.push(hide.range(a, a + 2));
          out.push(hide.range(b - 2, b));
        }
      }
      for (const match of text.matchAll(UNDERLINE)) {
        const a = row.from + match.index;
        const b = a + match[0].length;
        if (inCode(a, b)) continue;
        out.push(mark("cm-underline").range(a, b));
        if (!touches(state, a, b)) {
          out.push(hide.range(a, a + 3));
          out.push(hide.range(b - 4, b));
        }
      }
      for (const match of text.matchAll(ISSUE)) {
        const a = row.from + match.index;
        const b = a + match[0].length;
        if (inCode(a, b) || touches(state, a, b)) continue;
        out.push(
          Decoration.replace({ widget: new ReferenceWidget("issue", match[0], hooks.reference) }).range(a, b),
        );
      }
      for (const match of text.matchAll(PULL)) {
        const a = row.from + match.index;
        const b = a + match[0].length;
        if (inCode(a, b) || touches(state, a, b)) continue;
        out.push(
          Decoration.replace({
            widget: new ReferenceWidget("pull", match[1] as string, hooks.reference),
          }).range(a, b),
        );
      }
      if (/^\s*#{1,6}\s/.test(text) && !text.includes(" #")) continue;
      // A line of tags only reads as the note's tag chips, as Bear shows them under the title.
      const chips = TAG_LINE.test(text) && !touches(state, row.from, row.to);
      if (chips) out.push(line("cm-tagline").range(row.from));
      for (const match of text.matchAll(NOTE_TAG)) {
        const a = row.from + match.index;
        const b = a + match[0].length;
        if (inCode(a, b)) continue;
        const tag = match[1] as string;
        out.push(
          Decoration.mark({
            class: chips ? "cm-tag cm-tag-chip" : "cm-tag",
            attributes: { "data-tag": tag, style: `--tc: ${tagColour(tag)}` },
          }).range(a, b),
        );
      }
    }
  }
  return Decoration.set(out, true);
}

/** Ticks or unticks the checklist box of the line at `pos`. */
function toggleTaskAt(view: EditorView, pos: number): boolean {
  const row = view.state.doc.lineAt(pos);
  const box = /^(\s*[-*+] \[)([ xX])\]/.exec(row.text);
  if (!box) return false;
  const at = row.from + (box[1] as string).length;
  view.dispatch({ changes: { from: at, to: at + 1, insert: box[2] === " " ? "x" : " " } });
  return true;
}

/** Wraps each selection in `open`/`close`, or takes them off when already there. */
function wrap(view: EditorView, open: string, close = open): boolean {
  const { state } = view;
  view.dispatch(
    state.changeByRange((range) => {
      const before = state.sliceDoc(range.from - open.length, range.from);
      const after = state.sliceDoc(range.to, range.to + close.length);
      if (before === open && after === close)
        return {
          changes: [
            { from: range.from - open.length, to: range.from },
            { from: range.to, to: range.to + close.length },
          ],
          range: EditorSelection.range(range.from - open.length, range.to - open.length),
        };
      return {
        changes: [
          { from: range.from, insert: open },
          { from: range.to, insert: close },
        ],
        range: EditorSelection.range(range.from + open.length, range.to + open.length),
      };
    }),
  );
  view.focus();
  return true;
}

const PREFIX = /^(\s*)(#{1,6} |[-*+] \[[ xX]\] |[-*+] |\d+\. )?/;

/** Sets each selected line's start to `prefix`, or takes it off when every line already has it. */
function linePrefix(view: EditorView, prefix: string): boolean {
  const { state } = view;
  const rows = new Map<number, { from: number; text: string }>();
  for (const range of state.selection.ranges)
    for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n++) {
      const row = state.doc.line(n);
      rows.set(n, { from: row.from, text: row.text });
    }
  const same = (text: string) => {
    const current = PREFIX.exec(text)?.[2] ?? "";
    return prefix === "- [ ] " ? /^[-*+] \[[ xX]\] $/.test(current) : current === prefix;
  };
  const all = [...rows.values()].every((row) => same(row.text));
  view.dispatch({
    changes: [...rows.values()].map((row) => {
      const match = PREFIX.exec(row.text) as RegExpExecArray;
      const indent = (match[1] as string).length;
      const current = match[2] ?? "";
      return { from: row.from + indent, to: row.from + indent + current.length, insert: all ? "" : prefix };
    }),
  });
  view.focus();
  return true;
}

/** One of the formatting bar's changes. */
export function formatNote(view: EditorView, format: NoteFormat): boolean {
  if (view.state.readOnly) return false;
  switch (format) {
    case "bold":
      return wrap(view, "**");
    case "italic":
      return wrap(view, "_");
    case "underline":
      return wrap(view, "<u>", "</u>");
    case "strike":
      return wrap(view, "~~");
    case "code": {
      const { main } = view.state.selection;
      const several = view.state.doc.lineAt(main.from).number !== view.state.doc.lineAt(main.to).number;
      return several ? wrap(view, "```\n", "\n```") : wrap(view, "`");
    }
    case "link": {
      const { state } = view;
      view.dispatch(
        state.changeByRange((range) => {
          const text = state.sliceDoc(range.from, range.to);
          const insert = `[${text}](https://)`;
          const url = range.from + text.length + 3;
          return {
            changes: { from: range.from, to: range.to, insert },
            range: EditorSelection.range(url, url + 8),
          };
        }),
      );
      view.focus();
      return true;
    }
    case "heading":
      return linePrefix(view, "## ");
    case "list":
      return linePrefix(view, "- ");
    case "task":
      return linePrefix(view, "- [ ] ");
  }
}

/** Puts text at the cursor, on a line of its own when it is a block (an image, a table). */
export function insertBlock(view: EditorView, text: string): void {
  const { main } = view.state.selection;
  const row = view.state.doc.lineAt(main.head);
  const lead = row.text.trim() === "" ? "" : "\n";
  const insert = `${lead}${text}\n`;
  view.dispatch({
    changes: { from: row.to, insert },
    selection: { anchor: row.to + insert.length },
    scrollIntoView: true,
  });
  view.focus();
}

/** The editor in `parent` for `text`. */
export function createNoteEditor(
  parent: HTMLElement,
  text: string,
  options: { readOnly: boolean; placeholder: string; hooks: NoteEditorHooks },
): { view: EditorView; setReadOnly(readOnly: boolean): void } {
  const { hooks } = options;
  const editable = new Compartment();
  const live = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = decorate(view, hooks);
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.focusChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        )
          this.decorations = decorate(update.view, hooks);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
  const keys: KeyBinding[] = [
    { key: "Mod-b", run: (view) => formatNote(view, "bold") },
    { key: "Mod-i", run: (view) => formatNote(view, "italic") },
    { key: "Mod-u", run: (view) => formatNote(view, "underline") },
    { key: "Mod-e", run: (view) => formatNote(view, "code") },
    { key: "Mod-Enter", run: (view) => toggleTaskAt(view, view.state.selection.main.head) },
    {
      key: "Mod-s",
      run: () => {
        hooks.save();
        return true;
      },
    },
  ];
  const reportSelection = (view: EditorView) => {
    const { main } = view.state.selection;
    if (main.empty || !view.hasFocus) return hooks.select(undefined);
    const start = view.coordsAtPos(main.from);
    const end = view.coordsAtPos(main.to);
    if (!start || !end) return hooks.select(undefined);
    hooks.select({
      left: Math.min(start.left, end.left),
      right: Math.max(start.right, end.right),
      top: Math.min(start.top, end.top),
      bottom: Math.max(start.bottom, end.bottom),
    });
  };
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        history(),
        markdown({ base: markdownLanguage, completeHTMLTags: false }),
        keymap.of([...keys, indentWithTab, ...historyKeymap, ...defaultKeymap]),
        EditorView.lineWrapping,
        placeholder(options.placeholder),
        editable.of([EditorState.readOnly.of(options.readOnly), EditorView.editable.of(!options.readOnly)]),
        live,
        EditorView.contentAttributes.of({ spellcheck: "false", "aria-label": t("Note text") }),
        EditorView.domEventHandlers({
          mousedown(event) {
            const target = event.target as HTMLElement;
            const wiki = target.closest<HTMLElement>(".cm-wiki");
            if (wiki?.dataset.title && !event.shiftKey) {
              event.preventDefault();
              hooks.wiki(wiki.dataset.title);
              return true;
            }
            const tag = target.closest<HTMLElement>(".cm-tag");
            if (tag?.dataset.tag && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              hooks.tag(tag.dataset.tag);
              return true;
            }
            return false;
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) hooks.change(update.state.doc.toString());
          if (update.selectionSet || update.focusChanged || update.geometryChanged)
            reportSelection(update.view);
        }),
      ],
    }),
  });
  return {
    view,
    setReadOnly: (readOnly) =>
      view.dispatch({
        effects: editable.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      }),
  };
}

/** Replaces the whole text, as when the saved note is chosen over the draft; not added to undo. */
export function replaceText(view: EditorView, text: string): void {
  if (view.state.doc.toString() === text) return;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}
