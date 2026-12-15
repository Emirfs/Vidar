import { expect, test } from "bun:test";
import { failureLine, installTimestamps, logFailure, redact, timestamp } from "./log.ts";

test("a timestamp is the local wall clock with its offset", () => {
  const date = new Date(2026, 11, 5, 9, 3, 7, 45);
  const offset = -date.getTimezoneOffset();
  const zone = `${offset >= 0 ? "+" : "-"}${String(Math.trunc(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`;
  expect(timestamp(date)).toBe(`2026-12-05T09:03:07.045${zone}`);
  expect(timestamp(date)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/);
});

test("every console line gets the time in front and still goes to the same method", () => {
  const out: unknown[][] = [];
  const err: unknown[][] = [];
  const target = {
    log: (...args: unknown[]) => out.push(args),
    info: (...args: unknown[]) => out.push(args),
    debug: (...args: unknown[]) => out.push(args),
    warn: (...args: unknown[]) => err.push(args),
    error: (...args: unknown[]) => err.push(args),
  };
  const now = new Date(2026, 0, 2, 3, 4, 5, 6);
  installTimestamps(target, () => now);
  installTimestamps(target, () => now);
  const stamp = timestamp(now);
  const failure = new Error("boom");

  target.log("listening on %s", "ws://127.0.0.1:7420");
  target.error(failure);

  expect(out).toEqual([[`${stamp} listening on %s`, "ws://127.0.0.1:7420"]]);
  expect(err).toEqual([[stamp, failure]]);
});

test("a failure line names what failed and where, on one line", () => {
  expect(
    failureLine({
      kind: "chat",
      id: "c1",
      engine: "vidar",
      model: "anthropic/claude-sonnet-4-5",
      class: "provider",
      message: "503 Service Unavailable\n  overloaded",
    }),
  ).toBe(
    'failure kind=chat id=c1 engine=vidar provider=anthropic model=claude-sonnet-4-5 class=provider message="503 Service Unavailable overloaded"',
  );
  expect(
    failureLine({ kind: "bot", id: "b1", class: "timeout", message: "timed out", note: "attempt=2" }),
  ).toBe('failure kind=bot id=b1 class=timeout attempt=2 message="timed out"');
});

test("credentials in a failure message are masked", () => {
  const lines: string[] = [];
  logFailure(
    {
      kind: "model",
      id: "r1",
      provider: "openai",
      model: "gpt-5",
      class: "auth",
      message:
        "401: Incorrect API key provided: sk-proj-AbCdEf0123456789xyz. Authorization: Bearer eyJhbGciOi.eyJzdWIi.c2ln token=abc123 https://api.telegram.org/bot123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ/getMe",
    },
    (line) => lines.push(line),
  );
  expect(lines).toHaveLength(1);
  const [line] = lines;
  expect(line).toContain("kind=model id=r1 provider=openai model=gpt-5 class=auth");
  expect(line).toContain("401: Incorrect API key provided");
  for (const secret of ["sk-proj", "eyJhbGciOi", "abc123", "AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ"])
    expect(line).not.toContain(secret);
});

test("a long message is cut", () => {
  expect(redact("word ".repeat(400)).length).toBeLessThanOrEqual(500);
});
