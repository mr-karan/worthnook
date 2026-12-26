/** @vitest-environment jsdom */
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { Input } from "./input";

afterEach(cleanup);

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
