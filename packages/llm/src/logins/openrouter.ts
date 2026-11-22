/**
 * OpenRouter sign-in: OAuth with PKCE whose result is an ordinary, billed API key (not a subscription). OpenRouter
 * sends no `state`, so the redirect page lives under a random path that only this login knows.
 */
import type { ApiKeyCredential } from "../credentials.ts";
import type { LoginInteraction } from "../types.ts";
import { type OAuthFlow, pkce, postFor, startCallbackServer, waitForCode } from "./oauth.ts";

const AUTHORIZE_URL = "https://openrouter.ai/auth";
const KEY_URL = "https://openrouter.ai/api/v1/auth/keys";

async function login(interaction: LoginInteraction): Promise<ApiKeyCredential> {
  const { verifier, challenge } = await pkce();
  const server = startCallbackServer({
    port: 0,
    path: `/oauth/callback/${crypto.randomUUID()}`,
    redirectHost: "127.0.0.1",
    providerName: "OpenRouter",
  });
  if (!server) throw new Error("cockpit could not open a local page for the OpenRouter sign-in.");
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    callback_url: server.redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  interaction.notify({
    type: "auth_url",
    url: url.href,
    instructions: "Sign in in your browser. If it cannot reach this computer, paste the address it ends on.",
  });
  const params = await waitForCode(interaction, server, {
    message: "Waiting for the browser, or paste the final address here:",
    placeholder: server.redirectUri,
  });
  const code = params.get("code");
  if (!code) throw new Error("The OpenRouter sign-in did not return a code.");
  interaction.notify({ type: "progress", message: "Getting an API key…" });
  const data = await postFor(
    KEY_URL,
    { json: { code, code_verifier: verifier, code_challenge_method: "S256" } },
    { what: "OpenRouter key exchange", signal: interaction.signal },
  );
  if (typeof data.key !== "string" || !data.key) throw new Error("OpenRouter returned no API key.");
  return { type: "api_key", key: data.key };
}

export const openrouterLogin: OAuthFlow = {
  name: "OpenRouter sign-in",
  subscription: false,
  login,
  // The key does not expire; earlier versions stored it as a login that never needs refreshing.
  refresh: async (credential) => credential,
};
