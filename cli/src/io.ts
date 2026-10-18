export function output(
  config: { json: boolean },
  data: unknown,
  human: () => string,
): void {
  const body = config.json ? JSON.stringify(data, null, 2) : human();
  process.stdout.write(body + "\n");
}

export interface ErrorReport {
  message: string;
  code?: string;
  status?: number;
  details?: Record<string, unknown>;
  hint?: string;
}

/** With --json, stderr gets one JSON object and stdout stays empty, so scripts never parse prose. */
export function writeError(json: boolean, report: ErrorReport): void {
  if (json) {
    const body: Record<string, unknown> = { error: report.message, ...report.details };
    if (report.code !== undefined) body.code = report.code;
    if (report.status !== undefined) body.status = report.status;
    process.stderr.write(JSON.stringify(body) + "\n");
    return;
  }
  const lines = [`worthnook: ${report.message}`];
  if (report.hint) lines.push(`  ${report.hint}`);
  process.stderr.write(lines.join("\n") + "\n");
}
