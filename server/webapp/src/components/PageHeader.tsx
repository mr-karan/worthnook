import type { ReactNode } from "react";

import { useDocumentTitle } from "./shell/documentTitle";

export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  useDocumentTitle(title);
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h1 className="display-title text-[clamp(1.75rem,3.5cqi,2.25rem)]">{title}</h1>
      {actions ? <div className="ms-auto flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
