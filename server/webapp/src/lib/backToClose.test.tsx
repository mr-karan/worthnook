/** @vitest-environment jsdom */
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createBrowserRouter, Link, Outlet, RouterProvider, useLocation, useNavigate } from "react-router";
import { afterEach, expect, test } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

afterEach(cleanup);

function Page() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [open, setOpen] = useState<"first" | "second" | null>(null);
  return <>
    <p data-testid="at">{pathname + search}</p>
    <Link to="/bills">Bills</Link>
    <button onClick={() => setOpen("first")}>Open</button>
    <Dialog open={open === "first"} onOpenChange={() => setOpen(null)}>
      <DialogContent>
        <DialogTitle>First</DialogTitle>
        <button onClick={() => setOpen("second")}>Next</button>
        <button onClick={() => { setOpen(null); navigate("/accounts"); }}>Follow</button>
        <button onClick={() => { setOpen(null); navigate("/bills?paid=1", { replace: true }); }}>Replace</button>
      </DialogContent>
    </Dialog>
    <Dialog open={open === "second"} onOpenChange={() => setOpen(null)}><DialogContent><DialogTitle>Second</DialogTitle></DialogContent></Dialog>
    <Outlet />
  </>;
}

const at = (path: string) => waitFor(() => {
  expect(screen.getByTestId("at").textContent).toBe(path);
  expect(location.pathname + location.search).toBe(path);
});
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const guarded = (yes: boolean) => waitFor(() => expect(Boolean((history.state as { dialog?: true } | null)?.dialog)).toBe(yes));
const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

test("Back closes only the dialog, and afterwards goes where it went before", async () => {
  render(<RouterProvider router={createBrowserRouter([{ path: "*", element: <Page /> }])} />);
  fireEvent.click(screen.getByRole("link", { name: "Bills" }));
  await at("/bills");

  await press("Open");
  await guarded(true);
  history.back();
  await closed();
  await at("/bills");

  // One dialog that opens another needs one Back, not two.
  await press("Open");
  await guarded(true);
  await press("Next");
  await screen.findByText("Second");
  history.back();
  await closed();
  await at("/bills");

  // A link followed from a dialog: Back returns to the page the dialog was on.
  await press("Open");
  await guarded(true);
  await press("Follow");
  await at("/accounts");
  history.back();
  await at("/bills");
  await guarded(false);
  history.forward();
  await at("/accounts");
  history.back();
  await at("/bills");

  // A page that rewrites its address as the dialog closes.
  await press("Open");
  await guarded(true);
  await press("Replace");
  await closed();
  await at("/bills?paid=1");
  await new Promise((done) => setTimeout(done, 50));
  history.back();
  await at("/");
});
