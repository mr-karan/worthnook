import { afterEach, expect, test } from "vitest";
import { resetActiveCurrencyMetadata, setActiveCurrencyMetadata } from "@/lib/money";
import { conditionRow, parseCondition } from "./conditionValues";

afterEach(resetActiveCurrencyMetadata);

test("blank and malformed amounts cannot become zero", () => {
  setActiveCurrencyMetadata("INR", 2);
  for (const value of ["", " ", "NaN", "Infinity", "1e3", "1.234"]) {
    expect(parseCondition({ field: "amount", op: "is", value }).error).toBeTruthy();
  }
  expect(parseCondition({ field: "amount", op: "is", value: "0" }).condition?.value).toBe(0);
});

test("ranges require two valid amounts in order", () => {
  setActiveCurrencyMetadata("INR", 2);
  for (const upper of [undefined, "", "bad", "-11"]) {
    expect(parseCondition({ field: "amount", op: "between", value: "-10", upper }).error).toBeTruthy();
  }
  expect(parseCondition({ field: "amount", op: "between", value: "-10", upper: "20.50" }).condition?.value).toEqual([-1000, 2050]);
});

test("money entry and editing use the household scale", () => {
  for (const [code, digits, value, minor] of [["JPY", 0, "500", 500], ["KWD", 3, "-1.234", -1234]] satisfies [string, number, string, number][]) {
    setActiveCurrencyMetadata(code, digits);
    const condition = { field: "amount", op: "is", value: minor };
    expect(conditionRow(condition).value).toBe(value);
    expect(parseCondition(conditionRow(condition)).condition).toEqual(condition);
  }
  resetActiveCurrencyMetadata();
  expect(parseCondition({ field: "amount", op: "is", value: "500" }).error).toBeTruthy();
});

test("dates and date parts must be real calendar values", () => {
  for (const [op, value] of [["is", "2026-02-30"], ["month", "0"], ["month", "13"], ["month", "1.5"], ["year", "1969"], ["year", "10000"]]) {
    expect(parseCondition({ field: "date", op, value }).error).toBeTruthy();
  }
  expect(parseCondition({ field: "date", op: "is", value: "2024-02-29" }).condition?.value).toBe("2024-02-29");
});

test("named selections preserve IDs and reject empty lists", () => {
  expect(parseCondition({ field: "account", op: "oneOf", value: "a1,a2" }).condition?.value).toEqual(["a1", "a2"]);
  expect(parseCondition({ field: "category", op: "oneOf", value: "" }).error).toBeTruthy();
  expect(parseCondition({ field: "payee", op: "oneOf", value: "coffee,,tea" }).error).toBeTruthy();
});
