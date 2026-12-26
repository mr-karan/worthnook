import { type ComponentType, lazy } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { accountsQuery } from "@/api/accounts";
import { budgetPlanQuery } from "@/api/budget";
import { bootstrapKey } from "@/api/ledger";
import { overviewQuery } from "@/api/overview";
import { payeesQuery } from "@/api/payees";
import { reportQuery } from "@/api/reports";
import { accountActivityQuery, transactionPagesQuery } from "@/api/transactions";
import { isMonthKey, shiftMonth } from "@/lib/dates";
import type { Bootstrap } from "@/lib/types";

// Reads only what is missing or out of date after a write, and keeps it for an hour without a page showing it.
const KEEP = { staleTime: Infinity, gcTime: 60 * 60_000 };

type Reads = (client: QueryClient, params: URLSearchParams, launch: Bootstrap) => Promise<unknown>[];

function page<K extends string>(code: () => Promise<Record<K, ComponentType>>, name: K, reads: Reads = () => [], beside: Reads = () => []) {
  const load = () => code().then((module) => ({ default: module[name] }));
  return { Page: lazy(load), load, reads, beside };
}

const plan = (client: QueryClient, month: string, launch: Bootstrap) =>
  month === launch.month ? Promise.resolve() : client.query({ ...budgetPlanQuery(month), ...KEEP });
const planMonth = (params: URLSearchParams, launch: Bootstrap) => {
  const month = params.get("month");
  return isMonthKey(month) ? month : launch.month;
};

/** Each page's code, the reads its first paint needs beyond the bootstrap, and the reads its month arrows need. */
export const PAGES = {
  "/overview": page(() => import("./OverviewPage"), "OverviewPage", (client, params) => [
    client.query({ ...overviewQuery(params.get("asOf") ?? undefined), ...KEEP }),
    client.query({ ...reportQuery("spending-room"), ...KEEP }),
  ], (client, params) => {
    const period = client.getQueryData(overviewQuery(params.get("asOf") ?? undefined).queryKey)?.period;
    return [period?.previousAsOf, period?.nextAsOf].flatMap((asOf) => asOf ? [client.query({ ...overviewQuery(asOf), ...KEEP })] : []);
  }),
  "/budget": page(() => import("./BudgetPage"), "BudgetPage",
    (client, params, launch) => [plan(client, planMonth(params, launch), launch)],
    (client, params, launch) => [-1, 1].map((delta) => plan(client, shiftMonth(planMonth(params, launch), delta), launch))),
  "/transactions": page(() => import("./TransactionsPage"), "TransactionsPage", (client, params, launch) => [
    client.query({ ...accountsQuery, ...KEEP }),
    client.query({ ...payeesQuery(), ...KEEP }),
    ...(params.size ? [] : [client.infiniteQuery({ ...transactionPagesQuery(launch.period, ""), ...KEEP })]),
  ]),
  "/bills": page(() => import("./BillsPage"), "BillsPage", (client) => [client.query({ ...reportQuery("recurring"), ...KEEP })]),
  "/accounts": page(() => import("./AccountsPage"), "AccountsPage", (client, _params, launch) => [
    client.query({ ...accountsQuery, ...KEEP }),
    client.query({ ...accountActivityQuery({ startDate: launch.period.startDate, endDate: launch.today }), ...KEEP }),
  ]),
  "/goals": page(() => import("./GoalsPage"), "GoalsPage", (client) => [client.query({ ...reportQuery("goals"), ...KEEP })]),
  "/reports": page(() => import("./ReportsPage"), "ReportsPage", (client, params) => {
    const month = params.get("month");
    return [client.query({ ...reportQuery("review", isMonthKey(month) ? { month } : {}), ...KEEP })];
  }),
  "/settings": page(() => import("./SettingsPage"), "SettingsPage"),
};

const isPage = (path: string): path is keyof typeof PAGES => path in PAGES;

/** Loads what a click on a link to this address will show. */
export async function warm(client: QueryClient, address: { pathname: string; search: string }, what: "reads" | "beside" = "reads") {
  const path = address.pathname.replace(/^\/app(?=\/)/, "");
  const launch = client.getQueryData<Bootstrap>(bootstrapKey);
  if (!launch || !isPage(path)) return;
  await Promise.allSettled([
    ...PAGES[path][what](client, new URLSearchParams(address.search), launch),
    // Only from the service worker's copy: a code request that fails reloads the app.
    ...(navigator.serviceWorker?.controller ? [PAGES[path].load()] : []),
  ]);
}
