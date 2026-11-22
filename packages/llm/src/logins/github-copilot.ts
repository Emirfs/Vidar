/**
 * GitHub Copilot sign-in: GitHub's device flow with the public client id of the Copilot editor extensions gives a
 * GitHub token; that token is exchanged for a short-lived Copilot token before calls (and again when it expires).
 * The Copilot token names the API host the account must use (`proxy-ep=`).
 */
import { catalogModels } from "../catalog.ts";
import type { OAuthCredential } from "../credentials.ts";
import type { LoginInteraction } from "../types.ts";
import { record, str } from "../wire/common.ts";
import { getJson, httpsUrl, type OAuthFlow, pollDevice, postFor } from "./oauth.ts";

const CLIENT_ID = "Iv1.b507a08c87ecfe98";
const INDIVIDUAL_API = "https://api.individual.githubcopilot.com";

/** Headers Copilot expects from an editor integration; sent on every Copilot request. */
export const COPILOT_HEADERS: Readonly<Record<string, string>> = {
  "user-agent": "GitHubCopilotChat/0.35.0",
  "editor-version": "vscode/1.107.0",
  "editor-plugin-version": "copilot-chat/0.35.0",
  "copilot-integration-id": "vscode-chat",
};

function normalizeDomain(input: string): string | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  try {
    return new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`).hostname;
  } catch {
    throw new Error(`"${trimmed}" is not a GitHub Enterprise address.`);
  }
}

function enterpriseDomain(credential: OAuthCredential): string | undefined {
  return typeof credential.enterpriseUrl === "string" && credential.enterpriseUrl
    ? normalizeDomain(credential.enterpriseUrl)
    : undefined;
}

/** The Copilot API host for a token: its `proxy-ep` with `proxy.` swapped for `api.`. */
export function copilotBaseUrl(credential: OAuthCredential | undefined): string {
  const proxy = credential ? /(?:^|;)proxy-ep=([^;]+)/.exec(credential.access)?.[1] : undefined;
  if (proxy) return `https://${proxy.replace(/^proxy\./, "api.")}`;
  const domain = credential ? enterpriseDomain(credential) : undefined;
  return domain ? `https://copilot-api.${domain}` : INDIVIDUAL_API;
}

/** Trades the GitHub token for a Copilot token (valid for about 30 minutes). */
async function copilotToken(githubToken: string, domain: string | undefined, signal: AbortSignal) {
  const data = await getJson(`https://api.${domain ?? "github.com"}/copilot_internal/v2/token`, {
    what: "Copilot token exchange",
    signal,
    headers: { authorization: `Bearer ${githubToken}`, ...COPILOT_HEADERS },
  });
  if (typeof data.token !== "string" || typeof data.expires_at !== "number") {
    throw new Error("The Copilot token exchange returned no token.");
  }
  const credential: OAuthCredential = {
    type: "oauth",
    access: data.token,
    refresh: githubToken,
    expires: data.expires_at * 1000 - 5 * 60_000,
  };
  if (domain) credential.enterpriseUrl = domain;
  return credential;
}

/**
 * Some models (Claude, Gemini) stay off until the account accepts their policy once. Copilot's own editor does
 * that on first use; cockpit does it after sign-in for the catalog's models. Best effort: a failure only means
 * that model answers with an error later.
 */
async function enableModels(credential: OAuthCredential, signal: AbortSignal): Promise<void> {
  const base = copilotBaseUrl(credential);
  const headers = { authorization: `Bearer ${credential.access}`, ...COPILOT_HEADERS };
  const known = new Set(catalogModels("github-copilot").map((m) => m.id));
  let listed: Record<string, unknown>;
  try {
    listed = await getJson(`${base}/models`, { what: "Copilot model list", signal, headers });
  } catch {
    return;
  }
  const models = Array.isArray(listed.data) ? listed.data : [];
  for (const entry of models) {
    const model = record(entry);
    const id = str(model?.id);
    if (!id || !known.has(id) || record(model?.policy)?.state !== "unconfigured") continue;
    await fetch(`${base}/models/${encodeURIComponent(id)}/policy`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json", "openai-intent": "chat-policy" },
      body: JSON.stringify({ state: "enabled" }),
      signal,
    }).catch(() => undefined);
  }
}

async function login(interaction: LoginInteraction): Promise<OAuthCredential> {
  const answer = await interaction.prompt({
    type: "text",
    message: "GitHub Enterprise address (leave empty for github.com)",
    placeholder: "company.ghe.com",
  });
  const domain = normalizeDomain(answer);
  const host = domain ?? "github.com";
  const device = await postFor(
    `https://${host}/login/device/code`,
    { form: { client_id: CLIENT_ID, scope: "read:user" } },
    {
      what: "GitHub device code",
      signal: interaction.signal,
      headers: { "user-agent": COPILOT_HEADERS["user-agent"] ?? "" },
    },
  );
  const verificationUri = httpsUrl(device.verification_uri);
  if (typeof device.device_code !== "string" || typeof device.user_code !== "string" || !verificationUri) {
    throw new Error("GitHub returned no device code.");
  }
  interaction.notify({ type: "device_code", userCode: device.user_code, verificationUri });
  const deviceCode = device.device_code;
  const githubToken = await pollDevice<string>({
    intervalSeconds: typeof device.interval === "number" ? device.interval : undefined,
    expiresInSeconds: typeof device.expires_in === "number" ? device.expires_in : undefined,
    signal: interaction.signal,
    poll: async () => {
      const data = await postFor(
        `https://${host}/login/oauth/access_token`,
        {
          form: {
            client_id: CLIENT_ID,
            device_code: deviceCode,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          },
        },
        { what: "GitHub sign-in", signal: interaction.signal, allowError: true },
      );
      if (typeof data.access_token === "string") return { done: data.access_token };
      if (data.error === "authorization_pending") return { pending: true };
      if (data.error === "slow_down")
        return { slowDown: true, interval: typeof data.interval === "number" ? data.interval : undefined };
      throw new Error(`GitHub sign-in failed: ${String(data.error_description ?? data.error ?? "no token")}`);
    },
  });
  interaction.notify({ type: "progress", message: "Getting a Copilot token…" });
  const credential = await copilotToken(githubToken, domain, interaction.signal);
  interaction.notify({ type: "progress", message: "Enabling models…" });
  await enableModels(credential, interaction.signal);
  return credential;
}

export const githubCopilotLogin: OAuthFlow = {
  name: "GitHub Copilot",
  subscription: true,
  login,
  refresh: (credential, signal) => copilotToken(credential.refresh, enterpriseDomain(credential), signal),
};
