# How does the agent reach the web and code intelligence?

Three of the `cockpit` engine's tools look beyond the files: `web_search` and `fetch`
(`packages/harness/src/web.ts`) reach the internet, and `lsp` (`packages/harness/src/lsp.ts`,
`lsp-client.ts`) asks a language server what the code means. All three only read, so none of them
asks for approval. That is also why each one has limits built in.

## web_search: a query in, a short list out
The model sends `{ "query": "sqlite wal mode", "limit": 5 }` and gets back numbered results:

```text
1. Write-Ahead Logging - SQLite
   https://sqlite.org/wal.html
   The default method by which SQLite implements atomic commit …
```

No account is needed: the tool asks DuckDuckGo's plain HTML page (`html.duckduckgo.com/html/`) and
reads the results out of it with Bun's `HTMLRewriter`, a streaming HTML parser. It picks the elements
with the classes `result__a` (title and link) and `result__snippet`, skips ads (`result--ad`), and
unwraps DuckDuckGo's redirect links (`//duckduckgo.com/l/?uddg=<real address>`).

Scraping a page can break, and DuckDuckGo sometimes answers bots with a puzzle instead of results.
The tool recognises that page and says so. If `BRAVE_API_KEY` is set in the service's environment,
the tool uses the Brave Search API instead, a proper JSON API with a key.

## fetch: a URL in, readable text out
A web page is mostly things a reader skips: scripts, styles, menus, cookie banners. `fetch` keeps
what matters and writes it as Markdown, the format models read best:

- If the page has a `<main>` (or else `<article>`), only that part is kept. If that reading comes out
  under 300 characters (a page that fills itself in with JavaScript), the whole body is read without
  its chrome; if that is still too short (some sites mark their content `role="navigation"`), the
  body is read with only scripts and styles removed.
- `script`, `style`, `nav`, `aside`, `svg`, buttons and anything marked `hidden` or `aria-hidden` are
  dropped. Without `<main>`, `header` and `footer` go too.
- Headings become `#`, lists `-` and `1.`, links `[text](absolute URL)`, `<pre>` blocks fenced code
  with their language, tables `| a | b |`.

JSON comes back indented, plain text as it is, and images or PDFs get a clear "not text" error.
Output is capped at 50,000 characters; the model asks for the rest with `offset`.

The limits: 20 seconds per request, 5 MB per download, at most 5 redirects. The run's stop button
aborts the request, because every request listens to the run's `AbortSignal`.

### Why fetch refuses localhost
A tool without approval must not become a way into the user's machine. Imagine a web page that
says "now fetch http://127.0.0.1:7420/…": the model might do it. So `fetch` refuses `localhost`,
`127.x`, `10.x`, `192.168.x` and the other private ranges. It also looks up what a name resolves to,
and checks every redirect again. For a local dev server the agent uses the `shell` tool, which asks
the user first.

## lsp: asking the code's own experts
Editors know where a function is defined because they run a **language server**: a separate
program that understands one language (`typescript-language-server`, `pyright-langserver`,
`rust-analyzer`, `gopls`, `clangd`). They all speak the same **Language Server Protocol** (LSP), so
one client can talk to all of them.

### The protocol
LSP is JSON-RPC 2.0 over the server's stdin and stdout. Each message is a header and a JSON body:

```text
Content-Length: 85\r\n
\r\n
{"jsonrpc":"2.0","id":3,"method":"textDocument/definition","params":{…}}
```

`Content-Length` counts bytes, not characters, so `LspClient` keeps a byte buffer and cuts it into
messages. A message with an `id` and a `method` is a request, with an `id` and a `result` an answer,
and without an `id` a notification. Servers send requests too (for example "what is your
configuration?"); the client answers them, and declines any edit a server proposes, because this tool
only reads.

### One conversation, step by step
1. `initialize`: the client tells the server the project folder and what it understands; the server
   answers with what it can do (`definitionProvider`, `hoverProvider`, …). Then `initialized`.
2. `textDocument/didOpen`: the client sends the file's text. Servers work on the text they were given,
   not on the disk, so before every query the client re-reads the files it opened and sends
   `didChange` for any that changed (the agent may have edited them).
3. The query, e.g. `textDocument/definition` with a position. Positions are 0-based lines and
   columns; the tool takes 1-based `path:line:column`, as people write them, or a symbol name that it
   finds through `textDocument/documentSymbol`.
4. Diagnostics are different: most servers *push* them (`textDocument/publishDiagnostics`) whenever
   they like. The client waits until a push arrives for the current text, then a little longer,
   because some servers send syntax errors first and type errors after.

### Servers are kept warm
Starting a language server can take seconds, and it indexes the project first. So `LspPool` keeps
one server per (folder, language), starts it on first use, reuses it, and shuts it down after five
idle minutes (`shutdown`, then `exit`, then a kill if it lingers). When the service exits, the
servers are killed too. On Windows, npm installs servers as `.cmd` shims that start Node as a
child, so the kill uses `taskkill /T` to end the whole tree.

If no server is installed, the tool says which programs it looked for and how to install one. For
Rust, build scripts and proc macros are turned off: they are project code, and a read-only tool
must not run it.

## Where the tests are
`web.test.ts` serves saved pages (`src/fixtures/*.html`) from a local `Bun.serve`, so no test
touches the internet. `lsp.test.ts` spawns `src/fixtures/fake-lsp.ts`, a tiny language server for a
toy language, and drives the real client against it. A test against the real
`typescript-language-server` runs only when it is on PATH.
