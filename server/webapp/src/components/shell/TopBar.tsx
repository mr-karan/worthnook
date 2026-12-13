import { Plus, Sparkles } from "lucide-react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";

export function Brand() {
  return (
    <Link to="/overview" className="focus-ring flex w-fit items-center gap-2 rounded-lg font-heading text-lg font-bold tracking-tight active:opacity-80 lg:text-[1.375rem]">
      <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width={32} height={32} className="shrink-0 rounded-lg" />
      Worthnook
    </Link>
  );
}

export function TopBar({ onOpenQuickAdd, assistantOpen, onToggleAssistant }: {
  onOpenQuickAdd: () => void;
  assistantOpen: boolean;
  onToggleAssistant?: () => void;
}) {
  return (
    <div className="ms-auto flex items-center gap-1 lg:ms-0 lg:gap-2">
      <Button onClick={onOpenQuickAdd} className="max-lg:size-10 max-lg:px-0 lg:h-10 lg:flex-1 lg:rounded-lg" aria-label="Log expense">
        <Plus aria-hidden="true" />
        <span className="max-lg:sr-only">Log expense</span>
      </Button>
      {onToggleAssistant && <Button variant="outline" size="icon" onClick={onToggleAssistant} className="rounded-xl"
        aria-pressed={assistantOpen} aria-label="Assistant" aria-keyshortcuts="Meta+J Control+J" title="Assistant (⌘J or Ctrl+J)">
        <Sparkles />
      </Button>}
    </div>
  );
}
