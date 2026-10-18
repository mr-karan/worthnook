import { Component, type ErrorInfo, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

type Props = { children: ReactNode };
export function ErrorFallback() {
  return (
    <main role="alert" className="flex min-h-svh items-center justify-center bg-background p-8 text-foreground">
      <section className="flex max-w-lg flex-col items-center gap-3 text-center">
        <h1 className="font-heading text-2xl font-semibold">Reload the page</h1>
        <p className="text-sm/relaxed text-muted-foreground">
          The page stopped working. Your data is safe.
        </p>
        <Button className="mt-2" onClick={() => window.location.reload()}>Reload</Button>
      </section>
    </main>
  );
}

type State = { failed: boolean };

export class AppErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Worthnook could not render", error, info);
  }

  render() {
    if (!this.state.failed) return this.props.children;

    return <ErrorFallback />;
  }
}
