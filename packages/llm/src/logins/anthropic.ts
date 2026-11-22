/**
 * Claude Pro/Max sign-in: OAuth authorization code with PKCE against claude.ai, using the public client id of
 * Claude Code. The browser returns to a page on this machine, or, when it runs elsewhere, Anthropic shows a code
 * to paste.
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

const CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const AUTHORIZE_URL = "https://claude.ai/oauth/authorize";
const TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
const PASTE_REDIRECT_URI = "https://platform.claude.com/oauth/code/callback";
const CALLBACK_PORT = 53692;
const SCOPES = "org:create_api_key user:profile user:inference user:sessions:claude_code";

async function login(interaction: LoginInteraction): Promise<OAuthCredential> {
  const method = await interaction.prompt({
    type: "select",
    message: "How do you want to sign in to Claude?",
    options: [
      { id: "browser", label: "In the browser on this computer" },
      { id: "paste", label: "On another device, then paste the code" },
    ],
  });
  const { verifier, challenge } = await pkce();
  const state = randomToken();
  const server =
    method === "browser"
      ? startCallbackServer({
          port: CALLBACK_PORT,
          path: "/callback",
          redirectHost: "localhost",
          providerName: "Claude",
          check: (params) => (params.get("state") === state ? undefined : "The sign-in state did not match."),
          anyPortFallback: true,
        })
      : undefined;
  const redirectUri = server?.redirectUri ?? PASTE_REDIRECT_URI;
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    code: "true",
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: SCOPES,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  }).toString();
  interaction.notify({
    type: "auth_url",
    url: url.href,
    instructions: server
      ? "Sign in in your browser. If it cannot reach this computer, paste the address it ends on."
      : "Sign in in your browser, then paste the code Claude shows.",
  });
  const params = await waitForCode(interaction, server, {
    message: server
      ? "Waiting for the browser, or paste the final address here:"
      : "Paste the code Claude shows:",
    placeholder: server ? redirectUri : "code#state",
  });
  const code = params.get("code");
  if (!code) throw new Error("The sign-in did not return a code.");
  const returnedState = params.get("state");
  if (returnedState && returnedState !== state)
    throw new Error("The sign-in state did not match; start again.");
  interaction.notify({ type: "progress", message: "Exchanging the code for tokens…" });
  const data = await postFor(
    TOKEN_URL,
    {
      json: {
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        code,
        state,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
    },
    { what: "Claude token exchange", signal: interaction.signal },
  );
  return tokensFrom(data, "Claude token exchange");
}

async function refresh(credential: OAuthCredential, signal: AbortSignal): Promise<OAuthCredential> {
  const data = await postFor(
    TOKEN_URL,
    { json: { grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: credential.refresh } },
    { what: "Claude token refresh", signal },
  );
  const fresh = tokensFrom(data, "Claude token refresh");
  return { ...credential, ...fresh, refresh: fresh.refresh || credential.refresh };
}

export const anthropicLogin: OAuthFlow = { name: "Claude Pro/Max", subscription: true, login, refresh };
