/**
 * Kimi Code subscription sign-in: the OAuth device flow (RFC 8628) against auth.kimi.com. The access token is
 * sent as a bearer token to api.kimi.com/coding.
 */
import type { OAuthCredential } from "../credentials.ts";
import type { LoginInteraction } from "../types.ts";
import { httpsUrl, type OAuthFlow, pollDevice, postFor, tokensFrom } from "./oauth.ts";

const CLIENT_ID = "17e5f671-d194-4dfb-9706-5516cb48c098";
const AUTH_HOST = "https://auth.kimi.com";
const GRANT_DEVICE = "urn:ietf:params:oauth:grant-type:device_code";

async function login(interaction: LoginInteraction): Promise<OAuthCredential> {
  const device = await postFor(
    `${AUTH_HOST}/api/oauth/device_authorization`,
    { form: { client_id: CLIENT_ID } },
    { what: "Kimi device code", signal: interaction.signal },
  );
  const verificationUri = httpsUrl(device.verification_uri_complete) ?? httpsUrl(device.verification_uri);
  if (typeof device.device_code !== "string" || typeof device.user_code !== "string" || !verificationUri) {
    throw new Error("Kimi returned no device code.");
  }
  interaction.notify({ type: "device_code", userCode: device.user_code, verificationUri });
  const deviceCode = device.device_code;
  return pollDevice<OAuthCredential>({
    intervalSeconds: typeof device.interval === "number" ? device.interval : undefined,
    expiresInSeconds: typeof device.expires_in === "number" ? device.expires_in : undefined,
    signal: interaction.signal,
    poll: async () => {
      const data = await postFor(
        `${AUTH_HOST}/api/oauth/token`,
        { form: { client_id: CLIENT_ID, device_code: deviceCode, grant_type: GRANT_DEVICE } },
        { what: "Kimi sign-in", signal: interaction.signal, allowError: true },
      );
      if (typeof data.access_token === "string") return { done: tokensFrom(data, "Kimi sign-in") };
      if (data.error === "authorization_pending") return { pending: true };
      if (data.error === "slow_down")
        return { slowDown: true, interval: typeof data.interval === "number" ? data.interval : undefined };
      if (data.error === "access_denied") throw new Error("The Kimi sign-in was denied.");
      if (data.error === "expired_token") throw new Error("The Kimi code expired; start the login again.");
      throw new Error(`Kimi sign-in failed: ${String(data.error_description ?? data.error ?? "no token")}`);
    },
  });
}

async function refresh(credential: OAuthCredential, signal: AbortSignal): Promise<OAuthCredential> {
  const data = await postFor(
    `${AUTH_HOST}/api/oauth/token`,
    { form: { client_id: CLIENT_ID, grant_type: "refresh_token", refresh_token: credential.refresh } },
    { what: "Kimi token refresh", signal },
  );
  const fresh = tokensFrom(data, "Kimi token refresh");
  return { ...credential, ...fresh, refresh: fresh.refresh || credential.refresh };
}

export const kimiCodingLogin: OAuthFlow = {
  name: "Kimi Code subscription",
  subscription: true,
  login,
  refresh,
};
