import type { ReactNode } from "react";

import { cn } from "cn";

import { useDocumentTitle } from "./shell/documentTitle";

export function PageHeader({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  useDocumentTitle(title);
  return (
    <header className="flex flex-wrap items-center gap-x-5 gap-y-2">
      <h1 className="display-title min-w-0 wrap-anywhere text-(length:--title-size)">{title}</h1>
      {children}
      {actions ? <div className={cn("ms-auto flex flex-wrap items-center gap-2", children && "@max-md/page:w-full @max-md/page:*:flex-auto")}>{actions}</div> : null}
    </header>
  );
}
