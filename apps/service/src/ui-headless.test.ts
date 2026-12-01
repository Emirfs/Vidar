import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArtifactPreviews } from "./artifacts.ts";
import { runFlow } from "./ui-flows.ts";
import { findBrowser, HeadlessPreviews } from "./ui-headless.ts";
import { UiPreviews } from "./ui-preview.ts";

// A real Edge or Chrome drives the pages; without one on this computer there is nothing to test.
const browser = findBrowser();

const page = (body: string) =>
  `<!doctype html><html><head><title>Form</title><meta name="viewport" content="width=device-width"></head><body>${body}
<script>
const name = document.querySelector("input[name=name]");
if (name) {
  name.addEventListener("input", () => { document.getElementById("greet").textContent = "Hello, " + name.value; });
  document.getElementById("save").addEventListener("click", () => {
    document.getElementById("status").textContent = "Saved " + name.value;
    console.error("save is not wired");
  });
}
</script></body></html>`;

/** Removes a folder, waiting a little while something (a browser that just ended) still holds it. */
async function removeDir(path: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt >= 50) throw error;
      await Bun.sleep(200);
    }
  }
}

let upstream: ReturnType<typeof Bun.serve>;
let base: string;
let dir: string;
const previews = new UiPreviews(["http://localhost:1420"]);
let headless: HeadlessPreviews;

beforeAll(() => {
  upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      const body =
        pathname === "/fixed"
          ? '<style>body{margin:0}#n{position:absolute;left:10px;top:10px;width:200px;height:30px;box-sizing:border-box}#save{position:absolute;left:10px;top:60px;width:100px;height:30px}#status{position:absolute;top:120px}</style><input id="n" name="name" value="Ada"><p id="greet"></p><button id="save">Save</button><p id="status"></p>'
          : pathname === "/about"
            ? "<h1>About</h1><p>Version 2</p>"
            : pathname === "/wide"
              ? '<style>body{margin:8px}</style><div id="hero" style="width:600px">Wide hero</div><p id="title" style="width:120px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">A very long product title that is cut</p><button id="x" style="width:16px;height:16px;padding:0">x</button><div style="overflow-x:auto"><div id="slides" style="width:900px">Slides</div></div>'
              : '<h1>Settings</h1><label>Name <input name="name" value="Ada"></label><p id="greet">Hello, Ada</p><button id="save">Save</button><p id="status"></p><a href="/about">About</a>';
      return new Response(page(body), { headers: { "content-type": "text/html" } });
    },
  });
  base = `http://127.0.0.1:${upstream.port}`;
  dir = mkdtempSync(join(tmpdir(), "cockpit-headless-"));
  headless = new HeadlessPreviews({
    dir,
    toProxy: (url) => previews.open(url),
    toUpstream: (url) => previews.upstreamOf(url) ?? url,
  });
});

afterAll(async () => {
  await headless.stop();
  previews.stop();
  upstream.stop(true);
  await removeDir(dir);
});

test.skipIf(!browser)(
  "the agent works on a page with no window, in a headless browser",
  async () => {
    const c = "chat:one";
    await expect(headless.call(c, { op: "snapshot" })).rejects.toThrow("ui_open first");
    expect(await headless.call(c, { op: "open", url: `${base}/` })).toEqual({
      url: `${base}/`,
      title: "Form",
    });
    expect(headless.active(c)).toBe(true);

    const outline = (await headless.call(c, { op: "snapshot" })) as { url: string; outline: string };
    expect(outline.url).toBe(`${base}/`);
    expect(outline.outline).toContain('textbox "Name" value="Ada"');
    expect(outline.outline).toContain('button "Save"');

    await headless.call(c, { op: "type", field: "Name", text: "Grace", clear: true });
    const clicked = (await headless.call(c, { op: "click", text: "Save" })) as {
      errors: string[];
      target: unknown;
    };
    expect(clicked.errors).toEqual(["save is not wired"]);
    // What was clicked, named so the step can be played again (a flow the agent saves).
    expect(clicked.target).toEqual({ selector: "#save", name: "Save" });
    expect(await headless.call(c, { op: "read", selector: "#status" })).toMatchObject({
      text: "Saved Grace",
    });
    await expect(headless.call(c, { op: "click", selector: "#nope" })).rejects.toThrow(
      "Nothing on the page matches #nope.",
    );

    // One element, with a little around it.
    const element = (await headless.call(c, { op: "screenshot", selector: "#save" })) as {
      image: string;
      url: string;
    };
    expect(element.url).toBe(`${base}/`);
    expect(element.image).toStartWith("data:image/jpeg;base64,");
    await expect(headless.call(c, { op: "screenshot", selector: "#nope" })).rejects.toThrow("#nope");

    const shot = (await headless.call(c, { op: "screenshot", maxWidth: 640 })) as { image: string };
    expect(shot.image).toStartWith("data:image/png;base64,");
    const png = Buffer.from(shot.image.split(",")[1] ?? "", "base64");
    // A PNG's width sits in its header: the picture was scaled down to 640.
    expect(png.readUInt32BE(16)).toBe(640);

    expect(await headless.call(c, { op: "navigate", url: "/about" })).toEqual({
      url: `${base}/about`,
      title: "Form",
    });
    expect(await headless.call(c, { op: "back" })).toEqual({ url: `${base}/`, title: "Form" });

    // A pane that takes the page over ends the headless tab.
    headless.close(c);
    expect(headless.active(c)).toBe(false);
  },
  60_000,
);

