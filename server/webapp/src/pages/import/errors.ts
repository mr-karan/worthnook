import { ApiError } from "@/lib/api";

export interface DescribedImportError {
  kind: "stale" | "connection_unknown" | "network" | "backup" | "limit" | "auth" | "format" | "other";
  title: string;
  detail: string;
}

/** The server's sentence already says what to do. */
const BUDGET_ERRORS = new Set(["not_actual", "unknown_version", "damaged", "budget_too_large", "name_too_long", "amount_out_of_range"]);

export function describeImportError(
  error: unknown,
  phase: "preview" | "import",
  currencyCode: string,
): DescribedImportError {
  if (error instanceof ApiError) {
    const code = typeof error.details?.code === "string" ? error.details.code : "";
    if (error.status === 409 && code === "preview_changed") {
      return {
        kind: "stale",
        title: "The ledger changed since this preview.",
        detail: "The preview has been refreshed. Check the updated figures and try again.",
      };
    }
    if (error.status === 503 && code === "backup_failed") {
      return {
        kind: "backup",
        title: "Nothing was saved because the backup failed.",
        detail: `${error.message} Check the backup folder on the server, then try again.`,
      };
    }
    if (error.status === 413 && code === "payload_too_large") {
      return {
        kind: "limit",
        title: "This file is over 16 MB.",
        detail: "Split it into smaller files and import them one at a time.",
      };
    }
    if (error.status === 413 && code === "too_many_entries") {
      const tooManyLines = /lines/i.test(error.message);
      return {
        kind: "limit",
        title: tooManyLines ? "This file has too many lines." : "This file has more than 25,000 entries.",
        detail: "Split it into smaller files and import them one at a time.",
      };
    }
    if (error.status === 422 && code === "too_many_columns") {
      return {
        kind: "limit",
        title: "This file has more than 200 columns.",
        detail: "Check the separator setting or remove extra columns from the file.",
      };
    }
    if (BUDGET_ERRORS.has(code)) return { kind: "format", title: error.message, detail: "" };
    if (error.status === 422 && code === "currency_mismatch") {
      return {
        kind: "format",
        title: error.message || `Only ${currencyCode} can be imported.`,
        detail: `Export the file in ${currencyCode} or change the ledger currency while the ledger is empty.`,
      };
    }
    if (error.status === 400 && code === "invalid_encoding") {
      return {
        kind: "format",
        title: "The file does not match the chosen text encoding.",
        detail: "Switch the text encoding below and try again.",
      };
    }
    if (error.status === 401 || code === "unauthorized") {
      return {
        kind: "auth",
        title: "Sign in as the household owner to import.",
        detail: "Your session ended or login is turned off on the server.",
      };
    }
    if (error.status === 403 && code === "demo") {
      return {
        kind: "auth",
        title: "Import is off in the demo.",
        detail: "",
      };
    }
    if (error.status === 403) {
      return {
        kind: "auth",
        title: "Only the household owner signed in on the web can import.",
        detail: "",
      };
    }
    if (error.status === 0 || error.status === 502 || error.status === 504) {
      if (phase === "import") {
        return {
          kind: "connection_unknown",
          title: "The connection dropped during the import.",
          detail: "It isn't clear whether the entries were saved. Check again with a new preview. Any rows already saved will show as already imported.",
        };
      }
      return {
        kind: "network",
        title: "Could not reach the server.",
        detail: "Check your connection and try again.",
      };
    }
    return {
      kind: "other",
      title: error.message || "Could not process this file.",
      detail: "Check your settings and try again.",
    };
  }
  if (phase === "import") {
    return {
      kind: "connection_unknown",
      title: "The connection dropped during the import.",
      detail: "It isn't clear whether the entries were saved. Check again with a new preview. Any rows already saved will show as already imported.",
    };
  }
  return {
    kind: "other",
    title: error instanceof Error && error.message ? error.message : "Could not process this file.",
    detail: "Try again.",
  };
}
