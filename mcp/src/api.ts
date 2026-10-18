export * from "../../server/src/mcp/api.ts";
import type { Config, Request } from "../../server/src/mcp/api.ts";
import packageJson from "../package.json" with { type: "json" };

/** Adapter and server must share major.minor. A patch release keeps the tool schema. */
export function compatibleRelease(server: string, adapter: string = packageJson.version): boolean {
  const release = (version: string) => /^(\d+)\.(\d+)\.\d+(?:[-+].*)?$/.exec(version)?.slice(1, 3).join(".");
  const expected = release(adapter);
  return expected !== undefined && release(server) === expected;
}

export function loadConfig(env = process.env): Config {
  const input = env.WORTHNOOK_SERVER_URL?.trim();
  if (!input) throw new Error("WORTHNOOK_SERVER_URL is required");
  const url = new URL(input);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error("Server URL must be http(s) without embedded credentials");
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  return { server: url.toString().replace(/\/$/, ""), ...(env.WORTHNOOK_API_KEY ? { apiKey: env.WORTHNOOK_API_KEY } : {}) };
}

export async function assertHealth(request: Request, log: (text: string) => void = console.error): Promise<void> {
  const health = await request<{ status: string; db: boolean; version: string; revision: string }>("/health");
  if (health.status !== "ok" || health.db !== true || typeof health.version !== "string" || !compatibleRelease(health.version) || !health.revision) {
    const [major, minor] = packageJson.version.split(".");
    throw new Error(`Incompatible Worthnook server: expected a healthy ${major}.${minor}.x release with revision, got ${JSON.stringify(health)}`);
  }
  log(`Worthnook server version ${health.version}, revision ${health.revision}`);
}
