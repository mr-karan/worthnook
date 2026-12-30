import { ConfigError } from "./config.ts";
import { log } from "./log.ts";

/** Runs a startup step. A setting the operator must fix ends the process with one log line, not a stack trace. */
export function orExit<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    log.error("startup_refused", { message: error.message });
    process.exit(1);
  }
}
