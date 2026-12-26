import { fmtCents } from "@/lib/money";

export interface BalanceDisplay {
  text: string;
  negative: boolean;
}

/** A card balance is money owed, its normal state, so it reads as owed in plain ink; red stays for cash below zero. */
export function balanceDisplay(isCreditCard: boolean, cents: number, format: (amount: number) => string = fmtCents): BalanceDisplay {
  if (!isCreditCard) return { text: format(cents), negative: cents < 0 };
  if (cents > 0) return { text: `${format(cents)} credit`, negative: false };
  return { text: `${format(Math.abs(cents))} owed`, negative: false };
}
