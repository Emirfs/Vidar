/**
 * Working on a page with no window (ADR 0026, phase 3): when no preview pane holds a conversation's preview,
 * the agent's `ui_*` calls run in a headless Edge (or Chrome) on the service, driven over the DevTools
 * protocol, as SolidCraft's command-line program does for designs. Pages load through the same preview
 * proxy, so the same bridge runs in them; here it is called with `Runtime.evaluate` instead of
 * `postMessage`. Each conversation gets a tab of its own; the browser starts on first use and stops when it
 * has had nothing to do for a while.
 *
 * The same browser takes screenshots for the model: of its own tabs, and of a pane's page when the app
 * cannot picture its own window (a browser, not the desktop app), by loading the same address beside it.
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { LivePage, UiCall } from "@vidar/protocol";
import type { Subprocess } from "bun";
import { setting } from "./paths.ts";
import { RequestError } from "./runs.ts";

/** A tab nobody used for this long is closed; the browser goes when its last tab does. */
const TAB_IDLE_MS = 15 * 60_000;
/** How long a page may take to load. */
const LOAD_MS = 20_000;
/** How long the browser may take to start. */
const START_MS = 20_000;
/** What a browser that quit before naming its DevTools address is reported as; it is started again. */
const ENDED_AT_START = "The headless browser ended as it started.";
const START_ATTEMPTS = 3;
const RESTART_PAUSE_MS = 500;
/** The headless tabs' window, a laptop's. */
export const HEADLESS_VIEWPORT = { width: 1280, height: 800 };

/** Edge or Chrome on this computer: `VIDAR_BROWSER`, else the usual places. */
export function findBrowser(env: Record<string, string | undefined> = process.env): string | undefined {
  const configured = setting("BROWSER", env);
  if (configured && existsSync(configured)) return configured;
  const candidates =
    process.platform === "win32"
      ? [
          env["ProgramFiles(x86)"] &&
            join(env["ProgramFiles(x86)"], "Microsoft", "Edge", "Application", "msedge.exe"),
          env.ProgramFiles && join(env.ProgramFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
          env.ProgramFiles && join(env.ProgramFiles, "Google", "Chrome", "Application", "chrome.exe"),
          env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
          ]
        : [
            "/usr/bin/microsoft-edge",
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];
  return candidates.find((path): path is string => typeof path === "string" && existsSync(path));
}

interface Waiting {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

/** A DevTools protocol connection to the browser, with flattened sessions for its tabs. */
class Cdp {
  readonly #socket: WebSocket;
  readonly #pending = new Map<number, Waiting>();
  readonly #listeners = new Set<
    (method: string, params: Record<string, unknown>, sessionId?: string) => void
  >();
  #next = 0;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        result?: Record<string, unknown>;
        error?: { message: string };
        method?: string;
        params?: Record<string, unknown>;
        sessionId?: string;
      };
      if (message.id !== undefined) {
        const waiting = this.#pending.get(message.id);
        if (!waiting) return;
        this.#pending.delete(message.id);
        if (message.error) waiting.reject(new Error(message.error.message));
        else waiting.resolve(message.result ?? {});
        return;
      }
      if (message.method)
        for (const listener of this.#listeners)
          listener(message.method, message.params ?? {}, message.sessionId);
    });
    socket.addEventListener("close", () => {
      for (const waiting of this.#pending.values()) waiting.reject(new Error("The headless browser closed."));
      this.#pending.clear();
    });
  }

  static open(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => resolve(new Cdp(socket)), { once: true });
      socket.addEventListener(
        "error",
        () => reject(new Error("The headless browser could not be reached.")),
        {
          once: true,
        },
      );
    });
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  /** Resolves on the next `method` event of `sessionId`, or undefined after `ms`. */
  next(method: string, sessionId: string, ms: number): Promise<Record<string, unknown> | undefined> {
    return new Promise((resolve) => {
      const listener = (name: string, params: Record<string, unknown>, from?: string) => {
        if (name !== method || from !== sessionId) return;
        clearTimeout(timer);
        this.#listeners.delete(listener);
        resolve(params);
      };
      const timer = setTimeout(() => {
        this.#listeners.delete(listener);
        resolve(undefined);
      }, ms);
      this.#listeners.add(listener);
    });
  }

  close(): void {
    this.#socket.close();
  }
}

/** A person's input in the live view. */
export interface LiveInput {
  action: "tap" | "type" | "key" | "scroll" | "back" | "forward" | "reload" | "navigate";
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  dy?: number;
  url?: string;
}

