import type { Capture } from "@/api/captures";
import { fmtCents } from "@/lib/money";

/** The server read the amount but matched no account: the one gap a person fills in a tap. */
export function needsAccount(capture: Capture): boolean {
  const draft = capture.draft;
  return draft !== null && draft.amountCents > 0 && draft.accountId === null;
}

/** One waiting message in one line; "could not be read" only when there is no draft to show. */
export function captureLine(capture: Capture, categoryName: (id: string) => string | undefined): string {
  if (!needsAccount(capture) || capture.draft === null) return "1 bank message could not be read";
  const draft = capture.draft;
  const category = draft.categoryId ? categoryName(draft.categoryId) : undefined;
  const parts = [fmtCents(draft.amountCents), category].filter((part): part is string => Boolean(part));
  return `${parts.join(" · ")}: which account paid?`;
}

/** Activity's notice row; `more` means the server's page ended before the list did. */
export function captureSummary(captures: Capture[], more: boolean, categoryName: (id: string) => string | undefined): string {
  const only = captures[0];
  if (captures.length === 1 && !more && only) return captureLine(only, categoryName);
  const number = `${more ? "At least " : ""}${captures.length}`;
  const missingAccount = captures.filter(needsAccount).length;
  if (missingAccount === captures.length) return `${number} bank messages need an account`;
  if (missingAccount === 0) return `${number} bank messages could not be read`;
  return `${number} bank messages to add`;
}
