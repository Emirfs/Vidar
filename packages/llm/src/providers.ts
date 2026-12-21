/**
 * The providers Vidar offers: how each takes credentials, which wire protocol and address serve its models, and
 * which headers it needs. Local OpenAI-compatible servers are a provider per account, built from what the server
 * lists.
 */
import { catalogModels, type ModelSpec, type WireApi } from "./catalog.ts";
import type { Credential } from "./credentials.ts";
import {
  anthropicLister,
  listCopilot,
  listDeepSeek,
  listGoogle,
  listMoonshot,
  listOpenAi,
  listOpenRouter,
  type ModelLister,
} from "./discover.ts";
import { anthropicLogin } from "./logins/anthropic.ts";
import { COPILOT_HEADERS, copilotBaseUrl, githubCopilotLogin } from "./logins/github-copilot.ts";
import { kimiCodingLogin } from "./logins/kimi-coding.ts";
import type { OAuthFlow } from "./logins/oauth.ts";
import { openaiLogin } from "./logins/openai.ts";
import { openrouterLogin } from "./logins/openrouter.ts";
import { type AssistantMessage, type AssistantMessageEvent, type Context, emptyUsage } from "./messages.ts";
import type { ProviderInfo } from "./types.ts";
import { anthropicCompacts, streamAnthropic } from "./wire/anthropic.ts";
import { cacheKeyOf, type WireRequest } from "./wire/common.ts";
import { streamGemini } from "./wire/google.ts";
import { streamCompletions } from "./wire/openai-completions.ts";
import { openAiCacheControls, streamResponses } from "./wire/openai-responses.ts";

export type { OAuthFlow } from "./logins/oauth.ts";

export interface ProviderCall {
  model: ModelSpec;
  context: Context;
  /** The account's credential, already refreshed; undefined for keyless local servers. */
  credential: Credential | undefined;
  signal: AbortSignal;
  sessionId: string;
  /** See `SendOptions.maxRetryDelayMs`. */
  maxRetryDelayMs: number;
  observeHeaders?(headers: Headers): void;
}

export interface Provider {
  id: string;
  name: string;
  /** What the provider calls its API key, when it takes one, e.g. "Anthropic API key". */
  apiKeyName?: string;
  oauth?: OAuthFlow;
  /** The catalog's models; `createLlm` adds the ones `listModels` finds (`discover.ts`). */
  models(): readonly ModelSpec[];
  /** Lists the models an account can use, for models the catalog does not have yet. */
  listModels?: ModelLister;
  /** Streams one answer; the last event is `done` or `error`. */
  stream(call: ProviderCall): AsyncIterable<AssistantMessageEvent>;
  /** Whether the provider summarises a conversation itself for this model (`Context.compaction`). */
  remoteCompaction?(model: ModelSpec): boolean;
}

export const LOCAL_PROVIDER = "local";
const LOCAL_LIST_TIMEOUT_MS = 2000;

/** The token a credential authenticates with. */
const secretOf = (credential: Credential | undefined) =>
  credential?.type === "api_key" ? credential.key : (credential?.access ?? "");
const bearer = (credential: Credential | undefined): Record<string, string> => ({
  authorization: `Bearer ${secretOf(credential)}`,
});

interface BuiltinSpec {
  id: string;
  name: string;
  apiKeyName: string;
  oauth?: OAuthFlow;
  baseUrl(api: WireApi, credential: Credential | undefined): string;
  headers(api: WireApi, call: ProviderCall): Record<string, string>;
  /** Chat Completions: send earlier reasoning back as `reasoning_content`. */
  replayReasoning?: boolean;
  listModels?: ModelLister;
}

/**
 * Whether a refresh without an answer can keep this model's cache entry alive: the provider documents how long
 * an entry lives and that a read renews it. Anthropic does; OpenAI does for GPT-5.6 and later (30 minutes).
 * Google's implicit cache and the Chat Completions providers document no lifetime, so they are left as they are.
 */
function warmable(request: WireRequest, chatGpt: boolean): boolean {
  if (request.model.api === "anthropic-messages") return true;
  return (
    request.model.api === "openai-responses" &&
    openAiCacheControls(request.provider, request.model.id, chatGpt)
  );
}

/**
 * Whether the provider's own API summarises a conversation for this model, as its documentation says
 * (`Context.compaction`): Anthropic's Messages API for the models it lists (an API key or a Claude subscription,
 * both at api.anthropic.com), OpenAI's Responses API (an API key or a ChatGPT sign-in, both at api.openai.com).
 * Relays (OpenRouter, Copilot) are not known to pass it on.
 */
