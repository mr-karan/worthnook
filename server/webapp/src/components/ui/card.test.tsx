/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { Panel } from "@/components/Panel";
import { CardTitle } from "./card";

afterEach(cleanup);

test("a titled panel forms a section heading under the page title", () => {
  render(<><h1>Settings</h1><Panel title="API keys"><h3>Personal key</h3></Panel></>);
  expect(screen.getAllByRole("heading").map((heading) => heading.tagName)).toEqual(["H1", "H2", "H3"]);
  expect(screen.getByRole("heading", { level: 2, name: "API keys" }).getAttribute("data-slot")).toBe("card-title");
});

test("a card title supports the heading level selected by its caller", () => {
  render(<CardTitle render={<h1 />} id="title">Log in</CardTitle>);
  expect(screen.getByRole("heading", { level: 1, name: "Log in" }).id).toBe("title");
});
