import {
  browserSupportsWebAuthn, startAuthentication, startRegistration,
  type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { api } from "@/lib/api";

export const supportsPasskeys = () => window.isSecureContext !== false && browserSupportsWebAuthn();
type Ceremony<T> = { challengeId: string; options: T };

export async function addPasskey(currentPassword?: string) {
  const base = "/api/v1/auth/passkeys/register";
  const { options, challengeId } = await api.post<Ceremony<PublicKeyCredentialCreationOptionsJSON>>(
    base + "/options", { currentPassword });
  // Some password managers only let a passkey lock an offline copy if that is asked for when it is made.
  const response = await startRegistration({ optionsJSON: { ...options, extensions: { ...options.extensions, prf: {} } } });
  await api.post(base + "/verify", { response, challengeId, currentPassword });
}

export async function passkeyLogin() {
  const base = "/api/v1/auth/passkeys/login";
  const { options, challengeId } = await api.post<Ceremony<PublicKeyCredentialRequestOptionsJSON>>(base + "/options");
  const response = await startAuthentication({ optionsJSON: options });
  await api.post(base + "/verify", { response, challengeId });
}