interface Tab {
  targetId: string;
  sessionId: string;
  /** The tab's size as last set. */
  size?: { width: number; height: number };
  idle?: ReturnType<typeof setTimeout>;
  /** One call at a time per tab. */
  queue: Promise<unknown>;
}

export interface HeadlessOptions {
  /** Where the browser keeps its profile (its own, never the user's). */
  dir: string;
  /** An upstream address as the same address on its preview proxy. */
  toProxy: (url: string) => string;
  /** A proxy address as the upstream address it stands for (unchanged when it is none). */
  toUpstream: (url: string) => string;
  browser?: () => string | undefined;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export class HeadlessPreviews {
  readonly #options: HeadlessOptions;
  readonly #tabs = new Map<string, Tab>();
  #browser?: { process: Subprocess; cdp: Cdp };
  #starting?: Promise<{ process: Subprocess; cdp: Cdp }>;
  /** A browser still ending: the next one waits for it, since both would use the same profile. */
  #stopping: Promise<void> = Promise.resolve();

  constructor(options: HeadlessOptions) {
    this.#options = options;
  }

  /** A conversation's page is open here (the agent worked without a window). */
  active(conversation: string): boolean {
    return this.#tabs.has(conversation);
  }

  /** Runs one of the agent's calls in the conversation's tab. */
  call(conversation: string, call: UiCall): Promise<unknown> {
    if (call.op !== "open" && !this.#tabs.has(conversation))
      return Promise.reject(new RequestError("No page is open; open one with ui_open first."));
    return this.#withTab(conversation, (tab, cdp) => this.#run(tab, cdp, call));
  }

  /**
   * The live view (phase 4): the conversation's tab at the viewer's size, opened at `url` when given (or
   * when nothing is open yet), and a picture of it.
   */
  live(conversation: string, size: { width: number; height: number }, url?: string): Promise<LivePage> {
    if (!url && !this.#tabs.has(conversation))
      return Promise.reject(new RequestError("Nothing is open yet: type an address."));
    return this.#withTab(conversation, async (tab, cdp) => {
      await this.#fit(tab, cdp, size);
      if (url) await this.#navigate(tab, cdp, url);
      return this.#livePage(tab, cdp);
    });
  }

  /** A person's input in the live view, then how the page looks after it. */
  input(conversation: string, action: LiveInput): Promise<LivePage> {
    if (!this.#tabs.has(conversation))
      return Promise.reject(new RequestError("Nothing is open yet: type an address."));
    return this.#withTab(conversation, async (tab, cdp) => {
      const session = tab.sessionId;
      const x = action.x ?? 0;
      const y = action.y ?? 0;
      switch (action.action) {
        case "tap":
          for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
            await cdp.send(
              "Input.dispatchMouseEvent",
              { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 },
              session,
            );
          break;
        case "type":
          await cdp.send("Input.insertText", { text: action.text ?? "" }, session);
          break;
        case "key": {
          const key = action.key ?? "Enter";
          const text = key === "Enter" ? "\r" : key.length === 1 ? key : undefined;
          const codes: Record<string, number> = {
            Enter: 13,
            Backspace: 8,
            Tab: 9,
            Escape: 27,
            ArrowDown: 40,
            ArrowUp: 38,
          };
          const base = { key, windowsVirtualKeyCode: codes[key] ?? 0, ...(text ? { text } : {}) };
          await cdp.send(
            "Input.dispatchKeyEvent",
            { type: text ? "keyDown" : "rawKeyDown", ...base },
            session,
          );
          await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, session);
          break;
        }
        case "scroll":
          await cdp.send(
            "Input.dispatchMouseEvent",
            { type: "mouseWheel", x, y, deltaX: 0, deltaY: action.dy ?? 400 },
            session,
          );
          break;
        default:
          await this.#run(tab, cdp, { op: action.action, ...(action.url ? { url: action.url } : {}) });
      }
      // What the input started (a route change, a request) gets a moment before the picture.
      await Bun.sleep(350);
      return this.#livePage(tab, cdp);
    });
  }

  /** The element at a point of the live view, as the bridge describes it, for a pin. */
  describeAt(conversation: string, x: number, y: number): Promise<unknown> {
    if (!this.#tabs.has(conversation)) return Promise.reject(new RequestError("Nothing is open yet."));
    return this.#withTab(conversation, (tab, cdp) =>
      this.#evaluate(
        tab,
        cdp,
        `window.__vidarUiDescribeAt ? window.__vidarUiDescribeAt(${Number(x)}, ${Number(y)}) : null`,
      ),
    );
  }

  /** The page's place and a picture of it, small enough to send often (JPEG). */
  async #livePage(tab: Tab, cdp: Cdp): Promise<LivePage> {
    const where = await this.#where(tab, cdp);
    const shot = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 70 }, tab.sessionId);
    const size = tab.size ?? HEADLESS_VIEWPORT;
    return { ...where, image: `data:image/jpeg;base64,${String(shot.data ?? "")}`, ...size };
  }

  /** Sets the tab's size when it changed. */
  async #fit(tab: Tab, cdp: Cdp, size: { width: number; height: number }): Promise<void> {
    if (tab.size?.width === size.width && tab.size?.height === size.height) return;
    await this.#viewport(tab, cdp, size);
  }

  /**
   * A screenshot of `url` in a tab of its own at the pane's size: for a pane whose app cannot picture its
   * window. Typed text and open menus of the pane's page are not in it.
   */
  mirror(url: string, size: { width: number; height: number }, maxWidth?: number): Promise<unknown> {
    return this.#withTab(" mirror", async (tab, cdp) => {
      await this.#viewport(tab, cdp, size);
      await this.#navigate(tab, cdp, url);
      await Bun.sleep(300);
      return {
        ...(await this.#where(tab, cdp)),
        ...(await this.#screenshot(tab, cdp, maxWidth)),
        note: "Taken in a separate browser at the same address and size: what was typed or opened in the pane is not in it.",
      };
    });
  }

  /** The pane took the conversation over: its tab here is closed. */
  close(conversation: string): void {
    const tab = this.#tabs.get(conversation);
    if (!tab) return;
    this.#tabs.delete(conversation);
    clearTimeout(tab.idle);
    this.#browser?.cdp.send("Target.closeTarget", { targetId: tab.targetId }).catch(() => {});
    if (this.#tabs.size === 0) void this.stop();
  }

  /** Ends the browser; resolves once it has let go of its profile (a few seconds at most). */
  stop(): Promise<void> {
    for (const tab of this.#tabs.values()) clearTimeout(tab.idle);
    this.#tabs.clear();
    const browser = this.#browser;
    this.#browser = undefined;
    this.#starting = undefined;
    if (!browser) return this.#stopping;
    this.#stopping = this.#stopping.then(() => this.#end(browser));
    return this.#stopping;
  }

  async #end(browser: { process: Subprocess; cdp: Cdp }): Promise<void> {
    // Closed from inside first, so its helper processes go with it; killed when that does not do.
    await Promise.race([browser.cdp.send("Browser.close").catch(() => undefined), Bun.sleep(2_000)]);
    const ended = await Promise.race([
      browser.process.exited.then(() => true),
      Bun.sleep(3_000).then(() => false),
    ]);
    browser.cdp.close();
    if (!ended) {
      browser.process.kill();
      await Promise.race([browser.process.exited, Bun.sleep(3_000)]);
    }
  }

  async #withTab<T>(key: string, work: (tab: Tab, cdp: Cdp) => Promise<T>): Promise<T> {
    const { cdp } = await this.#start();
    let tab = this.#tabs.get(key);
    if (!tab) {
      const { targetId } = (await cdp.send("Target.createTarget", { url: "about:blank" })) as {
        targetId: string;
      };
      const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })) as {
        sessionId: string;
      };
      tab = { targetId, sessionId, queue: Promise.resolve() };
      this.#tabs.set(key, tab);
      await cdp.send("Page.enable", {}, sessionId);
      // The bridge stays on in a page nobody frames, and skips its cursor's glide.
      await cdp.send(
        "Page.addScriptToEvaluateOnNewDocument",
        { source: "window.__vidarHeadless = true;" },
        sessionId,
      );
      await this.#viewport(tab, cdp, HEADLESS_VIEWPORT);
    }
    const current = tab;
    clearTimeout(current.idle);
    current.idle = setTimeout(() => this.close(key), TAB_IDLE_MS);
    const result = current.queue.then(() => work(current, cdp));
    current.queue = result.catch(() => undefined);
    return result;
  }

  #start(): Promise<{ process: Subprocess; cdp: Cdp }> {
    if (this.#browser) return Promise.resolve(this.#browser);
    this.#starting ??= this.#launch().then(
      (browser) => {
        this.#browser = browser;
        return browser;
      },
      (error: unknown) => {
        this.#starting = undefined;
        throw error;
      },
    );
    return this.#starting;
  }

  async #launch(): Promise<{ process: Subprocess; cdp: Cdp }> {
    await this.#stopping;
    const executable = (this.#options.browser ?? findBrowser)();
    if (!executable)
      throw new RequestError(
        "No window of Vidar is open and no Edge or Chrome was found to work without one. Open Vidar, or set VIDAR_BROWSER to a Chromium browser.",
      );
    // A browser that just ended can leave helper processes holding the profile for a moment; a new one
    // then hands its work to them and quits at once. Waiting a little and starting again gets past that.
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#spawn(executable);
      } catch (error) {
        if (!(error instanceof RequestError) || error.message !== ENDED_AT_START || attempt >= START_ATTEMPTS)
          throw error;
        await Bun.sleep(RESTART_PAUSE_MS * attempt);
      }
    }
  }

  async #spawn(executable: string): Promise<{ process: Subprocess; cdp: Cdp }> {
    const child = Bun.spawn(
      [
        executable,
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${this.#profile()}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--hide-scrollbars",
        "--mute-audio",
        "about:blank",
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "pipe" },
    );
    // The browser names its DevTools address on stderr as it starts.
    const address = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new RequestError("The headless browser did not start in time.")),
        START_MS,
      );
      void (async () => {
        let text = "";
        const decoder = new TextDecoder();
        for await (const chunk of child.stderr) {
          text += decoder.decode(chunk, { stream: true });
          const found = /DevTools listening on (ws:\/\/\S+)/.exec(text);
          if (found?.[1]) {
            clearTimeout(timer);
            resolve(found[1]);
            return;
          }
        }
        clearTimeout(timer);
        reject(new RequestError(ENDED_AT_START));
      })();
    }).catch((error: unknown) => {
      child.kill();
      throw error;
    });
    const cdp = await Cdp.open(address);
    void child.exited.then(() => {
      if (this.#browser?.process === child) {
        this.#browser = undefined;
        this.#starting = undefined;
        this.#tabs.clear();
      }
    });
    return { process: child, cdp };
  }

  /**
   * The browser's profile: a folder per service process, so a browser left behind by a service that ended
   * badly (it still holds its own folder) never stops the next one. Folders nothing holds are removed.
   */
  #profile(): string {
    const mine = String(process.pid);
    try {
      for (const name of readdirSync(this.#options.dir))
        if (name !== mine)
          try {
            rmSync(join(this.#options.dir, name), { recursive: true, force: true });
          } catch {
            // Still held by a browser that runs on; tried again next time.
          }
    } catch {
      // No folder yet.
    }
    return join(this.#options.dir, mine);
  }

  async #viewport(
    tab: Tab,
    cdp: Cdp,
    size: { width: number; height: number },
    mobile = false,
  ): Promise<void> {
    tab.size = { width: Math.round(size.width), height: Math.round(size.height) };
    await cdp.send(
      "Emulation.setDeviceMetricsOverride",
      { width: Math.round(size.width), height: Math.round(size.height), deviceScaleFactor: 1, mobile },
      tab.sessionId,
    );
  }

  async #navigate(tab: Tab, cdp: Cdp, url: string): Promise<void> {
    const loaded = cdp.next("Page.loadEventFired", tab.sessionId, LOAD_MS);
    const result = await cdp.send("Page.navigate", { url: this.#options.toProxy(url) }, tab.sessionId);
    if (typeof result.errorText === "string" && result.errorText)
      throw new RequestError(`The page did not load: ${result.errorText}`);
    await loaded;
  }

  async #where(tab: Tab, cdp: Cdp): Promise<{ url: string; title: string }> {
    const where = record(await this.#evaluate(tab, cdp, "({ url: location.href, title: document.title })"));
    return {
      url: this.#options.toUpstream(String(where.url ?? "")),
      title: String(where.title ?? ""),
    };
  }

  async #evaluate(tab: Tab, cdp: Cdp, expression: string): Promise<unknown> {
    const result = await cdp.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      tab.sessionId,
    );
    const thrown = record(result.exceptionDetails);
    if (Object.keys(thrown).length > 0) {
      const exception = record(thrown.exception);
      const text = String(exception.description ?? thrown.text ?? "The page refused the step.");
      // "Error: No field…\n    at …": the message only.
      throw new RequestError(text.replace(/^Error: /, "").split("\n")[0] ?? text);
    }
    return record(result.result).value;
  }

  async #screenshot(tab: Tab, cdp: Cdp, maxWidth?: number): Promise<{ image: string }> {
    const metrics = record(await cdp.send("Page.getLayoutMetrics", {}, tab.sessionId));
    const view = record(metrics.cssVisualViewport ?? metrics.layoutViewport);
    const width = Number(view.clientWidth ?? HEADLESS_VIEWPORT.width);
    const height = Number(view.clientHeight ?? HEADLESS_VIEWPORT.height);
    const scale = maxWidth && maxWidth < width ? maxWidth / width : 1;
    const shot = await cdp.send(
      "Page.captureScreenshot",
      { format: "png", clip: { x: 0, y: 0, width, height, scale } },
      tab.sessionId,
    );
    return { image: `data:image/png;base64,${String(shot.data ?? "")}` };
  }

  async #history(tab: Tab, cdp: Cdp, step: -1 | 1): Promise<void> {
    const history = record(await cdp.send("Page.getNavigationHistory", {}, tab.sessionId));
    const entries = Array.isArray(history.entries) ? history.entries.map(record) : [];
    const entry = entries[Number(history.currentIndex ?? 0) + step];
    if (!entry)
      throw new RequestError(
        step < 0 ? "There is no page to go back to." : "There is no page to go forward to.",
      );
    const loaded = cdp.next("Page.loadEventFired", tab.sessionId, 8_000);
    await cdp.send("Page.navigateToHistoryEntry", { entryId: entry.id }, tab.sessionId);
    await loaded;
  }

  async #run(tab: Tab, cdp: Cdp, call: UiCall): Promise<unknown> {
    switch (call.op) {
      case "open":
        await this.#navigate(tab, cdp, call.url ?? "about:blank");
        return this.#where(tab, cdp);
      case "navigate": {
        const now = await this.#where(tab, cdp);
        const target = call.url ?? "";
        await this.#navigate(tab, cdp, /^https?:\/\//i.test(target) ? target : new URL(target, now.url).href);
        return this.#where(tab, cdp);
      }
      case "back":
      case "forward":
        await this.#history(tab, cdp, call.op === "back" ? -1 : 1);
        return this.#where(tab, cdp);
      case "reload": {
        const loaded = cdp.next("Page.loadEventFired", tab.sessionId, LOAD_MS);
        await cdp.send("Page.reload", {}, tab.sessionId);
        await loaded;
        return this.#where(tab, cdp);
      }
      case "viewport": {
        // A phone's width is laid out as a phone lays it out (its meta viewport counts).
        const width = call.width ?? HEADLESS_VIEWPORT.width;
        await this.#viewport(
          tab,
          cdp,
          { width, height: tab.size?.height ?? HEADLESS_VIEWPORT.height },
          call.width !== undefined && width < 600,
        );
        await Bun.sleep(250);
        return { ...(await this.#where(tab, cdp)), width };
      }
      case "screenshot": {
        if (!call.selector)
          return { ...(await this.#where(tab, cdp)), ...(await this.#screenshot(tab, cdp, call.maxWidth)) };
        const box = record(
          await this.#evaluate(
            tab,
            cdp,
            `window.__vidarUiStep(${JSON.stringify({ op: "box", selector: call.selector })})`,
          ),
        );
        const width = Number(box.width ?? 0);
        const height = Number(box.height ?? 0);
        if (width < 1 || height < 1) throw new RequestError("That element is not on the page.");
        // A little of what is around it, so the picture shows it in place.
        const margin = 12;
        const x = Math.max(0, Number(box.x) - margin);
        const y = Math.max(0, Number(box.y) - margin);
        const clip = { x, y, width: width + margin * 2, height: height + margin * 2 };
        const scale = call.maxWidth && call.maxWidth < clip.width ? call.maxWidth / clip.width : 1;
        const shot = await cdp.send(
          "Page.captureScreenshot",
          { format: "jpeg", quality: 80, clip: { ...clip, scale } },
          tab.sessionId,
        );
        return {
          ...(await this.#where(tab, cdp)),
          image: `data:image/jpeg;base64,${String(shot.data ?? "")}`,
        };
      }
      default: {
        let result: unknown;
        try {
          result = await this.#evaluate(
            tab,
            cdp,
            `window.__vidarUiStep ? window.__vidarUiStep(${JSON.stringify(call)}) : Promise.reject(new Error("This page has no bridge: it is not an HTML page of the preview."))`,
          );
        } catch (error) {
          // A click that loads another page takes the step's context with it.
          if (
            error instanceof Error &&
            /context was destroyed|Inspected target navigated/i.test(error.message)
          ) {
            await cdp.next("Page.loadEventFired", tab.sessionId, LOAD_MS);
            return { note: "The page loaded anew during this step." };
          }
          throw error;
        }
        const value = record(result);
        return typeof value.url === "string"
          ? { ...value, url: this.#options.toUpstream(value.url) }
          : result;
      }
    }
  }
}
