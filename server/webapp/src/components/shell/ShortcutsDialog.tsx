import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Kbd } from "@/components/ui/kbd";
import { Switch } from "@/components/ui/switch";

/** The keyboard map, shown by ? or from the palette. Keep in sync with the handler in AppShell. */
const SINGLE_KEY_GROUPS: Array<{ title: string; rows: Array<[string[], string]> }> = [
  {
    title: "Anywhere",
    rows: [
      [["N"], "Log expense"],
      [["/"], "Open command palette"],
      [["?"], "Show shortcuts"],
    ],
  },
  {
    title: "Go to: G, then",
    rows: [
      [["G", "O"], "Overview"],
      [["G", "A"], "Activity"],
      [["G", "P"], "Plan"],
    ],
  },
];

export function ShortcutsDialog({ open, onOpenChange, singleKeys, onSingleKeysChange }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  singleKeys: boolean;
  onSingleKeysChange: (enabled: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
        </DialogHeader>
        <div className="flex items-center gap-3">
          <Kbd>⌘</Kbd>
          <Kbd>K</Kbd>
          <span className="text-sm text-muted-foreground">Open command palette. Always on.</span>
        </div>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="single-key-shortcuts">Single-key shortcuts</FieldLabel>
            <FieldDescription>Off keeps ⌘K and the buttons.</FieldDescription>
          </FieldContent>
          <Switch id="single-key-shortcuts" checked={singleKeys} onCheckedChange={onSingleKeysChange} />
        </Field>
        <div className="grid gap-6 sm:grid-cols-2" aria-disabled={!singleKeys || undefined}>
          {SINGLE_KEY_GROUPS.map((group) => (
            <section key={group.title} className="flex flex-col gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">{group.title}</h3>
              <dl className="flex flex-col gap-1.5">
                {group.rows.map(([keys, label]) => (
                  <div key={label + keys.join("")} className="flex items-center gap-3">
                    <dt className="flex shrink-0 items-center gap-1">
                      {keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </dt>
                    <dd className="text-sm text-muted-foreground">{label}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
