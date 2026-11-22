/**
 * "Sign in with ChatGPT" for agents: OAuth authorization code with PKCE against auth.openai.com. Each sign-in
 * registers its own client (the callback carries the issued `client_id`, needed again for refreshes) and asks for
 * a token the Responses API at api.openai.com accepts, billed to the ChatGPT plan.
 */
import type { OAuthCredential } from "../credentials.ts";
import type { LoginInteraction } from "../types.ts";
import {
  type OAuthFlow,
  pkce,
  postFor,
  randomToken,
  startCallbackServer,
  tokensFrom,
  waitForCode,
} from "./oauth.ts";

const AUTHORIZE_URL = "https://auth.openai.com/api/accounts/authorize";
const TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token";
const RESOURCE = "https://api.openai.com/v1";
const DIRECT_SCOPE = "chatgpt.tokens.use.direct";
const SCOPE = `openid profile email offline_access resource.invoke ${DIRECT_SCOPE}`;
const CALLBACK_PORT = 1455;
const CALLBACK_PATH = "/auth/callback";
const REDIRECT_URI = `http://127.0.0.1:${CALLBACK_PORT}${CALLBACK_PATH}`;

function credentialFrom(data: Record<string, unknown>, clientId: string, what: string): OAuthCredential {
  const scopes = typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : [];
  if (!scopes.includes(DIRECT_SCOPE)) throw new Error(`${what}: the grant does not allow direct API use.`);
  return { ...tokensFrom(data, what, 3 * 60_000), clientId, scopes };
}

async function login(interaction: LoginInteraction, accountId: string): Promise<OAuthCredential> {
  const { verifier, challenge } = await pkce();
  const state = randomToken();
  const server = startCallbackServer({
    port: CALLBACK_PORT,
    path: CALLBACK_PATH,
    redirectHost: "127.0.0.1",
    providerName: "ChatGPT",
    check: (params) => (params.get("state") === state ? undefined : "The sign-in state did not match."),
  });
  if (!server) {
    throw new Error(
      `Port ${CALLBACK_PORT} is in use, probably by another ChatGPT sign-in or the Codex CLI. Finish or cancel that one and try again.`,
    );
  }
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: "dynamic_agent_client",
    agent_name_hint: "cockpit",
    // OpenAI tells installations apart by a stable id; the account id is stable across re-logins.
    ext_agent_host_id: `urn:uuid:${accountId.toLowerCase()}`,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    resource: RESOURCE,
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    nonce: randomToken(),
  }).toString();
  interaction.notify({
    type: "auth_url",
    url: url.href,
    instructions: "Sign in in your browser. If it cannot reach this computer, paste the address it ends on.",
  });
  const params = await waitForCode(interaction, server, {
    message: "Waiting for the browser, or paste the final address here:",
    placeholder: REDIRECT_URI,
  });
  const code = params.get("code");
  const clientId = params.get("client_id")?.trim();
  if (!code || !clientId) throw new Error("The ChatGPT sign-in did not return a code and client id.");
  if (params.get("state") !== state) throw new Error("The sign-in state did not match; start again.");
  interaction.notify({ type: "progress", message: "Exchanging the code for tokens…" });
  const data = await postFor(
    TOKEN_URL,
    {
      form: {
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT_URI,
        resource: RESOURCE,
      },
    },
    { what: "ChatGPT token exchange", signal: interaction.signal },
  );
  return credentialFrom(data, clientId, "ChatGPT token exchange");
}

async function refresh(credential: OAuthCredential, signal: AbortSignal): Promise<OAuthCredential> {
  const clientId = typeof credential.clientId === "string" ? credential.clientId : "";
  if (!clientId) throw new Error("The stored ChatGPT login has no client id; sign in again.");
  const data = await postFor(
    TOKEN_URL,
    {
      form: {
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: credential.refresh,
        resource: RESOURCE,
      },
    },
    { what: "ChatGPT token refresh", signal },
  );
  return credentialFrom(data, clientId, "ChatGPT token refresh");
}

export const openaiLogin: OAuthFlow = { name: "ChatGPT subscription", subscription: true, login, refresh };
