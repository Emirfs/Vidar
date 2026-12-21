/**
 * The model-call layer: accounts on any provider, and one call that picks an account, streams, and
 * switches to another account when one hits its limit. Conversation shapes live in `messages.ts`.
 */
import type { DecisionsCall, DecisionsResult } from "./decide.ts";
import type { AssistantMessage, AssistantMessageEvent, Context, ThinkingEffort } from "./messages.ts";
import type { PlanQuota } from "./quota.ts";

/** How a run picks among several accounts of the same provider. Chosen per provider. */
export type RotationMode =
  /** Always the first usable account in the user's order; the next one only when it is limited. */
  | "failover"
  /** Round-robin over usable accounts, so limits fill evenly. */
  | "spread";

export type AccountKind =
  | "api_key"
  /** A subscription login (Claude Pro/Max, ChatGPT, Copilot…): usage counts against plan limits, cost is an estimate. */
  | "oauth"
  /** An OpenAI-compatible local server (Ollama, LM Studio): no secret, a base URL. */
  | "local";

export interface Account {
  id: string;
  /** Provider id, e.g. "anthropic", "openai", "github-copilot", or "local". */
  provider: string;
  /** The user's name for it, e.g. "Personal Max". */
  label: string;
  kind: AccountKind;
  /** Position among the provider's accounts; lower is tried first. */
  order: number;
  /** For `local`: the server's OpenAI-compatible base URL. */
  baseUrl?: string;
  createdAt: string;
  /** Set when a call hit a usage or rate limit; the account is skipped until then. */
  limitedUntil?: string;
  /** Set when the stored login no longer works (refresh failed); cleared by logging in again. */
  needsLogin?: boolean;
  quota?: PlanQuota;
}

export interface ProviderInfo {
  id: string;
  name: string;
  /** Ways to add an account for this provider. */
  methods: readonly ("api_key" | "oauth" | "local")[];
}

export interface ModelInfo {
  /** `provider/modelId`, the form runs use. */
  ref: string;
  provider: string;
  id: string;
  name: string;
  contextWindow?: number;
  reasoning?: boolean;
  thinkingLevels?: ThinkingEffort[];
  /** A change of level mid-conversation keeps the request's head (`takesEffortChanges`, ADR 0065). */
  effortChanges?: boolean;
}

/** A question a login flow asks the user. `select` answers with the chosen option's id. */
export type AuthPrompt = {
  /** Aborted when the flow no longer needs the answer, e.g. the browser callback arrived first. */
  signal?: AbortSignal;
} & (
  | { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string }
  | { type: "select"; message: string; options: readonly { id: string; label: string }[] }
);

/** Something a login flow tells the user while it runs. */
export type AuthEvent =
  | { type: "info"; message: string }
  | { type: "progress"; message: string }
  /** Open this page to sign in. */
  | { type: "auth_url"; url: string; instructions?: string }
  /** Enter `userCode` at `verificationUri` (OAuth device flow). */
  | { type: "device_code"; userCode: string; verificationUri: string };

/** The answers a login flow needs from the user, relayed to the UI. */
export interface LoginInteraction {
  prompt(prompt: AuthPrompt): Promise<string>;
  notify(event: AuthEvent): void;
  signal: AbortSignal;
}

export interface CallRequest {
  /** `provider/modelId`. */
  model: string;
  /**
   * The account to try first, or undefined to let the provider's rotation mode choose. A preference: when it
   * is limited or needs a login, the call moves on to the provider's other accounts like rotation does.
   */
  accountId?: string;
  context: Context;
  signal: AbortSignal;
  /** Stable per run; lets providers reuse prompt caches. */
  sessionId: string;
  /** Called when the call moves to another account after a limit, before it retries. */
  onSwitch?: (from: Account, to: Account, reason: string) => void;
  /**
   * Called when every account of a provider is limited or needs a login and the call moves to that
   * provider's fallback model (`provider/modelId`), before it is tried.
   */
  onFallback?: (from: string, to: string, reason: string) => void;
  /** Accounts rotation must not pick for this call, e.g. ones over a budget. */
  skipAccounts?: ReadonlySet<string>;
  /**
   * Use `accountId` alone: no other account, no fallback model. For calls whose data may reach only the
   * account the user chose (memory selection).
   */
  onlyAccount?: boolean;
}

