import { expect, test } from "vitest";
import { transactionSearchPath } from "@/api/transactions";
import { activityEvidenceUrl, activityRemainderUrl, parseActivityMetric } from "./evidence";

test("evidence encodes IDs/dates and keeps refunds in net spending", () => {
  const range = { startDate: "2026-08-26", endDate: "2026-09-05" };
  const url = new URL(activityEvidenceUrl(range, "spending", "food & drink"), "https://worthnook.invalid");
  expect(url.searchParams.get("category")).toBe("food & drink");
  expect(url.searchParams.get("metric")).toBe("spending");
  expect(url.searchParams.has("flow")).toBe(false);
  expect(activityEvidenceUrl(range, "spending", null)).toContain("uncat=1");
  const remainder = new URL(activityRemainderUrl(range, ["food", "travel", null]), "https://worthnook.invalid");
  expect(remainder.searchParams.getAll("excludeCategory")).toEqual(["food", "travel"]);
  expect(remainder.searchParams.get("excludeUncat")).toBe("1");
  expect(parseActivityMetric("spending")).toBe("spending");
  expect(parseActivityMetric("toString")).toBeUndefined();
  expect(transactionSearchPath(range, undefined, undefined, "cursor", [], "spending")).toContain("cursor=cursor&metric=spending");
});
