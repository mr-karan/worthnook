import { ChevronsUpDown, LogOut, Settings } from "lucide-react";
import { useNavigate } from "react-router";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { useSession } from "@/hooks/useSession";

export function AccountMenu({ onNavigate }: { onNavigate?: () => void }) {
  const { session, logOut } = useSession();
  const navigate = useNavigate();
  if (session.kind !== "signedIn") return null;
  const { user } = session;
  const mark = user.name.slice(0, 1);

  const logOutNow = () => {
    logOut().catch((error: unknown) => {
      toast.add({ title: error instanceof Error ? error.message : "Could not log out. Try again.", type: "error" });
    });
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" className="w-full justify-start gap-2" />}
      >
        <Avatar size="sm" aria-hidden="true">
          <AvatarFallback>{mark}</AvatarFallback>
        </Avatar>
        <span className="truncate"><span className="sr-only">Logged in as </span>{user.name}<span className="sr-only">. Open account menu</span></span>
        <ChevronsUpDown data-icon="inline-end" className="ml-auto text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-48">
        <DropdownMenuGroup>
          <DropdownMenuItem
            onClick={() => {
              onNavigate?.();
              navigate("/settings");
            }}
          >
            <Settings aria-hidden="true" />
            Settings
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={logOutNow}>
            <LogOut aria-hidden="true" />
            Log out
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
