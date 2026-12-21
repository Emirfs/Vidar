/**
 * The thread a code-mode script runs in (`code-mode.ts`, ADR 0058). The script itself runs in a `node:vm`
 * context made from a null-prototype object: it has the language and nothing of Bun or Node (no `Bun`,
 * `process`, `require`, `import()`, `fetch`, timers). What it can do is call `tools.<name>(args)`, which goes
 * to the session's loop as a message, and `print`. No object of this thread enters the context: the bridge is
 * built inside it and only strings cross, so the context's own `Function` cannot reach this thread's globals.
 *
 * The loop ends the whole thread (`Worker.terminate`) on a time limit, a stop or a steer, which also ends a
 * script that loops without awaiting.
 */
import vm from "node:vm";

declare const self: {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
};

/** Messages to the loop. */
export type ScriptMessage =
  | { type: "print"; text: string }
  | { type: "call"; n: number; name: string; args: string }
  | { type: "done"; ok: boolean; text: string };

/** Messages from the loop. */
export type LoopMessage =
  | { type: "run"; code: string }
  | { type: "result"; n: number; ok: boolean; text: string };

/** Built inside the context, so every object the script can touch is the context's own. */
const BRIDGE = `"use strict";
(function (send) {
  const waiting = new Map();
  let next = 0;
  const show = (value) => {
    if (typeof value === "string") return value;
    if (value === undefined) return "undefined";
    try {
      const text = JSON.stringify(value, null, 2);
      return text === undefined ? String(value) : text;
    } catch {
      return String(value);
    }
  };
  const print = (...values) => send("print", values.map(show).join(" "));
  const call = (name, args) =>
    new Promise((resolve, reject) => {
      let body;
      try {
        body = JSON.stringify(args === undefined ? {} : args);
      } catch (error) {
        reject(new Error("The arguments of " + String(name) + " are not JSON: " + String(error)));
        return;
      }
      const n = ++next;
      waiting.set(n, { resolve, reject });
      send("call", String(n), String(name), body);
    });
  const settle = (n, ok, text) => {
    const entry = waiting.get(n);
    if (entry === undefined) return;
    waiting.delete(n);
    if (ok) entry.resolve(text);
    else entry.reject(new Error(text));
  };
  const tools = new Proxy(Object.create(null), {
    get: (_, name) => (typeof name === "string" && name !== "then" ? (args) => call(name, args) : undefined),
  });
  Object.defineProperty(globalThis, "tools", { value: tools });
  Object.defineProperty(globalThis, "print", { value: print });
  Object.defineProperty(globalThis, "console", {
    value: Object.freeze({ log: print, info: print, warn: print, error: print, debug: print }),
  });
  return { settle, show };
})`;

let settle: ((n: number, ok: boolean, text: string) => void) | undefined;

const post = (message: ScriptMessage) => self.postMessage(message);

function errorText(error: unknown): string {
  try {
    if (typeof error === "object" && error !== null) {
      const { name, message } = error as { name?: unknown; message?: unknown };
      if (typeof message === "string") return `${typeof name === "string" ? name : "Error"}: ${message}`;
    }
    return String(error);
  } catch {
    return "The script threw something that cannot be shown.";
  }
}

function run(code: string): void {
  const context = vm.createContext(Object.create(null));
  // Only strings leave the context; anything else the script passes is refused.
  const send = (kind: unknown, a: unknown, b?: unknown, c?: unknown) => {
    if (kind === "print" && typeof a === "string") post({ type: "print", text: a });
    else if (kind === "call" && typeof a === "string" && typeof b === "string" && typeof c === "string")
      post({ type: "call", n: Number(a), name: b, args: c });
  };
  const bridge = vm.runInContext(BRIDGE, context) as (send: unknown) => {
    settle: (n: number, ok: boolean, text: string) => void;
    show: (value: unknown) => string;
  };
  const { settle: answer, show } = bridge(send);
  settle = answer;
  let script: () => PromiseLike<unknown>;
  try {
    script = vm.runInContext(`"use strict";\n(async () => {\n${code}\n})`, context, {
      filename: "script.js",
    });
  } catch (error) {
    post({ type: "done", ok: false, text: errorText(error) });
    return;
  }
  script().then(
    (value) => post({ type: "done", ok: true, text: value === undefined ? "" : show(value) }),
    (error: unknown) => post({ type: "done", ok: false, text: errorText(error) }),
  );
}

self.onmessage = (event: MessageEvent) => {
  const message = event.data as LoopMessage;
  if (message.type === "run") run(message.code);
  else if (message.type === "result") settle?.(message.n, message.ok, message.text);
};
