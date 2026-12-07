import type { ReactNode } from "react";

import { useDocumentTitle } from "./shell/documentTitle";

export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  useDocumentTitle(title);
  return (
    <header className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <h1 className="display-title text-[2rem] sm:text-[2.5rem]">{title}</h1>
      {actions ? <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
