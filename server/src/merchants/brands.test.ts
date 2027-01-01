import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

import { USUAL_CATEGORIES } from "../ai/payee_rules.ts";
import { BRANDS, brandOfAccount, brandOfPayee, brandWords, knownName } from "./brands.ts";
import { payeeFromStatement } from "./statement.ts";

const shared = JSON.parse(readFileSync(new URL("../../../cross_runtime_vectors/brands.json", import.meta.url), "utf8")) as Record<"payees" | "accounts", [string, string | null][]>;
const logos = new URL("../../webapp/public/brands/", import.meta.url);

test.each(shared.payees)("the payee %j is %j", (name, id) => { expect(brandOfPayee(name)?.id ?? null).toBe(id); });
test.each(shared.accounts)("the account %j is %j", (name, id) => { expect(brandOfAccount(name)?.id ?? null).toBe(id); });

test("every brand is listed once, in categories the app knows, with its logo file", () => {
  const ids = BRANDS.map(brand => brand.id);
  expect(new Set(ids).size).toBe(ids.length);
  const names = BRANDS.flatMap(brand => [brand.name, ...brand.names ?? []].map(name => brandWords(name)));
  expect(names.filter((name, i) => !name || names.indexOf(name) !== i)).toEqual([]);
  expect([...new Set(BRANDS.flatMap(brand => brand.category ?? []))].filter(category => !USUAL_CATEGORIES.has(category))).toEqual([]);
  expect(readdirSync(logos).filter(file => file.endsWith(".webp")).sort()).toEqual(BRANDS.filter(brand => brand.logo).map(brand => `${brand.id}.webp`).sort());
  expect(existsSync(new URL("NOTICE.md", logos))).toBe(true);
});

test.each([
  ["Swiggy India Pvt", "Swiggy"], ["Apollo Pharmacy Jayanagar", null], ["Blink Commerce Private Limited Gurgaon", "Blinkit"], ["Corner store", null],
])("the known name of %j is %j", (printed, name) => { expect(knownName(printed)).toBe(name); });

// Layouts from upi-lab and public examples. The names and numbers are made up.
test.each([
  ["UPI-SWIGGY-swiggy@icici-ICIC0000001-634512907745-UPI", "Swiggy"],
  ["UPI-SRI LAKSHMI MEDICALS-q123456@ybl-YESB0YBLUPI-634512907745-PAYMENT", "Sri Lakshmi Medicals"],
  ["UPI-BUNDL TECHNOLOGIES-upiswiggy@icici-ICIC0DC0099-634512907745-FOOD", "Swiggy"],
  ["TO TRANSFER-UPI/DR/634512907745/ZEPTO/YESB/zepto@ybl/Payment--", "Zepto"],
  ["UPI/BLINKIT/blinkit@hdfcbank/Payment fr/HDFC BANK/634512907745/ICI123", "Blinkit"],
  ["UPI/P2M/634512907745/NATURES BASKET/Payment/AXIS BANK", "Nature's Basket"],
  ["UPI/P2A/634512907745/ZARA SHEIKH/Lunch/HDFC BANK", "Zara Sheikh"],
  ["POS 459150XXXXXX3307 THIRD WAVE COFFEE BANGALORE", "Third Wave Coffee"],
  ["POS 459150XXXXXX3307 RAJU STORES PUNE", "Raju Stores"],
  ["IMPS-634512907745-RAMESH KUMAR-SBIN-XXXXXXXX1234-RENT", "Ramesh Kumar"],
  ["RAZ*ZOMATO", "Zomato"], ["PYU*CORNER SHOP", "Corner Shop"],
  ["BUNDL TECHNOLOGIES PVT LTD", "Swiggy"],
  ["Bundl Technologies Pvt Ltd", null], ["Shop", null], ["Transfer : Savings", null], ["CORNER SHOP", null], ["UPI", null], ["", null],
])("a statement's %j was paid to %j", (line, payee) => { expect(payeeFromStatement(line)).toBe(payee); });
