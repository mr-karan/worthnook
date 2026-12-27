/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { stubMatchMedia } from "@/test/harness";
import { keepInstallOffer, useInstall } from "./install";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Offer() {
  const offer = useInstall();
  return offer?.kind === "prompt" ? <button onClick={offer.install}>Install</button> : <p>{offer?.kind ?? "nothing"}</p>;
}

test("installing is offered while the browser allows it, and an iPhone gets the steps", async () => {
  stubMatchMedia();
  keepInstallOffer();
  render(<Offer />);
  screen.getByText("nothing");
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt: vi.fn(async () => undefined) });
  act(() => { window.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
  await act(async () => { screen.getByText("Install").click(); });
  expect(event.prompt).toHaveBeenCalledTimes(1);
  screen.getByText("nothing");
  cleanup();

  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 });
  render(<Offer />);
  screen.getByText("steps");
  cleanup();
  stubMatchMedia(query => query.includes("standalone"));
  render(<Offer />);
  screen.getByText("nothing");
});
