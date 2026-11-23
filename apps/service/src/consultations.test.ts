import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Llm, ModelCall } from "@cockpit/llm";
import { ANSWERING_PER_PEER, type ConsultFrame, Consultations } from "./consultations.ts";
import { type FakeModel, fakeLlm } from "./testing.ts";

let dir: string;
let folders: { name: string; path: string }[];
const model: FakeModel = { calls: [], script: [] };
const request = () => ({
  folder: folders[0]?.path ?? "",
  question: "What does notes.txt say?",
  model: "fake/echo-1",
});

/** A model that answers only when its call is aborted (with an error): an answering session that never ends. */
function hangingLlm(): Llm {
  return {
    ...fakeLlm(model),
    call: (call): ModelCall => {
      const { promise, reject } = Promise.withResolvers<never>();
      call.signal.addEventListener("abort", () => reject(new Error("aborted")));
      return { events: (async function* () {})(), result: () => promise, account: () => undefined };
    },
  };
}

/**
 * `asker` on computer A and `answerer` on computer B, linked; every frame either way is kept in `frames`.
 * `replies(n)` resolves once A has received `n` replies in all.
 */
function link(asker: Consultations, answerer: Consultations) {
  const frames: { to: "A" | "B"; frame: ConsultFrame }[] = [];
  const waiting: { count: number; resolve: () => void }[] = [];
  const replyCount = () =>
    frames.filter(({ to, frame }) => to === "A" && frame.type === "consult_reply").length;
  const toB = (frame: ConsultFrame) => {
    frames.push({ to: "B", frame });
    answerer.receive("A", frame, toA, folders);
  };
  const toA = (frame: ConsultFrame) => {
    frames.push({ to: "A", frame });
    asker.receive("B", frame, toB, []);
    for (const wait of waiting) if (replyCount() >= wait.count) wait.resolve();
  };
  const replies = (count: number) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    if (replyCount() >= count) resolve();
    else waiting.push({ count, resolve });
    return promise;
  };
  return { frames, toB, replies };
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cockpit-consult-")));
  writeFileSync(join(dir, "notes.txt"), "alpha\n");
  folders = [{ name: "lab", path: dir }];
  model.calls.length = 0;
  model.script.length = 0;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("answers about an open folder only, and a reply counts only from the computer that was asked", async () => {
  const asker = new Consultations(fakeLlm(model));
  const { toB, frames } = link(asker, new Consultations(fakeLlm(model)));

  expect(await asker.ask("B", toB, request(), new AbortController().signal)).toStartWith("echo:");
  const asked = frames[0]?.frame;
  expect(asked?.type).toBe("consult");
  expect(model.calls.map((call) => call.sessionId)).toEqual([
    `consult:${asked && "consultId" in asked ? asked.consultId : ""}`,
  ]);
  await expect(
    asker.ask("B", toB, { ...request(), folder: join(dir, "..") }, new AbortController().signal),
  ).rejects.toThrow("not open for consultation");

  // Another linked computer cannot answer a question it was not asked.
  const sent: ConsultFrame[] = [];
  const pending = asker.ask("B", (frame) => sent.push(frame), request(), new AbortController().signal);
  const consultId = (sent[0] as { consultId: string }).consultId;
  asker.receive("C", { type: "consult_reply", consultId, ok: true, answer: "forged" }, () => {}, []);
  asker.receive("B", { type: "consult_reply", consultId, ok: true, answer: "real" }, () => {}, []);
  expect(await pending).toBe("real");
});

test("a deadline or a stop cancels the question on both computers", async () => {
  const asker = new Consultations(fakeLlm(model), 50);
  const { toB, frames, replies } = link(asker, new Consultations(hangingLlm()));

  // The asker's deadline is the behaviour under test: 50 ms of real time, the only timed wait here.
  await expect(asker.ask("B", toB, request(), new AbortController().signal)).rejects.toThrow(
    "No answer within",
  );
  await replies(1);
  expect(frames.map(({ to, frame }) => [to, frame.type])).toEqual([
    ["B", "consult"],
    ["B", "consult_cancel"],
    ["A", "consult_reply"],
  ]);
  expect(frames[2]?.frame).toMatchObject({ ok: false, error: "The consultation was cancelled." });

  frames.length = 0;
  const stop = new AbortController();
  const stopped = asker.ask("B", toB, request(), stop.signal);
  stop.abort();
  await expect(stopped).rejects.toThrow("The consultation was stopped.");
  await replies(1);
  expect(frames.map(({ frame }) => frame.type)).toEqual(["consult", "consult_cancel", "consult_reply"]);
});

test("one computer has at most two questions answered at once; a dropped link ends them", async () => {
  const asker = new Consultations(fakeLlm(model));
  const answerer = new Consultations(hangingLlm());
  const { toB, replies } = link(asker, answerer);
  const signal = new AbortController().signal;
  const open = Array.from({ length: ANSWERING_PER_PEER }, () => asker.ask("B", toB, request(), signal));
  await expect(asker.ask("B", toB, request(), signal)).rejects.toThrow("already answering");

  answerer.drop("A", "A went offline.");
  asker.drop("B", "B went offline.");
  for (const question of open) await expect(question).rejects.toThrow("B went offline.");
  // The refusal and both stopped answering sessions replied; the late replies changed nothing.
  await replies(ANSWERING_PER_PEER + 1);
});
