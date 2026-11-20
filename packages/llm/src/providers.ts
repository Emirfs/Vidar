import { createProvider, type Model, type Provider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { kimiCodingProvider } from "@earendil-works/pi-ai/providers/kimi-coding";
import { moonshotaiProvider } from "@earendil-works/pi-ai/providers/moonshotai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { ProviderInfo } from "./types.ts";

export const LOCAL_PROVIDER = "local";
const LOCAL_LIST_TIMEOUT_MS = 2000;

/** Builds a fresh pi-ai provider; each account's collection gets its own instance. */
export type ProviderFactory = () => Provider;

export const BUILTIN_PROVIDERS: readonly ProviderFactory[] = [
  anthropicProvider,
  openaiProvider,
  googleProvider,
  openrouterProvider,
  githubCopilotProvider,
  deepseekProvider,
  moonshotaiProvider,
  kimiCodingProvider,
];

/** Ways to add an account, as pi-ai's provider auth defines them: an interactive key entry, an OAuth flow, or both. */
export function providerInfo(provider: Provider): ProviderInfo {
  const methods: ("api_key" | "oauth")[] = [];
  if (provider.auth.apiKey?.login) methods.push("api_key");
  if (provider.auth.oauth) methods.push("oauth");
  return { id: provider.id, name: provider.name, methods };
}

export const LOCAL_PROVIDER_INFO: ProviderInfo = {
  id: LOCAL_PROVIDER,
  name: "Local server",
  methods: ["local"],
};

export function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(
      `"${trimmed}" is not a URL. Use the server's OpenAI-compatible address, e.g. http://localhost:11434/v1`,
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`The local server address must start with http:// or https:// (got ${url.protocol})`);
  }
  return trimmed;
}

/**
 * Model ids served by an OpenAI-compatible server (`GET {baseUrl}/models`). A server that is down, slow or
 * not OpenAI-compatible lists nothing: a stopped Ollama is a normal state, not an error.
 */
export async function listLocalModelIds(baseUrl: string): Promise<string[]> {
  try {
    const response = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(LOCAL_LIST_TIMEOUT_MS) });
    if (!response.ok) return [];
    const body: unknown = await response.json();
    const data = typeof body === "object" && body !== null && "data" in body ? body.data : undefined;
    if (!Array.isArray(data)) return [];
    const ids: string[] = [];
    for (const entry of data) {
      if (typeof entry === "object" && entry !== null && "id" in entry && typeof entry.id === "string")
        ids.push(entry.id);
    }
    return ids;
  } catch {
    return [];
  }
}

function localModel(baseUrl: string, id: string): Model<"openai-completions"> {
  return {
    id,
    name: id,
    api: "openai-completions",
    provider: LOCAL_PROVIDER,
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    // Local servers do not report their context size; these bounds only cap the requested output.
    contextWindow: 32_768,
    maxTokens: 8192,
    compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, maxTokensField: "max_tokens" },
  };
}

/** A keyless OpenAI-compatible provider for one local server, with the models it listed. */
export function localProvider(name: string, baseUrl: string, modelIds: readonly string[]): Provider {
  return createProvider({
    id: LOCAL_PROVIDER,
    name,
    // The OpenAI client refuses to send without a key; local servers ignore it.
    auth: { apiKey: { name: "Local server", resolve: async () => ({ auth: { apiKey: "local" } }) } },
    models: modelIds.map((id) => localModel(baseUrl, id)),
    api: openAICompletionsApi(),
  });
}
