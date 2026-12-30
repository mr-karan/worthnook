import type { Context } from "hono";

import type { AppEnv } from "../app.ts";
import { log } from "../log.ts";
import { clientAddress } from "../middleware/rate_limit.ts";

type Reason = "wrong_password" | "unknown_username" | "wrong_recovery_code" | "wrong_passkey" | "unknown_token" | "wrong_origin";

/**
 * One line for each refused credential, with the address fail2ban needs.
 * Log a username only if somebody has it: anything else typed there may be a password in the wrong box.
 */
export function logRefusal(c: Context<AppEnv>, reason: Reason, fields: Record<string, unknown> = {}): void {
  log.warn("auth_failed", { reason, ip: clientAddress(c, c.get("config").trustProxy), requestId: c.get("requestId"), ...fields });
}
