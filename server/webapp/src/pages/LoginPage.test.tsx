/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { authStatus, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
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
