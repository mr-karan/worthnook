/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { WaitingMessagesBadge } from "./WaitingMessagesBadge";

const standing = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/api/standing", () => ({
  useStanding: () => ({ data: { actions: { bankMessages: { count: standing.count } } } }),
}));
afterEach(cleanup);

test("shows the server's waiting count and nothing at zero", () => {
  standing.count = 0;
  const { container, rerender } = render(<WaitingMessagesBadge />);
  expect(container.textContent).toBe("");
  standing.count = 2;
  rerender(<WaitingMessagesBadge />);
  expect(screen.getByLabelText("2 bank messages to add").textContent).toBe("2");
  standing.count = 140;
  rerender(<WaitingMessagesBadge />);
  expect(screen.getByLabelText("140 bank messages to add").textContent).toBe("99+");
});
