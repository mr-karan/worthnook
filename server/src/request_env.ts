export const INTERNAL_CALLER_ADDRESS = Symbol("verified internal caller address");
export const INTERNAL_OAUTH_ACCESS = Symbol("internal OAuth access token");

export type AppBindings = {
  server?: Bun.Server<unknown>;
  [INTERNAL_CALLER_ADDRESS]?: { address: string | undefined };
  [INTERNAL_OAUTH_ACCESS]?: { token: string };
};
