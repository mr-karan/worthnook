import { type ComponentType, createElement, lazy, useState } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { accountsQuery } from "@/api/accounts";
import { authStatusQuery } from "@/api/auth";
import { budgetPlanQuery } from "@/api/budget";
import { bootstrapQuery } from "@/api/ledger";
import { overviewQuery } from "@/api/overview";
import { payeesQuery } from "@/api/payees";
import { reportQuery } from "@/api/reports";
import { savedReportQuery, savedReportsQuery } from "@/api/savedReports";
import { accountActivityQuery, transactionPagesQuery } from "@/api/transactions";
import { isMonthKey, shiftMonth } from "@/lib/dates";
import type { Bootstrap } from "@/lib/types";

// Reads only what is missing or out of date after a write, and keeps it for an hour without a page showing it.
const KEEP = { staleTime: Infinity, gcTime: 60 * 60_000 };

type Reads = (client: QueryClient, params: URLSearchParams, launch?: Bootstrap) => Promise<unknown>[];

function page<K extends string>(code: () => Promise<Record<K, ComponentType>>, name: K, reads: Reads = () => [], beside: Reads = () => []) {
  let ready: ComponentType | undefined;
  const load = () => code().then((module): { default: ComponentType } => ({ default: ready = module[name] }));
  const Lazy = lazy(load);
  // lazy() suspends even when the code is here, and React then holds the page back for 300 ms.
  const Page = () => createElement(useState(() => ready ?? Lazy)[0]);
  return { Page, load, reads, beside };
}

/** The plan of the month on screen, moved by each delta. The bootstrap already carries its own month. */
function plans(client: QueryClient, params: URLSearchParams, launch: Bootstrap | undefined, deltas: number[]) {
  if (!launch) return [];
  const month = params.get("month");
  return deltas.map((delta) => shiftMonth(isMonthKey(month) ? month : launch.month, delta))
    .filter((key) => key !== launch.month).map((key) => client.query({ ...budgetPlanQuery(key), ...KEEP }));
}

export const AppShell = page(() => import("@/components/shell/AppShell"), "AppShell");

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
    (client, params, launch) => plans(client, params, launch, [0]), (client, params, launch) => plans(client, params, launch, [-1, 1])),
  "/transactions": page(() => import("./TransactionsPage"), "TransactionsPage", (client, params, launch) => [
    client.query({ ...accountsQuery, ...KEEP }),
    client.query({ ...payeesQuery(), ...KEEP }),
    ...(params.size || !launch ? [] : [client.infiniteQuery({ ...transactionPagesQuery(launch.period, ""), ...KEEP })]),
  ]),
  "/bills": page(() => import("./BillsPage"), "BillsPage", (client) => [client.query({ ...reportQuery("recurring"), ...KEEP })]),
  "/accounts": page(() => import("./AccountsPage"), "AccountsPage", (client, _params, launch) => [
    client.query({ ...accountsQuery, ...KEEP }),
    ...(launch ? [client.query({ ...accountActivityQuery({ startDate: launch.period.startDate, endDate: launch.today }), ...KEEP })] : []),
  ]),
  "/goals": page(() => import("./GoalsPage"), "GoalsPage", (client) => [client.query({ ...reportQuery("goals"), ...KEEP })]),
  "/reports": page(() => import("./ReportsPage"), "ReportsPage", (client, params) => {
    const month = params.get("month"), id = params.get("id");
    if (params.get("view") === "saved") return [id ? client.query({ ...savedReportQuery(id), ...KEEP }) : client.query({ ...savedReportsQuery, ...KEEP })];
    return [client.query({ ...reportQuery("review", isMonthKey(month) ? { month } : {}), ...KEEP })];
  }),
  "/history": page(() => import("./HistoryPage"), "HistoryPage", (client) => [client.query({ ...accountsQuery, ...KEEP })]),
  "/settings": page(() => import("./SettingsPage"), "SettingsPage"),
  "/import": page(() => import("./import/ImportPage"), "ImportPage", (client) => [
    client.query({ ...accountsQuery, ...KEEP }),
  ]),
};

type Address = { pathname: string; search: string };

function pageAt(pathname: string) {
  const path = pathname.replace(/^\/app(?=\/)/, "");
  return path in PAGES ? PAGES[path as keyof typeof PAGES] : undefined;
}

/** Asks for the sign-in status, the first page's figures and its code at once, and resolves when the code is here. The server refuses a signed-out visitor's reads. */
export async function start(client: QueryClient, { pathname, search }: Address) {
  client.query(authStatusQuery).catch(() => undefined);
  const page = pageAt(pathname === "/app/" ? "/overview" : pathname);
  if (!page) return;
  void Promise.allSettled([client.query({ ...bootstrapQuery, ...KEEP }), ...page.reads(client, new URLSearchParams(search))]);
  await Promise.allSettled([AppShell.load(), page.load()]);
}

/** Loads what a click on a link to this address will show. */
export async function warm(client: QueryClient, address: Address, what: "reads" | "beside" = "reads") {
  const page = pageAt(address.pathname);
  const launch = client.getQueryData(bootstrapQuery.queryKey);
  if (!launch || !page) return;
  await Promise.allSettled([
    ...page[what](client, new URLSearchParams(address.search), launch),
    // Only from the service worker's copy: a code request that fails reloads the app.
    ...(navigator.serviceWorker?.controller ? [page.load()] : []),
  ]);
}
