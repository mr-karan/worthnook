import { useState } from "react";
import { useNavigate } from "react-router";
import { Keyboard, Plus, Search } from "lucide-react";

import { ALL_NAV } from "./nav";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Kbd, KbdGroup } from "@/components/ui/kbd";

// Controlled by the shell so the top-bar search and ⌘K open the same dialog.
export function CommandPalette({
  open,
  onOpenChange,
  onLog,
  onShortcuts,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onLog: () => void;
  onShortcuts: () => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");

  function go(to: string) {
    onOpenChange(false);
    navigate(to);
  }

  function run(fn: () => void) {
    onOpenChange(false);
    fn();
  }

  const typed = query.trim();

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Search Worthnook"
      description="Search transactions or jump to a page."
    >
      <Command>
        <CommandInput
          placeholder="Search transactions or jump to a page"
          value={query}
          onValueChange={setQuery}
        />
        <CommandList>
          <CommandEmpty>Type to search or jump to a page.</CommandEmpty>
          {typed ? (
            <CommandGroup heading="Search">
              <CommandItem
                value={`Search transactions for ${typed}`}
                onSelect={() => go(`/transactions?q=${encodeURIComponent(typed)}`)}
              >
                <Search aria-hidden="true" />
                Search transactions for “{typed}”
              </CommandItem>
            </CommandGroup>
          ) : null}
          <CommandGroup heading="Actions">
            <CommandItem value="Log expense transaction" onSelect={() => run(onLog)}>
              <Plus aria-hidden="true" />
              Log expense
            </CommandItem>
            <CommandItem value="Keyboard shortcuts" onSelect={() => run(onShortcuts)}>
              <Keyboard aria-hidden="true" />
              Keyboard shortcuts
            </CommandItem>
          </CommandGroup>
          <CommandGroup heading="Go to">
            {ALL_NAV.map((item) => {
              const Icon = item.icon;
              return (
                <CommandItem key={item.to} value={item.label} keywords={item.keywords} onSelect={() => go(item.to)}>
                  <Icon aria-hidden="true" />
                  {item.label}
                </CommandItem>
              );
            })}
          </CommandGroup>
        </CommandList>
        <div
          className="flex items-center justify-end gap-4 border-t px-3 py-2 text-xs text-muted-foreground"
          aria-hidden="true"
        >
          <KbdGroup>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            move
          </KbdGroup>
          <KbdGroup>
            <Kbd>↵</Kbd>
            open
          </KbdGroup>
          <KbdGroup>
            <Kbd>esc</Kbd>
            close
          </KbdGroup>
        </div>
      </Command>
    </CommandDialog>
  );
}
