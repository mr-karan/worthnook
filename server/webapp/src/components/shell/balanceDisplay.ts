import { fmtCents, fmtCentsSigned } from "@/lib/money";

export interface BalanceDisplay {
  text: string;
  negative: boolean;
}

/** A card balance is money owed, its normal state, so it reads as owed in plain ink; red stays for cash below zero. */
export function balanceDisplay(isCreditCard: boolean, cents: number): BalanceDisplay {
  if (!isCreditCard) return { text: fmtCentsSigned(cents), negative: cents < 0 };
  if (cents > 0) return { text: `${fmtCents(cents)} credit`, negative: false };
  return { text: `${fmtCents(Math.abs(cents))} owed`, negative: false };
}
