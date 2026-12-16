import { expect, test } from "bun:test";
import type { ModelSpec } from "./catalog.ts";
import { createLlm } from "./llm.ts";
import { memorySecretStore } from "./secrets.ts";
import type { Account, AccountMetaStore, Llm } from "./types.ts";

function memoryMeta(): AccountMetaStore {
  const accounts = new Map<string, Account>();
  return {
    list: () => [...accounts.values()],
    upsert: (a) => void accounts.set(a.id, a),
    remove: (id) => void accounts.delete(id),
    rotation: () => "failover",
    setRotation: () => {},
    fallbackModel: () => undefined,
    setFallbackModel: () => {},
  };
}

const chat = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  context_length: 1_050_000,
  top_provider: { max_completion_tokens: 128_000 },
  architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
  supported_parameters: ["tools", "reasoning"],
  pricing: {
    prompt: "0.000008",
    completion: "0.00004",
    input_cache_read: "0.0000004",
    input_cache_write: "0.00001",
  },
  ...extra,
});

const OPENROUTER = {
  data: [
    chat("openai/gpt-9", "OpenAI: GPT-9", {
      pricing: {
        prompt: "0.000008",
        completion: "0.00004",
        input_cache_read: "0.0000004",
        input_cache_write: "0.00001",
        overrides: [
          {
            min_prompt_tokens: 272_000,
            prompt: "0.000016",
            completion: "0.00006",
            input_cache_read: "0.0000008",
            input_cache_write: "0.00002",
          },
        ],
      },
    }),
    chat("openai/gpt-9:batch", "OpenAI: GPT-9 (batch)"),
    chat("openai/gpt-image-9", "OpenAI: GPT Image 9", {
      architecture: { input_modalities: ["text"], output_modalities: ["image", "text"] },
    }),
    chat("openai/gpt-5", "OpenAI: GPT-5 (OpenRouter's numbers)"),
    chat("anthropic/claude-opus-9.1", "Anthropic: Claude Opus 9.1"),
    chat("x-ai/grok-9", "xAI: Grok 9"),
    chat("acme/no-tools", "Acme: No Tools", { supported_parameters: [] }),
  ],
};

