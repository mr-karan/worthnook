/** @vitest-environment jsdom */
import { createElement, type ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "@/lib/api";
import { qk } from "./keys";
import {
  currencyMinorDigits,
  parseMajorUnits,
  resetActiveCurrencyMetadata,
  setActiveCurrencyMetadata,
} from "@/lib/money";

import { applyHouseholdCurrencyMetadata, useUsers } from "./users";

afterEach(resetActiveCurrencyMetadata);

describe("household currency metadata", () => {
  test("uses configured currency metadata to scale money", () => {
    expect(
      applyHouseholdCurrencyMetadata({
        users: [],
        currencyCode: "JPY",
        minorDigits: 0,
      }),
    ).toBe(true);
    expect(currencyMinorDigits()).toBe(0);
    expect(parseMajorUnits("12")).toBe(12);
  });

  test("a response without currency metadata clears stale currency write state", () => {
    setActiveCurrencyMetadata("JPY", 0);
    expect(applyHouseholdCurrencyMetadata({ users: [] })).toBe(false);
    expect(parseMajorUnits("12.00")).toBeNull();
  });
});

test("AI availability survives a re-render because it belongs to the observed users response", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const get = vi.spyOn(api, "get").mockResolvedValue({
    users: [{ id: "u1", name: "Alex", username: "alex" }], currencyCode: "INR", minorDigits: 2, timezone: "Asia/Kolkata", aiEnabled: true,
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const { result, rerender } = renderHook(() => useUsers(), { wrapper });
  await waitFor(() => expect(result.current.aiEnabled).toBe(true));
  expect(get).toHaveBeenCalledWith("/api/v1/users");
  expect(client.getQueryData(qk.users)).toMatchObject({ aiEnabled: true });
  client.removeQueries({ queryKey: ["users", "ai-enabled"] });
  rerender();
  expect(result.current.aiEnabled).toBe(true);
  expect(result.current.timezone).toBe("Asia/Kolkata");
  expect(result.current.data).toEqual([{ id: "u1", name: "Alex", username: "alex" }]);
  vi.restoreAllMocks();
});
