import { stableId } from "../canonical_ids.ts";
import { TEXT_MAX_CHARS } from "../limits.ts";
import { transferNotes } from "../transactions/transfers.ts";
import type { Issue, Pending } from "./write.ts";

/** YNAB names the other account in the payee of both sides. */
export const TRANSFER_PAYEE = /^Transfer : (.+)$/;

/** Only an explicit destination or a confirmed pair can turn two entries into a transfer. */
export function transfers(entries: Pending[], pairs: [number, number][], ordinary: number[], refused: Issue[]) {
  const byRow = new Map(entries.map(e => [e.row, e]));
  const separate = new Set(ordinary);
  const linked = new Map<number, { transferGroupId: string; transferAccountId: string; notes: string | null }>();
  function link(a: Pending, b: Pending) {
    const [out, into] = a.amountCents < 0 ? [a, b] : [b, a];
    const notes = transferNotes(out.notes, into.notes);
    if (notes && notes.length > TEXT_MAX_CHARS) {
      refused.push({ row: a.row, code: "transfer_notes_too_long", reason: "The two transfer notes together are too long." });
      return;
    }
    const transferGroupId = stableId("transfer:" + out.id + into.id);
    linked.set(a.row, { transferGroupId, transferAccountId: b.accountId, notes });
    linked.set(b.row, { transferGroupId, transferAccountId: a.accountId, notes });
  }
  for (const [first, second] of pairs) {
    const a = byRow.get(first), b = byRow.get(second);
    if (!a || !b) {
      if (a || b) refused.push({ row: (a ?? b)!.row, code: "transfer_missing_pair", reason: "The other side of this transfer is left out." });
      continue;
    }
    if (linked.has(a.row) || linked.has(b.row) || a.date !== b.date || a.accountId === b.accountId ||
      !a.amountCents || a.amountCents !== -b.amountCents || separate.has(a.row) || separate.has(b.row)) {
      refused.push({ row: a.row, code: "invalid_transfer_pair", reason: "Pair opposite amounts once, on the same date in different accounts." });
    } else link(a, b);
  }
  // Two sides that name each other are one transfer. With a category on either, it may be spending, so a person decides.
  const names = new Set(entries.map(e => e.account));
  const named = Map.groupBy(entries.filter(e => e.amountCents && !e.category && !e.transferAccount && !linked.has(e.row) && !separate.has(e.row)), e => {
    const other = TRANSFER_PAYEE.exec(e.payeeName ?? "")?.[1];
    return other && names.has(other) && other !== e.account ? JSON.stringify([e.date, e.amountCents, e.account, other]) : "";
  });
  named.delete("");
  for (const [key, outs] of named) {
    const [date, cents, from, to] = JSON.parse(key) as [string, number, string, string];
    const ins = cents < 0 ? named.get(JSON.stringify([date, -cents, to, from])) : undefined;
    // Equal transfers on one day are interchangeable.
    if (ins?.length === outs.length) outs.forEach((out, i) => link(out, ins[i]!));
  }
  const remaining = entries.filter(e => !linked.has(e.row) && !separate.has(e.row));
  const key = (e: Pending, reverse = false) => JSON.stringify([e.date, reverse ? -e.amountCents : e.amountCents,
    reverse ? e.transferAccount : e.account, reverse ? e.account : e.transferAccount]);
  const directed = Map.groupBy(remaining.filter(e => e.transferAccount), e => key(e));
  const possible = Map.groupBy(remaining.filter(e => !e.transferAccount), e => e.date + ":" + e.amountCents);
  const accounts = new Map([...possible].map(([k, rows]) => [k, new Set(rows.map(r => r.accountId))]));
  for (const e of remaining) {
    if (linked.has(e.row)) continue;
    if (e.transferAccount) {
      const matches = directed.get(key(e, true));
      if (e.amountCents && matches?.length === 1 && directed.get(key(e))!.length === 1 && matches[0]!.accountId !== e.accountId) {
        link(e, matches[0]!);
        continue;
      }
    } else {
      const other = accounts.get(e.date + ":" + -e.amountCents);
      if (!e.amountCents || !other || (other.size === 1 && other.has(e.accountId))) continue;
    }
    refused.push({ row: e.row, code: "possible_transfer", reason: "Choose the matching transfer row or mark this as a separate entry.", entry: e });
  }
  return linked;
}
