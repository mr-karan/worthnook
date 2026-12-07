import { Plus, Sparkles } from "lucide-react";
import { useLocation } from "react-router";

import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { PRIMARY_NAV, SETTINGS_NAV } from "./nav";

export function TopBar({
  onOpenQuickAdd,
  assistantOpen,
  onToggleAssistant,
}: {
  onOpenQuickAdd: () => void;
  assistantOpen: boolean;
  onToggleAssistant: () => void;
}) {
  const { pathname } = useLocation();
  const section = [...PRIMARY_NAV, SETTINGS_NAV].find((item) => item.to === pathname)?.label;
  return (
    <header className="flex h-16 shrink-0 items-center gap-3 px-4 sm:px-10">
      <p className="eyebrow truncate" aria-hidden="true">{section}</p>
      <div className="ml-auto flex items-center gap-2">
        <Button variant="outline" onClick={onToggleAssistant} aria-pressed={assistantOpen} aria-label="Assistant" aria-keyshortcuts="Meta+J" title="Assistant (⌘J)">
          <Sparkles data-icon="inline-start" />
          <span className="max-lg:sr-only">Assistant</span>
          <Kbd className="max-lg:hidden" aria-hidden="true">⌘J</Kbd>
        </Button>
        <Button onClick={onOpenQuickAdd} aria-label="Log expense">
          <Plus data-icon="inline-start" />
          <span className="max-lg:sr-only">Log expense</span>
        </Button>
      </div>
    </header>
  );
}