/** A fetch that answers each provider's model list; `down` names hosts that fail. */
function providerFetch(down: Set<string>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (down.has(url.hostname)) return new Response("down", { status: 503 });
    if (url.hostname === "openrouter.ai") return Response.json(OPENROUTER);
    if (url.hostname === "api.openai.com")
      return Response.json({ data: ["gpt-9", "gpt-image-9", "whisper-9", "gpt-5"].map((id) => ({ id })) });
    if (url.hostname === "api.anthropic.com")
      return Response.json({
        data: [{ id: "claude-opus-9-1", display_name: "Claude Opus 9.1", max_input_tokens: 500_000 }],
      });
    if (url.hostname === "api.individual.githubcopilot.com")
      return Response.json({
        data: [
          {
            id: "grok-9",
            name: "Grok 9",
            vendor: "xAI",
            capabilities: { type: "chat", limits: { max_context_window_tokens: 200_000 } },
            supported_endpoints: ["/chat/completions"],
            policy: { state: "enabled" },
          },
          {
            id: "claude-opus-9.1",
            vendor: "Anthropic",
            capabilities: { type: "chat" },
            policy: { state: "unconfigured" },
          },
          { id: "text-embedding-9", capabilities: { type: "embeddings" } },
        ],
      });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

async function setup(cache?: { value?: unknown }) {
  const down = new Set<string>();
  const store = cache ?? {};
  const llm = createLlm({
    meta: memoryMeta(),
    secrets: memorySecretStore(),
    fetch: providerFetch(down),
    modelCache: {
      read: () => store.value,
      write: (value) => {
        store.value = JSON.parse(JSON.stringify(value));
      },
    },
  });
  for (const provider of ["openai", "anthropic", "github-copilot"])
    await llm.addApiKey({ provider, label: provider, key: `${provider}-key` });
  return { llm, down, store };
}

const refs = async (llm: Llm) => (await llm.models()).map((m) => m.ref);

test("models the providers list that the catalog lacks are offered with OpenRouter's prices", async () => {
  const { llm } = await setup();
  expect(await refs(llm)).not.toContain("openai/gpt-9");
  expect(await llm.refreshModels?.()).toEqual({ changed: true, failed: [] });

  const models = await llm.models();
  const gpt9 = models.find((m) => m.ref === "openai/gpt-9");
  expect(gpt9).toMatchObject({ name: "GPT-9", contextWindow: 1_050_000, reasoning: true });
  expect(gpt9?.thinkingLevels).toContain("high");
  // Anthropic's dashes meet OpenRouter's dots; Anthropic's own name and limit win.
  expect(models.find((m) => m.ref === "anthropic/claude-opus-9-1")).toMatchObject({
    name: "Claude Opus 9.1",
    contextWindow: 500_000,
  });
  expect(models.find((m) => m.ref === "github-copilot/grok-9")).toMatchObject({ contextWindow: 200_000 });
  const all = models.map((m) => m.ref);
  // Images out, no OpenRouter entry, a policy not accepted yet, not a chat model: not offered.
  for (const missing of [
    "openai/gpt-image-9",
    "openai/whisper-9",
    "github-copilot/claude-opus-9.1",
    "github-copilot/text-embedding-9",
  ])
    expect(all).not.toContain(missing);
  // The catalog's own row stays the only one.
  expect(all.filter((ref) => ref === "openai/gpt-5")).toHaveLength(1);

  // Billed at the long-context rate above 272k prompt tokens.
  const tokens = { input: 300_000, output: 1_000, cacheRead: 0, cacheWrite: 0 };
  expect(llm.price("openai", "gpt-9", tokens)).toBeCloseTo(300_000 * 16e-6 + 1_000 * 60e-6, 9);
  expect(await llm.refreshModels?.()).toEqual({ changed: false, failed: [] });
});

test("found models outlive a restart, and a provider that fails keeps what it listed", async () => {
  const first = await setup();
  await first.llm.refreshModels?.();
  const stored = first.store.value as Record<string, ModelSpec[]>;
  expect(stored.openai?.map((m) => m.id)).toEqual(["gpt-9"]);

  const restarted = await setup(first.store);
  expect(await refs(restarted.llm)).toContain("anthropic/claude-opus-9-1");
  expect(
    restarted.llm.price("openai", "gpt-9", { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0 }),
  ).toBeCloseTo(0.8, 9);

  restarted.down.add("api.anthropic.com");
  const refresh = await restarted.llm.refreshModels?.();
  expect(refresh?.changed).toBe(false);
  expect(refresh?.failed).toEqual([
    "Anthropic: https://api.anthropic.com/v1/models?limit=1000 answered HTTP 503",
  ]);
  expect(await refs(restarted.llm)).toContain("anthropic/claude-opus-9-1");

  // Without OpenRouter's prices nothing changes.
  restarted.down.add("openrouter.ai");
  await expect(restarted.llm.refreshModels?.() ?? Promise.resolve()).rejects.toThrow("HTTP 503");
  expect(await refs(restarted.llm)).toContain("openai/gpt-9");
});

test("an OpenRouter account offers OpenRouter's agent models, variants included", async () => {
  const llm = createLlm({
    meta: memoryMeta(),
    secrets: memorySecretStore(),
    fetch: providerFetch(new Set()),
  });
  await llm.addApiKey({ provider: "openrouter", label: "or", key: "or-key" });
  await llm.refreshModels?.();
  const all = await refs(llm);
  expect(all).toContain("openrouter/x-ai/grok-9");
  expect(all).toContain("openrouter/openai/gpt-9:batch");
  expect(all).not.toContain("openrouter/openai/gpt-image-9");
  expect(all).not.toContain("openrouter/acme/no-tools");
  expect(
    llm.price("openrouter", "anthropic/claude-opus-9.1", {
      input: 1e6,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    }),
  ).toBe(8);
});
