/**
 * `bun run vidar worker join <url> <code> [name]`, `… worker leave`, `… worker status`: asks the Vidar
 * service running on this computer (over its loopback address) to join a main service as a worker, to stop
 * being one, or how its link is (ADR 0016). The service does the work, so the app shows the same thing.
 */
import {
  DEFAULT_SERVICE_PORT,
  PROTOCOL_VERSION,
  parseFrame,
  ServiceMessage,
  type WorkerLinkView,
} from "@vidar/protocol";
import { setting } from "./paths.ts";

const USAGE = `Usage:
  bun run vidar worker join <url> <code> [name]   join the main service at <url> (its remote address)
  bun run vidar worker leave                      stop working for the main service
  bun run vidar worker status                     show this computer's link to the main service`;
/** How long `join` waits for the link to come online. */
const ONLINE_WAIT_MS = 15_000;

const port = Number(setting("PORT") ?? DEFAULT_SERVICE_PORT);
const [group, command, ...rest] = process.argv.slice(2);

function describe(view: WorkerLinkView): string {
  if (view.state === "off") return "This computer is not a worker of another Vidar.";
  const where = `${view.name ?? "This computer"} → ${view.url ?? "?"}`;
  return `${where}: ${view.state}${view.error ? ` (${view.error})` : ""}`;
}

/** Talks to the local service: hello, then one request; resolves with the latest worker view after it. */
async function run(
  request: Record<string, unknown> | undefined,
  until: (view: WorkerLinkView) => boolean = () => true,
): Promise<WorkerLinkView> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const done = Promise.withResolvers<WorkerLinkView>();
  let view: WorkerLinkView | undefined;
  let acked = request === undefined;
  const timer = setTimeout(
    () => (view ? done.resolve(view) : done.reject(new Error("The service did not answer."))),
    ONLINE_WAIT_MS,
  );
  socket.addEventListener("open", () => {
    socket.send(JSON.stringify({ type: "hello", protocolVersion: PROTOCOL_VERSION, client: "cli" }));
    if (request) socket.send(JSON.stringify({ ...request, id: "cli" }));
  });
  socket.addEventListener("error", () =>
    done.reject(new Error(`No Vidar service answers on 127.0.0.1:${port}. Start it with: bun run service`)),
  );
  socket.addEventListener("message", (event) => {
    const message = parseFrame(ServiceMessage, String(event.data));
    if (message?.type === "error") done.reject(new Error(message.message));
    if (message?.type === "ack" && message.id === "cli") {
      if (!message.ok) done.reject(new Error(message.error ?? "The request failed."));
      acked = true;
    }
    if (message?.type === "state") view = message.state.worker;
    if (acked && view && until(view)) done.resolve(view);
  });
  try {
    return await done.promise;
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}

try {
  if (group !== "worker") throw new Error(USAGE);
  if (command === "join") {
    const [url, code, ...name] = rest;
    if (!url || !code) throw new Error(USAGE);
    const view = await run(
      { type: "worker_join", url, code, ...(name.length > 0 ? { name: name.join(" ") } : {}) },
      (v) => v.state === "online",
    );
    console.log(describe(view));
  } else if (command === "leave") {
    console.log(describe(await run({ type: "worker_leave" }, (v) => v.state === "off")));
  } else if (command === "status") {
    console.log(describe(await run(undefined)));
  } else {
    throw new Error(USAGE);
  }
  process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
