import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Server } from "bun";
import { ToolError } from "./paths.ts";
import type { HarnessTool, ToolArgs, ToolContext } from "./tools.ts";
import { htmlToMarkdown, webTools } from "./web.ts";

const fixtures = join(import.meta.dir, "fixtures");
let server: Server<undefined>;
let base: string;
let braveQuery: { q: string | null; count: string | null; token: string | null } | undefined;
/** Resolved when `/slow` has a request waiting, so a test can abort it mid-flight. */
let slowArrived = Promise.withResolvers<void>();

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      const html = (name: string, status = 200) =>
        new Response(Bun.file(join(fixtures, name)), {
          status,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      switch (url.pathname) {
        case "/html/":
          return url.searchParams.get("q") === "blocked"
            ? html("duckduckgo-anomaly.html", 202)
            : html("duckduckgo.html");
        case "/brave":
          braveQuery = {
            q: url.searchParams.get("q"),
            count: url.searchParams.get("count"),
            token: request.headers.get("x-subscription-token"),
          };
          return Response.json({
            web: {
              results: [
                {
                  title: "Write-Ahead Logging - <strong>SQLite</strong>",
                  url: "https://sqlite.org/wal.html",
                  description: "A new &quot;Write-Ahead Log&quot; option.",
                },
              ],
            },
          });
        case "/docs/wal":
          return html("article.html");
        case "/old":
          return Response.redirect(`${base}/docs/wal`, 301);
        case "/loop":
          return new Response(null, { status: 302, headers: { Location: "/loop" } });
        case "/data.json":
          return Response.json({ name: "cockpit", tools: ["fetch"] });
        case "/big.txt":
          return new Response("x".repeat(60_000), { headers: { "Content-Type": "text/plain" } });
        case "/logo.png":
          return new Response(new Uint8Array([137, 80, 78, 71]), {
            headers: { "Content-Type": "image/png" },
          });
        case "/slow": {
          slowArrived.resolve();
          const { promise, resolve } = Promise.withResolvers<void>();
          request.signal.addEventListener("abort", () => resolve());
          await promise;
          return new Response("late");
        }
        default:
          return new Response("<html><body><main><h1>Not here</h1></main></body></html>", {
            status: 404,
            headers: { "Content-Type": "text/html" },
          });
      }
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

function context(signal = new AbortController().signal): ToolContext {
  return { root: process.cwd(), signal, beforeWrite: async () => {} };
}

function tool(name: string, env: Record<string, string | undefined> = {}): HarnessTool {
  const found = webTools({
    duckDuckGoUrl: `${base}/html/`,
    braveUrl: `${base}/brave`,
    env,
    allowPrivateHosts: true,
  }).find((candidate) => candidate.definition.name === name);
  if (found === undefined) throw new Error(`no tool ${name}`);
  return found;
}

async function run(name: string, args: ToolArgs, env?: Record<string, string>) {
  return (await tool(name, env).prepare(args, context())).run();
}

describe("web_search", () => {
  test("parses DuckDuckGo results, unwraps their links and skips ads", async () => {
    const { ok, output } = await run("web_search", { query: "sqlite wal mode" });
    expect(ok).toBe(true);
    expect(output).toBe(
      [
        "1. Write-Ahead Logging - SQLite",
        "   https://sqlite.org/wal.html",
        '   The default method by which SQLite implements atomic commit and rollback is a rollback journal. Beginning with version 3.7.0 (2010-07-21), a new "Write-Ahead Log" option (hereafter referred to as "WAL") is available.',
        "",
        "2. What's WAL mode & why use it?",
        "   https://www.example.com/blog/sqlite-wal?ref=ddg&lang=en",
        "   Readers don't block writers, and writers don't block readers.",
        "",
        "3. PRAGMA journal_mode",
        "   https://docs.example.org/pragma#journal_mode",
      ].join("\n"),
    );
  });

  test("limit cuts the list", async () => {
    const { output } = await run("web_search", { query: "sqlite wal mode", limit: 1 });
    expect(output.split("\n")[0]).toBe("1. Write-Ahead Logging - SQLite");
    expect(output).not.toContain("2.");
  });

  test("a DuckDuckGo bot check becomes a clear error", async () => {
    await expect(run("web_search", { query: "blocked" })).rejects.toThrow(/bot check.*BRAVE_API_KEY/);
  });

  test("uses the Brave Search API when BRAVE_API_KEY is set", async () => {
    const { output } = await run(
      "web_search",
      { query: "sqlite wal", limit: 3 },
      { BRAVE_API_KEY: "test-key" },
    );
    expect(braveQuery).toEqual({ q: "sqlite wal", count: "3", token: "test-key" });
    expect(output).toBe(
      '1. Write-Ahead Logging - SQLite\n   https://sqlite.org/wal.html\n   A new "Write-Ahead Log" option.',
    );
  });
});

describe("fetch", () => {
  test("turns a page into Markdown of its main content", async () => {
    const { ok, output } = await run("fetch", { url: `${base}/docs/wal` });
    expect(ok).toBe(true);
    expect(output).toBe(
      [
        `URL: ${base}/docs/wal`,
        "Title: Write-Ahead Logging & You | Example Docs",
        "",
        "# Write-Ahead Logging",
        "",
        `In WAL mode, SQLite writes changes to a separate file first. Readers keep reading the database while a writer appends — see the [locking guide](${base}/docs/locking?mode=wal&v=2) for details.`,
        "",
        "## Turning it on",
        "",
        "Run one statement, e.g. `PRAGMA journal_mode=WAL;` once per database.",
        "",
        "```ts",
        'import { Database } from "bun:sqlite";',
        'const db = new Database("app.db");',
        'db.exec("PRAGMA journal_mode = WAL;");',
        'if (a < b) console.log("ok");',
        "```",
        "",
        "## Trade-offs",
        "",
        "- Readers do not block writers.",
        "- Needs shared memory:",
        "  1. the `-shm` file",
        "  2. the `-wal` file",
        "",
        "| Mode | Concurrent readers |",
        "| --- | --- |",
        "| DELETE | blocked by writer |",
        "| WAL | yes |",
        "",
        "Café été © 2026",
      ].join("\n"),
    );
  });

  test("follows redirects and reports where it ended", async () => {
    const { output } = await run("fetch", { url: `${base}/old` });
    expect(output.split("\n")[0]).toBe(`URL: ${base}/docs/wal`);
  });

  test("stops redirect loops", async () => {
    await expect(run("fetch", { url: `${base}/loop` })).rejects.toThrow(/redirected more than 5 times/);
  });

  test("indents JSON and refuses binary files", async () => {
    const { output } = await run("fetch", { url: `${base}/data.json` });
    expect(output).toBe(
      `URL: ${base}/data.json\n\n{\n  "name": "cockpit",\n  "tools": [\n    "fetch"\n  ]\n}`,
    );
    await expect(run("fetch", { url: `${base}/logo.png` })).rejects.toThrow(/image\/png, not text/);
  });

  test("pages long text with offset", async () => {
    const first = await run("fetch", { url: `${base}/big.txt` });
    expect(first.output).toEndWith("[Characters 0-50000 of 60000. Fetch again with offset=50000 for more.]");
    const second = await run("fetch", { url: `${base}/big.txt`, offset: 50_000 });
    expect(second.output).toBe(
      `URL: ${base}/big.txt\n\n${"x".repeat(10_000)}\n\n[Characters 50000-60000 of 60000.]`,
    );
  });

  test("an error status is a failed result with the page text", async () => {
    expect(await run("fetch", { url: `${base}/nothing` })).toEqual({
      ok: false,
      output: `${base}/nothing answered HTTP 404 Not Found\n\n# Not here`,
    });
  });

  test("the run's signal stops a slow request", async () => {
    const abort = new AbortController();
    const prepared = await tool("fetch").prepare({ url: `${base}/slow` }, context(abort.signal));
    slowArrived = Promise.withResolvers<void>();
    const running = prepared.run();
    await slowArrived.promise;
    abort.abort();
    await expect(running).rejects.toThrow(/was stopped/);
  });

  test("refuses other schemes and addresses on this machine or the local network", async () => {
    const [, fetchTool] = webTools();
    for (const url of [
      "file:///etc/passwd",
      "http://localhost:7420/",
      "http://127.0.0.1/",
      "http://[::1]/",
      "http://192.168.1.1/",
    ]) {
      await expect(fetchTool?.prepare({ url }, context())).rejects.toBeInstanceOf(ToolError);
    }
  });
});

test("pages without <main> lose their header, navigation and footer", async () => {
  const { markdown } = await htmlToMarkdown(
    "<body><header><a href='/'>Site</a></header><nav>Menu</nav><h2>Hello</h2><p>Body text that is long enough.</p><footer>Legal</footer></body>",
    "https://example.com/",
  );
  expect(markdown).toBe("## Hello\n\nBody text that is long enough.");
});

test("content wrongly marked as navigation is still found", async () => {
  const paragraph = "The protocol is JSON-RPC over stdio. ".repeat(10).trim();
  const { markdown } = await htmlToMarkdown(
    `<body><div role="navigation"><nav><a href="/a">A</a></nav><h1>Overview</h1><p>${paragraph}</p></div></body>`,
    "https://example.com/",
  );
  expect(markdown).toBe(`[A](https://example.com/a)\n\n# Overview\n\n${paragraph}`);
});
