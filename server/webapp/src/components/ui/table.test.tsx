/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table";

afterEach(cleanup);

test("a table with no action buttons has a keyboard entry point for scrolling", () => {
  render(<Table aria-label="API keys">
    <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
    <TableBody><TableRow><TableCell>Phone</TableCell><TableCell>Revoked</TableCell></TableRow></TableBody>
  </Table>);
  const viewport = screen.getByRole("table", { name: "API keys" }).parentElement;
  if (!viewport) throw new Error("Missing table viewport");
  expect(viewport.tabIndex).toBe(0);
  viewport.focus();
  expect(document.activeElement).toBe(viewport);
});
