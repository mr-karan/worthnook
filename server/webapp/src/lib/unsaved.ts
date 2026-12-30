const FIELDS = `:is(input, textarea, select):not([aria-hidden="true"]), [aria-pressed], [role="combobox"], [aria-haspopup="dialog"], form [aria-checked]`;

const values = (popup: Element) => [...popup.querySelectorAll(FIELDS)].map((field) =>
  field instanceof HTMLInputElement && (field.type === "checkbox" || field.type === "radio") ? String(field.checked)
    : field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement ? field.value
      : field.getAttribute("aria-pressed") ?? field.getAttribute("aria-checked") ?? field.textContent);

/** Compares a dialog's fields with what they held when somebody first touched it, so values that load late do not count as typed. */
export function watchFields() {
  let popup: Element | null = null;
  let before: (string | null)[] | null = null;
  const touch = (event: { currentTarget: Element }) => {
    popup = event.currentTarget;
    before ??= values(popup);
  };
  return {
    handlers: { onPointerDownCapture: touch, onKeyDownCapture: touch, onBeforeInputCapture: touch },
    changed() {
      if (!popup?.isConnected || !before) return false;
      const now = values(popup);
      return now.length !== before.length || now.some((value, index) => value !== before![index]);
    },
  };
}
