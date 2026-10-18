import { act, fireEvent, screen } from "@testing-library/react";

// Base UI's Select opens on a real pointer or keyboard gesture and commits on pointer-up; these helpers drive it that way.

async function openSelect(trigger: HTMLElement): Promise<void> {
  await act(async () => {
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
  });
}

async function chooseOption(name: string | RegExp): Promise<void> {
  const option = screen.getByRole("option", { name });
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
