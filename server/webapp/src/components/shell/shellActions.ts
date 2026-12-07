import { useOutletContext } from "react-router";

export interface ShellActions {
  openAddAccount: () => void;
  openLogExpense: () => void;
}

export function useShellActions(): ShellActions {
  return useOutletContext<ShellActions>();
}
