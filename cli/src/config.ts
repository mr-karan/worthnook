import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

export interface GlobalFlags {
  server?: string;
  apiKey?: string;
  apiKeyFile?: string;
  json: boolean;
}

export interface CliConfig {
  server: string;
  apiKey?: string;
  json: boolean;
}

export class ConfigError extends Error {}

function readEnvironmentConfig(env = process.env): {
  server?: string;
  apiKey?: string;
} {
  return {
    server: env.WORTHNOOK_SERVER_URL,
    apiKey: env.WORTHNOOK_API_KEY,
  };
}

const SETUP = `Pass the server address and a private API key file:

  worthnook --server https://worthnook.example.com --api-key-file "$HOME/.config/worthnook/api-key" accounts

Create a key in the web app under Settings > API keys. Save it in a regular
file outside any Git checkout with permissions 0600. Do not put the key
in a command argument or environment variable.

The public health command needs only --server.`;

function isInsideCheckout(path: string): boolean {
  let directory = dirname(path);
  while (true) {
    if (existsSync(join(directory, ".git"))) return true;
    const parent = dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}

function readApiKeyFile(path: string): string {
  if (path.length === 0 || path.includes("\0")) {
    throw new ConfigError("--api-key-file requires a valid, non-empty file path.");
  }
  let descriptor: number | undefined;
  try {
    if (!lstatSync(path).isFile()) {
      throw new ConfigError("--api-key-file must name a regular file, not a directory, symlink, or device.");
    }
    if (isInsideCheckout(realpathSync(path))) {
      throw new ConfigError("--api-key-file must be outside any Git checkout.");
    }
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(descriptor);
    if (!stat.isFile()) {
      throw new ConfigError("--api-key-file must name a regular file.");
    }
    if ((stat.mode & 0o7777) !== 0o600) {
      throw new ConfigError("--api-key-file must have permissions 0600. Run chmod 600 on the file.");
    }
    const key = readFileSync(descriptor, "utf8").trim();
    if (key.length === 0) {
      throw new ConfigError("--api-key-file is empty. Save one API key in the file.");
    }
    if (!/^[\x21-\x7e]+$/.test(key)) {
      throw new ConfigError("--api-key-file must contain one API key without whitespace or control characters.");
    }
    return key;
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError("Cannot read --api-key-file. Check that the path names an accessible regular file.");
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function resolveConfig(flags: GlobalFlags, env = process.env): CliConfig {
  const environment = readEnvironmentConfig(env);
  const server = flags.server ?? environment.server;
  if (!server) {
    throw new ConfigError(`Missing server URL.\n\n${SETUP}`);
  }
  if (flags.apiKeyFile !== undefined && flags.apiKey !== undefined) {
    throw new ConfigError("Use only --api-key-file when supplying a key file. Do not combine it with --api-key.");
  }
  const apiKey = flags.apiKeyFile !== undefined
    ? readApiKeyFile(flags.apiKeyFile)
    : flags.apiKey ?? environment.apiKey;
  return {
    server: server.replace(/\/$/, ""),
    ...(apiKey ? { apiKey } : {}),
    json: flags.json,
  };
}
