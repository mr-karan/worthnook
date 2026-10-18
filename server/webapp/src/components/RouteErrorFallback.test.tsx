/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, test } from "vitest";

import { appRoutes } from "@/router";

afterEach(cleanup);

test("a route render failure shows the app recovery action instead of developer diagnostics", async () => {
  const router = createMemoryRouter([{
    ...appRoutes[0]!,
    element: <BrokenPage />,
  }], { initialEntries: ["/broken"] });
  render(<RouterProvider router={router} />);
  expect((await screen.findByRole("alert")).textContent).toContain("Reload the page");
  expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  expect(screen.queryByText("Unexpected Application Error!")).toBeNull();
});

function BrokenPage(): never {
  throw new Error("render failed");
}
