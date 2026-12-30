/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { Navigate, Route, Routes } from "react-router";
import { afterEach, expect, test, vi } from "vitest";

import { useBootstrap } from "@/api/ledger";
import { SessionSync, useSession } from "@/hooks/useSession";
import { UNAUTHORIZED_EVENT } from "@/lib/api";
import { currencyMinorDigits } from "@/lib/money";
import { authStatus, bootstrap, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { LoginPage } from "./LoginPage";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test.each([true, false])("only a public demo skips credential entry (demo = %s)", async isDemo => {
  stubMatchMedia();
  const login = { username: "sample", password: "sample fixture" };
  const calls = mockServer({
    "GET /api/v1/auth/status": { ...authStatus, loggedIn: false, owner: undefined, demo: isDemo ? login : undefined },
    "POST /api/v1/auth/login": new Response(JSON.stringify({ error: "Unavailable" }), { status: 503 }),
  });
  renderPage("/login", <LoginPage />);
  const submit = await screen.findByRole("button", { name: isDemo ? "Open the demo" : "Log in" });
  if (isDemo) {
    expect(screen.queryByLabelText("Username")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();
  } else {
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: login.username } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: login.password } });
  }
  expect(calls.some(c => c.method === "POST")).toBe(false);
  fireEvent.click(submit);
  await screen.findByRole("alert");
  expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual([login]);
  expect(submit.hasAttribute("disabled")).toBe(false);
});

async function tryToLogIn(status: number, body: object | null) {
  stubMatchMedia();
  mockServer({
    "GET /api/v1/auth/status": { ...authStatus, loggedIn: false, owner: undefined },
    "POST /api/v1/auth/login": new Response(body && JSON.stringify(body), { status }),
  });
  renderPage("/login", <LoginPage />);
  fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "sam" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "sample fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  return { alert: (await screen.findByRole("alert")).textContent, password: screen.getByLabelText<HTMLInputElement>("Password") };
}

test.each([
  [403, { error: "Worthnook is set up for https://budget.example.com.", code: "cross_site_request" }, "Worthnook is set up for https://budget.example.com."],
  [429, { error: "Too many tries. Try again in 55 seconds.", code: "rate_limited" }, "Too many tries. Try again in 55 seconds."],
  [502, null, "Can’t reach Worthnook. Check your connection, then try again."],
])("a %s is not blamed on the password", async (status, body, said) => {
  const { alert, password } = await tryToLogIn(status, body);
  expect(alert).toBe(said);
  expect(password.getAttribute("aria-invalid")).toBeNull();
  expect(password.value).toBe("sample fixture");
});

test("a wrong password is marked on the password", async () => {
  const { alert, password } = await tryToLogIn(401, { error: "Wrong username or password.", code: "invalid_credentials" });
  expect(alert).toBe("Wrong username or password.");
  expect(password.getAttribute("aria-invalid")).toBe("true");
  expect(password.value).toBe("");
});

test("with the server down, the page does not ask anyone to log in", async () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": () => { throw new TypeError("network"); } });
  renderPage("/login", <LoginPage />);
  await screen.findByRole("heading", { name: "Can’t reach Worthnook" });
  expect(document.title).toMatch(/^Can’t reach Worthnook/);
  expect(screen.queryByText("Log in")).toBeNull();
});

function Bills() {
  const { session } = useSession();
  const ledger = useBootstrap();
  if (session.kind !== "signedIn") return session.kind === "signedOut" ? <Navigate to="/login" state={{ from: "/bills" }} /> : null;
  return <p>Bills of {ledger.data?.owner?.name ?? "nobody yet"}</p>;
}

test("signing in returns to the page you left, in the household's currency, with nothing kept from the last person", async () => {
  stubMatchMedia();
  let loggedIn = true;
  let reads = 0;
  mockServer({
    "GET /api/v1/auth/status": () => ({ ...authStatus, loggedIn, currencyCode: "JPY", minorDigits: 0 }),
    "GET /api/v1/bootstrap": () => ++reads === 1 ? bootstrap : new Promise(() => undefined),
    "POST /api/v1/auth/login": () => { loggedIn = true; return { user: authStatus.owner }; },
  });
  renderPage("*", <><SessionSync /><Routes>
    <Route path="/login" element={<LoginPage />} /><Route path="/bills" element={<Bills />} />
  </Routes></>, "/bills");
  await screen.findByText("Bills of Karan");
  loggedIn = false;
  window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "sam" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "sample fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  await screen.findByText("Bills of nobody yet");
  expect(currencyMinorDigits()).toBe(0);
});
