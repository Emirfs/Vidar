import { expect, test } from "bun:test";
import type { CadCall } from "@cockpit/protocol";
import { CadRelay } from "./cad-relay.ts";

type Sent = { socket: string; callId: string; designId: string; call: CadCall };

function relay() {
  const sent: Sent[] = [];
  const instance = new CadRelay<string>((socket, message) => sent.push({ socket, ...message }));
  return { instance, sent };
}

test("a call goes to the window that attached the design last, and its answer settles it", async () => {
  const { instance, sent } = relay();
  instance.attach("a", "d1");
  instance.attach("b", "d1");
  const pending = instance.call("d1", { op: "execute", command: "solid.box" });
  expect(sent).toMatchObject([
    { socket: "b", designId: "d1", call: { op: "execute", command: "solid.box" } },
  ]);
  const callId = sent[0]?.callId ?? "";
  // An answer from another window than the one asked is not taken.
  instance.result("a", { callId, ok: true, result: "wrong" });
  instance.result("b", { callId, ok: true, result: { feature: 1 } });
  expect(await pending).toEqual({ feature: 1 });

  instance.detach("b", "d1");
  instance.call("d1", { op: "commands" });
  expect(sent.at(-1)?.socket).toBe("a");
});

test("a refused call carries the editor's error, and a closed window fails its calls", async () => {
  const { instance, sent } = relay();
  instance.attach("a", "d1");
  const refused = instance.call("d1", { op: "execute", command: "solid.nothing" });
  instance.result("a", { callId: sent[0]?.callId ?? "", ok: false, error: "unknown command" });
  await expect(refused).rejects.toThrow("unknown command");

  const lost = instance.call("d1", { op: "request", method: "engine.batch" });
  instance.closed("a");
  await expect(lost).rejects.toThrow("closed before it answered");
  expect(instance.held("d1")).toBe(false);
  await expect(instance.call("d1", { op: "commands" })).rejects.toThrow("No CAD pane holds this design.");
});

test("the agent waits for a window to open the design, or gives up", async () => {
  const { instance } = relay();
  const waiting = instance.waitForHolder("d1", 1_000);
  instance.attach("a", "d1");
  await waiting;
  await expect(instance.waitForHolder("d2", 10)).rejects.toThrow("No CAD pane opened this design in time.");
  const stop = new AbortController();
  const stopped = instance.waitForHolder("d3", 1_000, stop.signal);
  stop.abort();
  await expect(stopped).rejects.toThrow("Stopped.");
});

test("a call nobody answers times out", async () => {
  const { instance } = relay();
  instance.attach("a", "d1");
  await expect(instance.call("d1", { op: "commands" }, 10)).rejects.toThrow("did not answer in time");
});
