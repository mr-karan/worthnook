import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";

// Base UI's Select opens on a real pointer or keyboard gesture and commits on pointer-up; these helpers drive it that way.

// A dialog's own initial focus can land after the gesture and swallow it, so retry until the list is open.
async function openSelect(trigger: HTMLElement): Promise<void> {
  await waitFor(async () => {
    if (trigger.getAttribute("aria-expanded") !== "true") {
      await act(async () => {
        trigger.focus();
        fireEvent.keyDown(trigger, { key: "ArrowDown" });
      });
    }
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  }, { timeout: 5000 });
}

async function chooseOption(name: string | RegExp): Promise<void> {
  const option = await screen.findByRole("option", { name });
  await act(async () => {
    fireEvent.pointerDown(option, { pointerType: "mouse", button: 0 });
    fireEvent.pointerUp(option, { pointerType: "mouse", button: 0 });
    fireEvent.click(option);
  });
}

export async function selectOption(trigger: HTMLElement, name: string | RegExp): Promise<void> {
  await openSelect(trigger);
  await chooseOption(name);
}
