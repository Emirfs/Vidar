# How are diagrams drawn and documents saved as PDF?

An answer or a document can carry a diagram written as text, and any answer or document can be saved as a
PDF. Both live in the one Markdown renderer every chat, run and document uses
(`apps/desktop/src/markdown.tsx`).

## A fence becomes a picture
Write a code fence whose language is `mermaid`:

````markdown
```mermaid
flowchart LR
  A[Start] --> B{Valid?}
  B -- yes --> C[Diagram]
```
````

1. **The renderer spots the fence.** `react-markdown` turns every fence into `<pre><code class="language-…">`.
   cockpit's `pre` component (`useMarkdownComponents`) looks at the `code` inside: `language-mermaid` goes to
   `MermaidDiagram` (`apps/desktop/src/Mermaid.tsx`) with the fence's text; any other fence stays an ordinary
   code block with its Copy button.
2. **Mermaid is fetched only now.** The Mermaid library is large, so it is not part of the app's main
   bundle. `renderMermaid` loads it with a dynamic `import("mermaid")` the first time a diagram appears;
   Vite puts it in its own files, and every later diagram reuses the loaded copy.
3. **Mermaid draws an SVG.** It runs with `securityLevel: "strict"`: labels cannot carry scripts, click
   handlers or raw HTML, and the SVG is cleaned before cockpit puts it on the page. Mermaid's settings are
   global, so cockpit draws one diagram at a time; each one first sets the theme it wants.
4. **It follows the app's theme.** The app keeps its theme on `<html data-theme>`. The diagram watches that
   attribute and draws itself again in Mermaid's `dark` or `default` theme when you switch.
5. **Wrong text stays readable.** If Mermaid cannot parse the fence, you see the fence as a normal code block
   with one red line under it: "Diagram not drawn: Parse error on line 3". While an answer is still
   streaming the fence is half-written, so the diagram waits until the text holds still for 200 ms before
   it tries.

The desktop app's security policy (`tauri.conf.json`) did not have to change: Mermaid's SVG carries its own
`<style>`, which `style-src 'unsafe-inline'` already allows, and Mermaid needs no `eval`, so scripts stay
limited to the app's own files.

## Saving as PDF
There is no PDF library in cockpit. The system print dialog already makes PDFs: pick "Save as PDF" or
"Microsoft Print to PDF" as the printer.

"Save as PDF" sits under every answer (next to Copy and Read aloud) and in a document's header bar. It
calls `printMarkdown(content, title)`:

1. **Copy just that content.** The answer's or the document's rendered Markdown is copied into a new
   `<div id="print-root">` at the end of the page.
2. **Draw the diagrams again, in light.** Paper is white, so every diagram in the copy is drawn again in
   Mermaid's light theme, and `#print-root` keeps the light colour tokens even when the app is dark.
3. **Hide the app for this print.** `<html>` gets the class `printing`. The print styles at the end of
   `styles.css` then hide everything in `<body>` except `#print-root`, hide the Copy buttons, let long code
   lines wrap (paper cannot scroll) and keep diagrams, code blocks and table rows from breaking across pages.
4. **Name it and print.** The window title becomes the document's file name (or the answer's first line),
   because the dialog suggests the title as the PDF's name. `window.print()` opens the dialog.
5. **Tidy up.** When the dialog closes (`afterprint`), the class, the copy and the old title go away.

Plain Ctrl+P is not touched: without the `printing` class it prints the window as it is.
