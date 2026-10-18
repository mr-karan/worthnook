// Single-key shortcuts (N, /, ?, G chords) are a per-browser preference, so a
// person who types them by accident can turn them off. Ctrl/Cmd+K and the
// visible buttons stay on either way.
export const SINGLE_KEY_SHORTCUTS_STORAGE = "worthnook_single_key_shortcuts";

export function singleKeyShortcutsEnabled(): boolean {
  try {
    return window.localStorage.getItem(SINGLE_KEY_SHORTCUTS_STORAGE) !== "0";
  } catch {
    return true;
  }
}

export function setSingleKeyShortcutsEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(SINGLE_KEY_SHORTCUTS_STORAGE, enabled ? "1" : "0");
  } catch {
    // Preference is best-effort; the session still works without it.
  }
}
