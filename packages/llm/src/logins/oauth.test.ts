import { describe, expect, test } from "bun:test";
import type { AuthPrompt, LoginInteraction } from "../types.ts";
import { copilotBaseUrl } from "./github-copilot.ts";
import { parsePastedCode, pkceChallenge, pollDevice, startCallbackServer, waitForCode } from "./oauth.ts";

function interaction(answer?: (prompt: AuthPrompt) => Promise<string>) {
  const prompts: AuthPrompt[] = [];
  const abort = new AbortController();
  const value: LoginInteraction = {
    signal: abort.signal,
    notify: () => {},
    prompt: (prompt) => {
      prompts.push(prompt);
      if (answer) return answer(prompt);
      // Waits until the flow withdraws the prompt, as the UI relay does.
      const { promise, reject } = Promise.withResolvers<string>();
      prompt.signal?.addEventListener("abort", () => reject(new Error("withdrawn")), { once: true });
      return promise;
    },
  };
  return { value, prompts, abort };
}

describe("sign-in building blocks", () => {
  test("PKCE challenge matches RFC 7636's example", async () => {
    expect(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  test("pasted codes are read from addresses, query strings and code#state", () => {
    expect(parsePastedCode("http://localhost:1/callback?code=abc&state=s1").get("code")).toBe("abc");
    expect(parsePastedCode("code=abc&state=s1").get("state")).toBe("s1");
    const hashed = parsePastedCode(" abc#s1 ");
    expect([hashed.get("code"), hashed.get("state")]).toEqual(["abc", "s1"]);
    expect(parsePastedCode("abc").get("state")).toBeNull();
  });

  test("the browser redirect wins over the paste prompt, which is then withdrawn", async () => {
    const server = startCallbackServer({
      port: 0,
      path: "/callback",
      redirectHost: "127.0.0.1",
      providerName: "Test",
      check: (params) => (params.get("state") === "good" ? undefined : "state mismatch"),
    });
    if (!server) throw new Error("no server");
    const { value, prompts } = interaction();
    const waiting = waitForCode(value, server, { message: "paste" });
    const refused = await fetch(`${server.redirectUri}?code=x&state=bad`);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("state mismatch");
    const accepted = await fetch(`${server.redirectUri}?code=abc&state=good`);
    expect(accepted.status).toBe(200);
    expect(await accepted.text()).toContain("Signed in to Test");
    expect((await waiting).get("code")).toBe("abc");
    expect(prompts[0]?.type).toBe("manual_code");
    expect(prompts[0]?.signal?.aborted).toBe(true);
  });

  test("a pasted code wins when the browser cannot reach this machine", async () => {
    const server = startCallbackServer({
      port: 0,
      path: "/cb",
      redirectHost: "127.0.0.1",
      providerName: "Test",
    });
    const { value } = interaction(async () => "http://127.0.0.1/cb?code=pasted");
    expect((await waitForCode(value, server, { message: "paste" })).get("code")).toBe("pasted");
  });

  test("cancelling the login stops the wait", async () => {
    const { value, abort } = interaction();
    const waiting = waitForCode(value, undefined, { message: "paste" });
    abort.abort(new Error("Login cancelled."));
    await expect(waiting).rejects.toThrow();
  });

  test("device polling waits while pending and slows down when asked", async () => {
    const answers = [
      { slowDown: true as const, interval: 0.01 },
      { pending: true as const },
      { done: "token" },
    ];
    let polls = 0;
    const token = await pollDevice<string>({
      intervalSeconds: 0.01,
      expiresInSeconds: 5,
      signal: new AbortController().signal,
      poll: async () => answers[polls++] ?? { pending: true },
    });
    expect(token).toBe("token");
    expect(polls).toBe(3);
  });

  test("a Copilot token names the API host to use", () => {
    const credential = { type: "oauth" as const, refresh: "gh", expires: 0 };
    expect(
      copilotBaseUrl({ ...credential, access: "tid=1;exp=2;proxy-ep=proxy.business.githubcopilot.com;st=x" }),
    ).toBe("https://api.business.githubcopilot.com");
    expect(copilotBaseUrl({ ...credential, access: "opaque", enterpriseUrl: "corp.ghe.com" })).toBe(
      "https://copilot-api.corp.ghe.com",
    );
    expect(copilotBaseUrl(undefined)).toBe("https://api.individual.githubcopilot.com");
  });
});
