import type { ReactNode } from "react";
import { useLocation } from "react-router";

import { useDocumentTitle } from "./shell/documentTitle";
import { hasWorkflowTabs, secondaryViewLabel, WorkflowNav, type Workflow } from "./WorkflowNav";

/** Every route uses the same title, tab and action slots, loading and error
 * states included; page content never determines header geometry. A workflow
 * with several views puts its tabs on the title row; one view shows no tabs. A
 * secondary view (Insights) leads the document title with its own name. */
export function PageHeader({ title, actions, workflow }: {
  title: string;
  actions?: ReactNode;
  workflow?: Workflow;
}) {
  const { pathname } = useLocation();
  const view = workflow ? secondaryViewLabel(workflow, pathname) : undefined;
  useDocumentTitle(...(view ? [view, title] : [title]));
  return (
    <header className="flex flex-wrap items-center gap-x-6 gap-y-2">
      <h1 className="font-heading text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
      {workflow && hasWorkflowTabs(workflow) ? (
        <div className="order-last w-full min-w-0 sm:order-none sm:w-auto">
          <WorkflowNav workflow={workflow} />
        </div>
      ) : null}
      {actions ? <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
