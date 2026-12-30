import { useNavigate } from "react-router";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSession } from "@/hooks/useSession";

/** Asked when the last login is too long ago for `action`. Without a password, logging in again is the only proof. */
export function ConfirmIdentity({ action, hasPassword, busy, run, onConfirm, onCancel, returnTo }: {
  action: string; hasPassword: boolean; busy: boolean; run: (action: () => Promise<unknown>) => Promise<void>;
  onConfirm: (password: string) => void; onCancel: () => void; returnTo: string;
}) {
  const { logOut } = useSession();
  const navigate = useNavigate();
  return <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
    event.preventDefault();
    onConfirm(String(new FormData(event.currentTarget).get("password")));
  }}>
    <p className="w-full">Confirm your identity to continue.</p>
    {hasPassword ? <>
      <Input type="password" required name="password" autoComplete="current-password" placeholder="Current password" aria-label="Confirm current password" />
      <Button type="submit" disabled={busy}>{action}</Button>
    </> : <Button type="button" disabled={busy} onClick={() => void run(async () => {
      await logOut();
      navigate("/login", { state: { from: returnTo } });
    })}>Log in again</Button>}
    <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
  </form>;
}