export interface ModelCall {
  /** Streaming events of the final attempt (earlier attempts that failed on a limit are not replayed). */
  events: AsyncIterable<AssistantMessageEvent>;
  /** The final message; `stopReason: "error"` when every eligible account failed. */
  result(): Promise<AssistantMessage>;
  /** The account that produced the result; known once `result()` resolves. */
  account(): Account | undefined;
}

/** Non-secret account metadata storage (the service backs it with SQLite). */
export interface AccountMetaStore {
  list(): Account[];
  upsert(account: Account): void;
  remove(id: string): void;
  recordQuota?(id: string, quota: PlanQuota | null): void;
  rotation(provider: string): RotationMode;
  setRotation(provider: string, mode: RotationMode): void;
  /** The model (`provider/modelId` of another provider) a call goes to when all of `provider`'s accounts are spent. */
  fallbackModel(provider: string): string | undefined;
  setFallbackModel(provider: string, model: string | undefined): void;
}

/** Secret storage keyed by account id (the OS credential store in production, memory in tests). */
export interface SecretStore {
  get(accountId: string): Promise<string | null>;
  set(accountId: string, value: string): Promise<void>;
  delete(accountId: string): Promise<void>;
}

/** What a model refresh did. */
export interface ModelRefresh {
  /** The offered models changed: the model list needs sending again. */
  changed: boolean;
  /** Providers whose list could not be read, with why; they keep what they listed before. */
  failed: string[];
}

export interface Llm {
  providers(): ProviderInfo[];
  accounts(): Account[];
  /** Models of every provider that has at least one usable account (local servers are queried). */
  models(): Promise<ModelInfo[]>;
  addApiKey(params: { provider: string; label: string; key: string }): Promise<Account>;
  addLocal(params: { label: string; baseUrl: string }): Promise<Account>;
  /** Runs the provider's OAuth login; resolves with the new (or re-logged-in) account. */
  login(
    params: { provider: string; label: string; accountId?: string },
    interaction: LoginInteraction,
  ): Promise<Account>;
  remove(accountId: string): Promise<void>;
  /** Moves an account among its provider's accounts (0 = first). */
  reorder(accountId: string, position: number): void;
  /** Gives an account another name; its key, login and order stay. */
  rename(accountId: string, label: string): void;
  setRotation(provider: string, mode: RotationMode): void;
  rotation(provider: string): RotationMode;
  /** Sets or clears `provider`'s fallback model; refuses a malformed reference or one of the same provider. */
  setFallbackModel(provider: string, model: string | undefined): void;
  fallbackModel(provider: string): string | undefined;
  /**
   * Reads a subscription login's plan windows from its provider's usage endpoint (`usage.ts`) and stores them
   * as the account's quota. Resolves undefined for an account without one (an API key, a provider without an
   * endpoint, a login that needs signing in again); rejects when the endpoint or the token refresh fails.
   * Absent from scripted test models, which have no plans.
   */
  refreshQuota?(accountId: string, signal: AbortSignal): Promise<PlanQuota | undefined>;
  /**
   * Asks the providers with a usable account which models they serve and offers those the catalog lacks
   * (`discover.ts`). Rejects only when OpenRouter's model list, which gives their prices and limits, cannot be
   * read. Absent from scripted test models.
   */
  refreshModels?(signal?: AbortSignal): Promise<ModelRefresh>;
  call(request: CallRequest): ModelCall;
  /**
   * Whether `provider/modelId`'s provider summarises a conversation itself (`Context.compaction`); false for an
   * unknown model. Absent from test doubles that never compact.
   */
  remoteCompaction?(model: string): boolean;
  /**
   * Asks a decision model (OpenRouter's Decisions API, `decide.ts`) typed questions about a state, with the
   * first usable OpenRouter account. Rejects when there is none or the request fails. Absent from scripted
   * test models.
   */
  decisions?(request: DecisionsCall): Promise<DecisionsResult>;
  /** Catalog price of a call in dollars; undefined when the provider or model is unknown. */
  price(
    provider: string,
    modelId: string,
    tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h?: number },
  ): number | undefined;
}
