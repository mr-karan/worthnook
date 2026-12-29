export function SkipLink() {
  return (
    <a
      href="#main-content"
      className="focus-ring sr-only rounded-2xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:top-3 focus:start-3 focus:z-overlay"
    >
      Skip to content
    </a>
  );
}
