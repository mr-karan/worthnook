/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useBootstrap, useHouseholdMonth } from "@/api/ledger";
import { useUpdateTransaction } from "@/api/transactions";
import { authStatus, bootstrap, deferred, mockServer, renderPage } from "@/test/harness";
import { SessionSync, useSession } from "./useSession";

let stream: EventTarget;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", class extends EventTarget { static CLOSED = 2; constructor() { super(); stream = this; } close() {} });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** The server's event for a commit, from this tab or another device. */
const committed = () => { stream.dispatchEvent(new Event("ledger")); };

async function open(month?: () => unknown) {
  let save = () => {};
  function Page() {
    const update = useUpdateTransaction();
    save = () => update.mutate({ id: "t-1", patch: { notes: "Lunch" } });
    useBootstrap();
    return null;
  }
  function Month() { useHouseholdMonth("2026-11"); return null; }
  const calls = mockServer({
    "GET /api/v1/auth/status": authStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/month": () => month?.(),
    "PATCH /api/v1/transactions/t-1": () => { committed(); return { transaction: { id: "t-1" } }; },
  });
  renderPage("/", <><SessionSync /><Page />{month && <Month />}</>);
  await wait(20);
  return { save: () => act(async () => save()), reads: () => calls.filter((call) => call.path === "/api/v1/bootstrap").length - 1 };
}

test("this tab's own write reads the ledger again once", async () => {
  const { save, reads } = await open();
  await save();
  await wait(1_000);
  expect(reads()).toBe(1);
});

test("a write on another device refreshes", async () => {
  const { reads } = await open();
  committed();
  await wait(1_000);
  expect(reads()).toBe(1);
});

test("an event that arrives after the write's own refresh began refreshes again", async () => {
  const { save, reads } = await open();
  await save();
  await wait(50);
  expect(reads()).toBe(1);
  committed();
  await wait(1_000);
  expect(reads()).toBe(2);
});

test("a refused stream checks the session, and a person removed elsewhere loses the figures on screen", async () => {
  let removed = false;
  mockServer({
    "GET /api/v1/auth/status": () => ({ ...authStatus, loggedIn: !removed }),
    "GET /api/v1/auth/me": () => Response.json({ error: "Log in to continue.", code: "unauthorized" }, { status: 401 }),
    "GET /api/v1/bootstrap": bootstrap,
  });
  const Page = () => <p>{useSession().session.kind === "signedIn" ? <Figures /> : "Logged out"}</p>;
  const Figures = () => <>{useBootstrap().data?.accounts[0]?.name}</>;
  renderPage("/", <><SessionSync /><Page /></>);
  await wait(20);
  screen.getByText("HDFC Savings");
  removed = true;
  Object.assign(stream, { readyState: 2 });
  stream.dispatchEvent(new Event("error"));
  await wait(20);
  screen.getByText("Logged out");
});

test("a first load that was already running during the write starts again", async () => {
  const answers = [deferred<unknown>(), deferred<unknown>()];
  let asked = 0;
  const { save, reads } = await open(() => answers[asked++].promise);
  await save();
  await wait(1_000);
  expect(asked).toBe(2);
  expect(reads()).toBe(1);
  answers.forEach((answer) => answer.resolve({}));
});
