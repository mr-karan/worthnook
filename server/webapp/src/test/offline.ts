import { vi } from "vitest";

/** The browser's Cache storage, held in memory. */
export function stubCaches() {
  const stores = new Map<string, Map<string, Response>>();
  vi.stubGlobal("caches", {
    has: async (name: string) => stores.has(name),
    delete: async (name: string) => stores.delete(name),
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return {
        match: async (path: string) => store.get(path)?.clone(),
        put: async (path: string, response: Response) => { store.set(path, response); },
        delete: async (path: string) => store.delete(path),
        keys: async () => [...store.keys()].map((path) => ({ url: "https://worthnook.test" + path })),
      };
    },
  });
  /** Every byte kept on the device, as text. */
  return async () => (await Promise.all([...stores.values()].flatMap((store) => [...store.values()].map(async (response) =>
    [...response.headers.values()].join() + Buffer.from(await response.clone().arrayBuffer()).toString("latin1"))))).join("\n");
}

/** A device whose passkeys each hold a secret of their own. `choose` names the one the person picks next. */
export function stubPasskeys(supportsLock = true) {
  const device = { asked: 0, choose: "mine" };
  vi.stubGlobal("PublicKeyCredential", class {});
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator) as Navigator, { credentials: { get: async ({ publicKey }: CredentialRequestOptions) => {
    device.asked += 1;
    const allowed = publicKey!.allowCredentials!.map(({ id }) => Buffer.from(id as Uint8Array).toString());
    if (allowed.length && !allowed.includes(device.choose)) throw new DOMException("No such passkey", "NotAllowedError");
    const salt = Buffer.from(publicKey!.extensions!.prf!.eval!.first as Uint8Array);
    const secret = await crypto.subtle.digest("SHA-256", Buffer.concat([Buffer.from(device.choose), salt]));
    return { rawId: new TextEncoder().encode(device.choose).buffer, getClientExtensionResults: () => supportsLock ? { prf: { results: { first: secret } } } : {} };
  } } }));
  return device;
}
