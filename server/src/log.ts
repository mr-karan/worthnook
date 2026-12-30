// Every line is scanned for the live value of any secret-looking env var, and for keys saved in the app, and redacts it, whatever the field name.

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export function logLevel(): LogLevel {
  const raw = (process.env.WORTHNOOK_LOG_LEVEL ?? "").trim().toLowerCase();
  return Object.hasOwn(LEVEL_ORDER, raw) ? raw as LogLevel : "info";
}

/** Too much log beats a server that will not start, so a level that does not exist is only reported. */
export function warnOfUnknownLevel(): void {
  const raw = process.env.WORTHNOOK_LOG_LEVEL?.trim();
  if (raw && raw.toLowerCase() !== logLevel()) {
    log.warn("config_ignored", { message: `config: WORTHNOOK_LOG_LEVEL must be one of ${Object.keys(LEVEL_ORDER).join(", ")}, got "${raw}". Using info.` });
  }
}

const SECRET_ENV_NAME = /(key|secret|token|password|credential)/i;

function secretEnvValues(): string[] {
  const values: string[] = [];
  for (const [name, value] of Object.entries(process.env)) {
    if (value && value.length >= 6 && SECRET_ENV_NAME.test(name)) values.push(value);
  }
  return values;
}

const savedSecrets = new Set<string>();

/** Keeps a key an owner saved in the app out of every later line. */
export function redactFromLogs(secret: string | null | undefined): void {
  if (secret && secret.length >= 6) savedSecrets.add(secret);
}

function redact(text: string): string {
  let safe = text;
  for (const secret of [...secretEnvValues(), ...savedSecrets]) {
    safe = safe.split(secret).join("[redacted]");
  }
  return safe;
}

function emit(level: LogLevel, event: string, fields?: Record<string, unknown>): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[logLevel()]) return;
  const line = redact(
    JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }),
  );
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const log = {
  debug: (event: string, fields?: Record<string, unknown>) => emit("debug", event, fields),
  info: (event: string, fields?: Record<string, unknown>) => emit("info", event, fields),
  warn: (event: string, fields?: Record<string, unknown>) => emit("warn", event, fields),
  error: (event: string, fields?: Record<string, unknown>) => emit("error", event, fields),
};
