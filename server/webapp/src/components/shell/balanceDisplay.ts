import { fmtCents, fmtCentsSigned } from "@/lib/money";

export interface BalanceDisplay {
  text: string;
  negative: boolean;
}

/** How a server balance reads. A credit card balance is money owed, which is
 *  the normal state of a card, so it reads "₹69,630.00 owed" in plain ink. Red
 *  stays for a cash account below zero. */
export function balanceDisplay(isCreditCard: boolean, cents: number): BalanceDisplay {
  if (!isCreditCard) return { text: fmtCentsSigned(cents), negative: cents < 0 };
  if (cents > 0) return { text: `${fmtCents(cents)} credit`, negative: false };
  return { text: `${fmtCents(Math.abs(cents))} owed`, negative: false };
}