function compacts(provider: string, model: ModelSpec): boolean {
  if (provider === "anthropic") return model.api === "anthropic-messages" && anthropicCompacts(model.id);
  return provider === "openai" && model.api === "openai-responses";
}

/** A call refused before any request: it ends at once with this error. */
async function* refused(request: WireRequest, errorMessage: string): AsyncIterable<AssistantMessageEvent> {
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    api: request.model.api,
    provider: request.provider,
    model: request.model.id,
    usage: emptyUsage(),
    stopReason: "error",
    errorMessage,
    timestamp: Date.now(),
  };
  yield { type: "error" as const, reason: "error" as const, error: message };
}

function streamWire(
  request: WireRequest,
  options: { claudeCode?: boolean; chatGpt?: boolean; replayReasoning?: boolean },
): AsyncIterable<AssistantMessageEvent> {
  if (request.context.cacheWarm && !warmable(request, options.chatGpt === true))
    return refused(
      request,
      "Keeping the prompt cache warm works with Anthropic's Messages API and OpenAI's GPT-5.6 and later only.",
    );
  // A provider that ignored the field would answer the conversation instead of summarising it.
  if (request.context.compaction !== undefined && !compacts(request.provider, request.model))
    return refused(
      request,
      `${request.provider}/${request.model.id} does not summarise a conversation itself.`,
    );
  switch (request.model.api) {
    case "anthropic-messages":
      return streamAnthropic({ ...request, claudeCode: options.claudeCode });
    case "openai-completions":
      return streamCompletions({ ...request, replayReasoning: options.replayReasoning });
    case "openai-responses":
      return streamResponses({ ...request, chatGpt: options.chatGpt });
    case "google-generative-ai":
      return streamGemini(request);
  }
}

function builtin(spec: BuiltinSpec): Provider {
  const models = catalogModels(spec.id);
  return {
    id: spec.id,
    name: spec.name,
    apiKeyName: spec.apiKeyName,
    ...(spec.oauth ? { oauth: spec.oauth } : {}),
    ...(spec.listModels ? { listModels: spec.listModels } : {}),
    models: () => models,
    remoteCompaction: (model) => compacts(spec.id, model),
    stream(call) {
      const api = call.model.api;
      const request: WireRequest = {
        provider: spec.id,
        model: call.model,
        baseUrl: spec.baseUrl(api, call.credential),
        headers: spec.headers(api, call),
        context: call.context,
        signal: call.signal,
        sessionId: call.sessionId,
        maxRetryDelayMs: call.maxRetryDelayMs,
        observeHeaders: call.observeHeaders,
      };
      return streamWire(request, {
        // A Claude subscription login is served only to requests shaped like Claude Code's.
        claudeCode: spec.id === "anthropic" && call.credential?.type === "oauth",
        chatGpt: spec.id === "openai" && call.credential?.type === "oauth",
        replayReasoning: spec.replayReasoning,
      });
    },
  };
}

/**
 * Claude Code's beta flags and identity, which Anthropic requires with subscription tokens.
 * Newer models refuse older client versions (`claude_code_version_too_old`); keep this current.
 */
const CLAUDE_SUBSCRIPTION_HEADERS = {
  "anthropic-beta": "claude-code-20250219,oauth-2025-04-20,extended-cache-ttl-2025-04-11",
  "user-agent": "claude-cli/2.1.346 (external, cli)",
  "x-app": "cli",
};

function copilotHeaders(call: ProviderCall): Record<string, string> {
  const last = call.context.messages.at(-1);
  const images = call.context.messages.some(
    (m) =>
      m.role !== "assistant" && typeof m.content !== "string" && m.content.some((b) => b.type === "image"),
  );
  return {
    ...bearer(call.credential),
    ...COPILOT_HEADERS,
    // Copilot bills a premium request per user turn; follow-ups after tool results are the agent's own.
    "x-initiator": last?.role === "user" ? "user" : "agent",
    "openai-intent": "conversation-edits",
    ...(images ? { "copilot-vision-request": "true" } : {}),
  };
}