test.skipIf(!browser)(
  "a page is laid out at a phone's width and what breaks there is named",
  async () => {
    const c = "chat:wide";
    await headless.call(c, { op: "open", url: `${base}/wide` });
    expect(await headless.call(c, { op: "viewport", width: 375 })).toMatchObject({ width: 375 });
    const narrow = (await headless.call(c, { op: "layout" })) as {
      width: number;
      scrollWidth: number;
      overflow: { selector: string }[];
      cut: { selector: string; shown: number; needs: number }[];
      small: { selector: string; size: string }[];
    };
    expect(narrow.width).toBe(375);
    expect(narrow.scrollWidth).toBeGreaterThan(600);
    // The hero overflows; the slides scroll inside their own box, which is no overflow of the page.
    expect(narrow.overflow.map((o) => o.selector)).toEqual(["#hero"]);
    expect(narrow.cut).toMatchObject([{ selector: "#title", shown: 120 }]);
    expect(narrow.cut[0]?.needs).toBeGreaterThan(120);
    expect(narrow.small).toMatchObject([{ selector: "#x", size: "16x16" }]);

    await headless.call(c, { op: "viewport" });
    const wide = (await headless.call(c, { op: "layout" })) as { width: number; overflow: unknown[] };
    expect(wide.width).toBe(1280);
    expect(wide.overflow).toEqual([]);
    headless.close(c);
  },
  60_000,
);

test.skipIf(!browser)(
  "a recorded flow plays again, finding a changed element by its label",
  async () => {
    const c = "chat:flow";
    await headless.call(c, { op: "open", url: `${base}/about` });
    const outcome = await runFlow(
      {
        name: "Save a name",
        start: `${base}/`,
        steps: [
          // Recorded when the field had another selector: found again by its label.
          { op: "type", selector: "#gone", field: "Name", text: "Grace", clear: true },
          { op: "click", selector: "#save", text: "Save" },
        ],
      },
      (call) => headless.call(c, call),
    );
    expect(outcome).toEqual({ done: 2 });
    expect(await headless.call(c, { op: "read", selector: "#status" })).toMatchObject({
      text: "Saved Grace",
    });
    headless.close(c);
  },
  60_000,
);

test.skipIf(!browser)(
  "a pane's page is pictured beside it at the pane's size",
  async () => {
    const shot = (await headless.mirror(`${base}/about`, { width: 500, height: 400 })) as {
      url: string;
      image: string;
      note: string;
    };
    expect(shot.url).toBe(`${base}/about`);
    const png = Buffer.from(shot.image.split(",")[1] ?? "", "base64");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([500, 400]);
    expect(shot.note).toContain("separate browser");
  },
  60_000,
);

test.skipIf(!browser)(
  "the live view shows the page, and taps, text and keys reach it",
  async () => {
    const c = "chat:live";
    await expect(headless.live(c, { width: 400, height: 600 })).rejects.toThrow("type an address");
    const first = await headless.live(c, { width: 400, height: 600 }, `${base}/fixed`);
    expect(first).toMatchObject({ url: `${base}/fixed`, title: "Form", width: 400, height: 600 });
    expect(first.image).toStartWith("data:image/jpeg;base64,");
    // The fixed page puts the field at (10, 10)–(210, 40) and the button at (10, 60)–(110, 90).
    await headless.input(c, { action: "tap", x: 100, y: 25 });
    await headless.input(c, { action: "key", key: "End" });
    await headless.input(c, { action: "type", text: " Lovelace" });
    expect(await headless.describeAt(c, 50, 75)).toMatchObject({ selector: "#save", text: "Save" });
    const after = await headless.input(c, { action: "tap", x: 50, y: 75 });
    expect(after.url).toBe(`${base}/fixed`);
    expect(await headless.call(c, { op: "read", selector: "#status" })).toMatchObject({
      text: "Saved Ada Lovelace",
    });
    headless.close(c);
  },
  60_000,
);

test.skipIf(!browser)(
  "an artifact's sandboxed page carries the bridge and the agent can use it",
  async () => {
    // As the service serves it: its own sandbox policy, the bridge inline, never through a proxy.
    const pages = new ArtifactPreviews();
    const token = pages.add(
      "<!doctype html><html><head><title>Landing</title></head><body><h1>Welcome</h1><button onclick=\"this.textContent='Thanks'\">Sign up</button></body></html>",
    );
    const own = new UiPreviews(["http://localhost:1420"], (url) => url.pathname.startsWith("/artifacts/"));
    const site = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) =>
        pages.serve(new URL(request.url).pathname, "'self'", own.bridge) ?? new Response("", { status: 404 }),
    });
    const sandboxed = new HeadlessPreviews({
      dir: join(dir, "artifact"),
      toProxy: (url) => own.open(url),
      toUpstream: (url) => own.upstreamOf(url) ?? url,
    });
    try {
      const address = `http://127.0.0.1:${site.port}/artifacts/${token}?bridge=1&artifact=landing`;
      expect(own.open(address)).toBe(address);
      const c = "chat:artifact";
      expect(await sandboxed.call(c, { op: "open", url: address })).toMatchObject({
        url: address,
        title: "Landing",
      });
      const outline = (await sandboxed.call(c, { op: "snapshot" })) as { outline: string };
      expect(outline.outline).toContain('[e1] button "Sign up"');
      await sandboxed.call(c, { op: "click", ref: "e1" });
      expect(await sandboxed.call(c, { op: "read", selector: "button" })).toMatchObject({ text: "Thanks" });
    } finally {
      await sandboxed.stop();
      own.stop();
      site.stop(true);
    }
  },
  60_000,
);
