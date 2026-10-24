import { useStanding } from "@/api/standing";
import { cn } from "@/lib/utils";

/** The server's count of bank messages waiting for a person, beside Activity in the nav; nothing at zero. */
export function WaitingMessagesBadge({ className }: { className?: string }) {
  const count = useStanding().data?.actions.bankMessages.count ?? 0;
  if (count === 0) return null;
  const label = count === 1 ? "1 bank message to add" : `${count} bank messages to add`;
  return (
    <span
      className={cn(
        "inline-flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[0.6875rem] font-semibold leading-4 text-destructive-foreground tabular-nums",
        className,
      )}
      aria-label={label}
      title={label}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
