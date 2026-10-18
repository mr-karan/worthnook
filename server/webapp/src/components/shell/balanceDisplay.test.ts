import { expect, test } from "vitest";

import { balanceDisplay } from "./balanceDisplay";

test("a card balance reads as money owed, never as an alarm", () => {
  expect(balanceDisplay(true, -69_630_00)).toEqual({ text: "₹69,630.00 owed", negative: false });
  expect(balanceDisplay(true, 0)).toEqual({ text: "₹0.00 owed", negative: false });
  expect(balanceDisplay(true, 500_00)).toEqual({ text: "₹500.00 credit", negative: false });
});

test("a cash balance below zero stays red", () => {
  expect(balanceDisplay(false, -1_693_00)).toEqual({ text: "-₹1,693.00", negative: true });
  expect(balanceDisplay(false, 78_913_00)).toEqual({ text: "₹78,913.00", negative: false });
});
