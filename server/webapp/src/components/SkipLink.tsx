/** Keyboard users jump past the chrome to the page. Visible only on focus. */
export function SkipLink() {
  return (
    <a
      href="#main-content"
      className="focus-ring sr-only rounded-2xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50"
    >
      Skip to content
    </a>
  );
}
