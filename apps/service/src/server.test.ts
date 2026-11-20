import { afterEach, beforeEach, expect, test } from "bun:test";
import { PROTOCOL_VERSION, type ServiceMessage } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { type RunningService, startService } from "./server.ts";

let db: ServiceDatabase;
let service: RunningService;

beforeEach(() => {
  db = openDatabase(":memory:");
  service = startService({ port: 0, db, version: "0.0.0-test" });
});

afterEach(async () => {
  await service.stop();
  db.close();
});

/** A test client that queues every frame so assertions can await them in order. */
async function connect() {
  const socket = new WebSocket(`ws://127.0.0.1:${service.port}`);
  const inbox: ServiceMessage[] = [];
  const waiters: ((message: ServiceMessage) => void)[] = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as ServiceMessage;
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else inbox.push(message);
  });
  const closed = Promise.withResolvers<number>();
  socket.addEventListener("close", (event) => closed.resolve(event.code));
  const opened = Promise.withResolvers<void>();
  socket.addEventListener("open", () => opened.resolve());
  await opened.promise;
  return {
    send: (frame: unknown) => socket.send(typeof frame === "string" ? frame : JSON.stringify(frame)),
    next(): Promise<ServiceMessage> {
      const queued = inbox.shift();
      if (queued) return Promise.resolve(queued);
      const { promise, resolve } = Promise.withResolvers<ServiceMessage>();
      waiters.push(resolve);
      return promise;
    },
    close: () => socket.close(),
    closed: closed.promise,
  };
}

const hello = { type: "hello", protocolVersion: PROTOCOL_VERSION, client: "web" };

test("hello is answered with welcome carrying the live status", async () => {
  const client = await connect();
  client.send(hello);
  const welcome = await client.next();
  expect(welcome).toMatchObject({
    type: "welcome",
    protocolVersion: PROTOCOL_VERSION,
    status: {
      serviceVersion: "0.0.0-test",
      clients: 1,
      gateways: [],
      database: { schemaVersion: 1, workspaces: 1 },
    },
  });
  client.close();
});

test("a client from another protocol version is told why and disconnected", async () => {
  const client = await connect();
  client.send({ ...hello, protocolVersion: PROTOCOL_VERSION + 1 });
  expect(await client.next()).toMatchObject({ type: "error", code: "protocol_mismatch" });
  expect(await client.closed).toBe(4001);
});

test("requests before hello and malformed frames get errors, not silence", async () => {
  const client = await connect();
  client.send({ type: "ping", id: "1" });
  expect(await client.next()).toMatchObject({ type: "error", code: "not_greeted" });
  client.send("{not json");
  expect(await client.next()).toMatchObject({ type: "error", code: "bad_frame" });
  client.send({ type: "launch_missiles" });
  expect(await client.next()).toMatchObject({ type: "error", code: "bad_frame" });
  client.close();
});

test("other clients see the client count change on connect and disconnect", async () => {
  const first = await connect();
  first.send(hello);
  await first.next(); // welcome
  await first.next(); // status after its own hello

  const second = await connect();
  second.send(hello);
  expect((await second.next()).type).toBe("welcome");
  expect(await first.next()).toMatchObject({ type: "status", status: { clients: 2 } });

  second.close();
  expect(await first.next()).toMatchObject({ type: "status", status: { clients: 1 } });
  first.close();
});