/** The providers offered besides `local`, in the order the UI lists them. */
export function builtinProviders(): Provider[] {
  return [
    builtin({
      id: "anthropic",
      name: "Anthropic",
      apiKeyName: "Anthropic API key",
      oauth: anthropicLogin,
      listModels: anthropicLister(CLAUDE_SUBSCRIPTION_HEADERS),
      baseUrl: () => "https://api.anthropic.com",
      headers: (_api, { credential }): Record<string, string> =>
        credential?.type === "oauth"
          ? { ...bearer(credential), ...CLAUDE_SUBSCRIPTION_HEADERS }
          : { "x-api-key": secretOf(credential) },
    }),
    builtin({
      id: "openai",
      name: "OpenAI",
      apiKeyName: "OpenAI API key",
      oauth: openaiLogin,
      listModels: listOpenAi,
      // A ChatGPT sign-in is served at the public Responses API too: OpenAI's guide for it says not to use
      // ChatGPT's own backend (https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference).
      baseUrl: () => "https://api.openai.com/v1",
      headers: (_api, { credential, context, sessionId }) =>
        credential?.type === "oauth"
          ? {
              ...bearer(credential),
              // ChatGPT derives a plan call's prompt-cache affinity from this header; Codex, OpenAI's client for
              // this sign-in, sends it equal to `prompt_cache_key` (codex-rs `responses_session_id`).
              "session-id": cacheKeyOf(context, sessionId),
            }
          : bearer(credential),
    }),
    builtin({
      id: "google",
      name: "Google",
      apiKeyName: "Gemini API key",
      listModels: listGoogle,
      baseUrl: () => "https://generativelanguage.googleapis.com/v1beta",
      headers: (_api, { credential }) => ({ "x-goog-api-key": secretOf(credential) }),
    }),
    builtin({
      id: "openrouter",
      name: "OpenRouter",
      apiKeyName: "OpenRouter API key",
      oauth: openrouterLogin,
      listModels: listOpenRouter,
      baseUrl: (api) =>
        api === "anthropic-messages" ? "https://openrouter.ai/api" : "https://openrouter.ai/api/v1",
      headers: (api, { credential, context, sessionId }) => ({
        ...bearer(credential),
        ...(api === "anthropic-messages" ? { "x-api-key": secretOf(credential) } : {}),
        "x-title": "Vidar",
        // Keeps one run on one upstream so its prompt cache is reused.
        "x-session-id": cacheKeyOf(context, sessionId),
      }),
    }),
    builtin({
      id: "github-copilot",
      name: "GitHub Copilot",
      apiKeyName: "GitHub Copilot token",
      oauth: githubCopilotLogin,
      listModels: listCopilot,
      baseUrl: (_api, credential) => copilotBaseUrl(credential?.type === "oauth" ? credential : undefined),
      headers: (_api, call) => copilotHeaders(call),
    }),
    builtin({
      id: "deepseek",
      name: "DeepSeek",
      apiKeyName: "DeepSeek API key",
      listModels: listDeepSeek,
      baseUrl: () => "https://api.deepseek.com",
      headers: (_api, { credential }) => bearer(credential),
      replayReasoning: true,
    }),
    builtin({
      id: "moonshotai",
      name: "Moonshot AI",
      apiKeyName: "Moonshot AI API key",
      listModels: listMoonshot,
      baseUrl: () => "https://api.moonshot.ai/v1",
      headers: (_api, { credential }) => bearer(credential),
      replayReasoning: true,
    }),
    builtin({
      id: "kimi-coding",
      name: "Kimi For Coding",
      apiKeyName: "Kimi API key",
      oauth: kimiCodingLogin,
      baseUrl: () => "https://api.kimi.com/coding/v1",
      headers: (_api, { credential }) => bearer(credential),
      replayReasoning: true,
    }),
  ];
}

/** Ways to add an account for a provider. */
export function providerInfo(provider: Provider): ProviderInfo {
  const methods: ("api_key" | "oauth")[] = [];
  if (provider.apiKeyName) methods.push("api_key");
  if (provider.oauth) methods.push("oauth");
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

function localModel(id: string): ModelSpec {
  return {
    id,
    name: id,
    api: "openai-completions",
    // Local servers do not report their context size; these bounds only cap the requested output.
    contextWindow: 32_768,
    maxTokens: 8192,
    reasoning: false,
    images: false,
    prices: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

/** A keyless provider for one local server, with the models it listed. */
export function localProvider(name: string, baseUrl: string, modelIds: readonly string[]): Provider {
  const models = modelIds.map(localModel);
  return {
    id: LOCAL_PROVIDER,
    name,
    models: () => models,
    stream: (call) =>
      streamCompletions({
        provider: LOCAL_PROVIDER,
        model: call.model,
        baseUrl,
        headers: {},
        context: call.context,
        signal: call.signal,
        sessionId: call.sessionId,
        maxRetryDelayMs: call.maxRetryDelayMs,
      }),
  };
}
