/**
 * A tiny language server for tests, run with `bun`. It speaks LSP over stdio for a toy language: `def name`
 * declares a symbol, any other mention of the name refers to it, and every line containing "oops" is an
 * error. Diagnostics are pushed twice (empty first, then the real ones), like servers that report syntax
 * before types.
 */

export {};

/** Only the fields this server reads; the client under test is trusted to send them. */
type Params = {
  textDocument: { uri: string; text: string };
  position: { line: number; character: number };
  contentChanges: { text: string }[];
};
type Message = { id?: number | string; method?: string; params: Params; result?: unknown };

const documents = new Map<string, string>();
let configurationAnswered = false;
let nextId = 1000;

function send(message: object): void {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8");
  process.stdout.write(`Content-Length: ${body.byteLength}\r\n\r\n`);
  process.stdout.write(body);
}

function wordAt(text: string, line: number, character: number): string {
  const row = text.split(/\r?\n/)[line] ?? "";
  let start = character;
  let end = character;
  while (start > 0 && /\w/.test(row[start - 1] ?? "")) start--;
  while (end < row.length && /\w/.test(row[end] ?? "")) end++;
  return row.slice(start, end);
}

function occurrences(text: string, word: string): { line: number; character: number }[] {
  const found: { line: number; character: number }[] = [];
  for (const [line, row] of text.split(/\r?\n/).entries()) {
    for (const match of row.matchAll(new RegExp(`\\b${word}\\b`, "g"))) {
      found.push({ line, character: match.index ?? 0 });
    }
  }
  return found;
}

function range(line: number, character: number, length: number) {
  return { start: { line, character }, end: { line, character: character + length } };
}

function publish(uri: string): void {
  const text = documents.get(uri) ?? "";
  send({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [] } });
  setTimeout(() => {
    const diagnostics = text.split(/\r?\n/).flatMap((row, line) => {
      const at = row.indexOf("oops");
      return at === -1
        ? []
        : [{ range: range(line, at, 4), severity: 1, source: "toy", code: "T1", message: "oops found" }];
    });
    send({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics } });
  }, 100);
}

function handle(message: Message): void {
  const { id, method, params } = message;
  if (method === undefined) {
    // An answer to our workspace/configuration request.
    if (Array.isArray(message.result)) configurationAnswered = true;
    return;
  }
  switch (method) {
    case "initialize":
      send({
        id,
        result: {
          capabilities: {
            textDocumentSync: 1,
            definitionProvider: true,
            referencesProvider: true,
            hoverProvider: true,
            documentSymbolProvider: true,
          },
          serverInfo: { name: "fake-lsp" },
        },
      });
      return;
    case "initialized":
      send({ id: nextId++, method: "workspace/configuration", params: { items: [{ section: "toy" }] } });
      send({ method: "window/logMessage", params: { type: 3, message: "fake-lsp ready" } });
      return;
    case "textDocument/didOpen":
      documents.set(params.textDocument.uri, params.textDocument.text);
      publish(params.textDocument.uri);
      return;
    case "textDocument/didChange":
      documents.set(params.textDocument.uri, params.contentChanges[0]?.text ?? "");
      publish(params.textDocument.uri);
      return;
    case "textDocument/didClose":
      documents.delete(params.textDocument.uri);
      return;
    case "textDocument/definition": {
      const uri = params.textDocument.uri;
      const text = documents.get(uri) ?? "";
      const word = wordAt(text, params.position.line, params.position.character);
      const lines = text.split(/\r?\n/);
      const declaration = lines.findIndex((row) => row.trim() === `def ${word}`);
      const character = (lines[declaration] ?? "").indexOf(word);
      send({
        id,
        result: declaration === -1 ? null : [{ uri, range: range(declaration, character, word.length) }],
      });
      return;
    }
    case "textDocument/references": {
      const uri = params.textDocument.uri;
      const text = documents.get(uri) ?? "";
      const word = wordAt(text, params.position.line, params.position.character);
      send({
        id,
        result: occurrences(text, word).map((at) => ({
          uri,
          range: range(at.line, at.character, word.length),
        })),
      });
      return;
    }
    case "textDocument/hover": {
      const text = documents.get(params.textDocument.uri) ?? "";
      const word = wordAt(text, params.position.line, params.position.character);
      const note = configurationAnswered ? " (configuration answered)" : "";
      send({ id, result: { contents: { kind: "markdown", value: `**${word}**: a toy symbol${note}` } } });
      return;
    }
    case "textDocument/documentSymbol": {
      const text = documents.get(params.textDocument.uri) ?? "";
      const symbols = text.split(/\r?\n/).flatMap((row, line) => {
        const match = /^(\s*)def (\w+)/.exec(row);
        if (match === null) return [];
        const name = match[2] ?? "";
        const character = row.indexOf(name, (match[1] ?? "").length + 4);
        return [
          {
            name,
            kind: 12,
            detail: "toy",
            range: range(line, 0, row.length),
            selectionRange: range(line, character, name.length),
          },
        ];
      });
      send({ id, result: symbols });
      return;
    }
    case "toy/crash":
      process.exit(3);
      return;
    case "shutdown":
      send({ id, result: null });
      return;
    case "exit":
      process.exit(0);
      return;
    default:
      if (id !== undefined) send({ id, error: { code: -32601, message: `unknown method ${method}` } });
  }
}

let buffer = Buffer.alloc(0);
for await (const chunk of Bun.stdin.stream()) {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) break;
    const length = Number(/content-length:\s*(\d+)/i.exec(buffer.subarray(0, headerEnd).toString())?.[1]);
    if (buffer.length < headerEnd + 4 + length) break;
    const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString("utf8");
    buffer = buffer.subarray(headerEnd + 4 + length);
    handle(JSON.parse(body) as Message);
  }
}
