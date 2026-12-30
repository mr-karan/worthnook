/** @vitest-environment jsdom */
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { Input } from "./input";

afterEach(async () => {
  cleanup();
  // The history entry goes a moment after the dialog.
  await waitFor(() => expect(history.state?.dialog).toBeUndefined());
});

function Editor() {
  const [open, setOpen] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>Add bill</button>
    {open && <Dialog open onOpenChange={setOpen}>
      <DialogContent>
        <DialogTitle>Bill</DialogTitle>
        <Input aria-label="Name" autoFocus />
      </DialogContent>
    </Dialog>}
  </>;
}

test("Escape returns focus to the opener after a field takes focus on mount", async () => {
  render(<Editor />);
  const opener = screen.getByRole("button", { name: "Add bill" });
  opener.focus();
  fireEvent.click(opener);
  const field = await screen.findByRole("textbox", { name: "Name" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  fireEvent.keyDown(field, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
const gone = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

async function open(typed?: string) {
  fireEvent.click(screen.getByRole("button", { name: "Add bill" }));
  const field = await screen.findByRole("textbox", { name: "Name" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  await waitFor(() => expect(history.state).toMatchObject({ dialog: true }));
  if (typed !== undefined) {
    fireEvent.keyDown(field, { key: typed });
    fireEvent.change(field, { target: { value: typed } });
  }
  return field as HTMLInputElement;
}

test.each([["Escape", escape], ["Back", () => history.back()]])("%s closes an untouched form, and asks before it drops what was typed", async (_, leave) => {
  render(<Editor />);
  await open();
  leave();
  await gone();
  await waitFor(() => expect(history.state).not.toMatchObject({ dialog: true }));

  // Typed and removed again leaves nothing to lose.
  await open("R");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "" } });
  leave();
  await gone();

  const field = await open("Rent");
  leave();
  await screen.findByText("Discard what you typed?");
  // Enter straight after Escape keeps the draft.
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Keep editing"));
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(screen.queryByText("Discard what you typed?")).toBeNull());
  expect(field.value).toBe("Rent");
  await waitFor(() => expect(history.state).toMatchObject({ dialog: true }));
  leave();
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
  await gone();
});

test("Close drops what was typed without a question", async () => {
  render(<Editor />);
  await open("Rent");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await gone();
  expect(screen.queryByText("Discard what you typed?")).toBeNull();
});
