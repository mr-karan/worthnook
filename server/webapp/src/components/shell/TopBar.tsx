import { Plus, Search, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";

export function TopBar({
  onOpenPalette,
  onOpenQuickAdd,
  assistantOpen,
  onToggleAssistant,
}: {
  onOpenPalette: () => void;
  onOpenQuickAdd: () => void;
  assistantOpen: boolean;
  onToggleAssistant: () => void;
}) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b px-4 sm:px-8">
      <Button
        variant="secondary"
        className="h-9 max-w-80 flex-1 justify-start gap-2 font-normal text-muted-foreground"
        onClick={onOpenPalette}
        aria-label="Search Worthnook or jump to a page"
      >
        <Search data-icon="inline-start" />
        <span className="truncate">Search Worthnook</span>
        <Kbd className="ml-auto">⌘K</Kbd>
      </Button>

      <div className="ml-auto flex items-center gap-2">
        <Button variant="outline" onClick={onToggleAssistant} aria-pressed={assistantOpen} aria-label="Assistant" title="Assistant (⌘J)">
          <Sparkles data-icon="inline-start" />
          <span className="max-lg:sr-only">Assistant</span>
        </Button>
        {/* Labelled so it reads as "log an expense"; the label collapses to the icon
            below ~13", so the name is stated too and matches the visible text. */}
        <Button onClick={onOpenQuickAdd} aria-label="Log expense">
          <Plus data-icon="inline-start" />
          <span className="max-lg:sr-only">Log expense</span>
        </Button>
      </div>
    </header>
  );
}
