import { useOutletContext } from "react-router";

/** Shell dialogs that a page may open. `AppShell` passes them through its Outlet. */
export interface ShellActions {
  openAddAccount: () => void;
  openLogExpense: () => void;
}

export function useShellActions(): ShellActions {
  return useOutletContext<ShellActions>();
}
