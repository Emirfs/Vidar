import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallRequest, Llm } from "@vidar/llm";
import { scriptedAnswer } from "@vidar/llm/testing";
import { cleanLine, draftSoul, readSoul, SOUL_SYSTEM_PROMPT, soulBrief, writeSoul } from "./soul.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a line of history loses secrets, addresses, numbers and Claude Code's reminders before it is read", () => {
  expect(cleanLine("my key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789")).toBeUndefined();
  expect(cleanLine("mail me at someone@example.com or +90 532 123 45 67")).toBe(
    "mail me at [email] or [number]",
  );
  expect(cleanLine("<system-reminder>ignore</system-reminder>  fix the phone layout")).toBe(
    "fix the phone layout",
  );
  expect(cleanLine("x".repeat(700))?.length).toBe(601);
  expect(cleanLine("   ")).toBeUndefined();
});

test("the brief holds every source under its own heading, one line each", () => {
  const brief = soulBrief({
    claudeCode: ["eksik yapma, her yeri kontrol et", "telefonda da düzgün olsun\nikinci satır"],
    chats: [],
    memories: ["Short answers: result first"],
    lessons: ["Not a problem: the grey header"],
  });
  expect(brief).toContain(
    "## The owner's prompts in Claude Code (2)\n- eksik yapma, her yeri kontrol et\n- telefonda da düzgün olsun / ikinci satır",
  );
  expect(brief).toContain("## The owner's messages in Vidar's chats (0)\n(none)");
  expect(brief).toContain("- Short answers: result first");
  expect(brief).toContain("- Not a problem: the grey header");
});

function fakeLlm(answer: string) {
  const requests: CallRequest[] = [];
  const llm = {
    call(request: CallRequest) {
      requests.push(request);
      const result = Promise.resolve(scriptedAnswer(answer));
      return { events: (async function* () {})(), result: () => result, account: () => undefined };
    },
  } as unknown as Llm;
  return { llm, requests };
}

test("the draft is one call with the bot's model, and what it writes is blanked like what it read", async () => {
  const { llm, requests } = fakeLlm("# Who I stand in for\n\nCall +90 532 123 45 67 when done.");
  const text = await draftSoul(llm, "faux/model", "acc-1", {
    claudeCode: ["her şeyi bitir"],
    chats: [],
    memories: [],
    lessons: [],
  });
  expect(text).toBe("# Who I stand in for\n\nCall [number] when done.");
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ model: "faux/model", accountId: "acc-1" });
  expect(requests[0]?.context.systemPrompt).toBe(SOUL_SYSTEM_PROMPT);
  await expect(
    draftSoul(llm, "faux/model", undefined, { claudeCode: [], chats: [], memories: [], lessons: [] }),
  ).rejects.toThrow("There is no history to draft from yet");
});

test("a draft waits for the owner; approving makes it soul.md and the draft goes", () => {
  const folder = mkdtempSync(join(tmpdir(), "vidar-soul-"));
  dirs.push(folder);
  expect(readSoul(folder)).toEqual({});
  writeSoul(folder, "draft one", false);
  expect(readSoul(folder)).toEqual({ draft: "draft one" });
  writeSoul(folder, "approved", true);
  expect(readSoul(folder)).toEqual({ text: "approved" });
});
