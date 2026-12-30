import { useAiEnabled } from "@/hooks/useSession";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Kbd } from "@/components/ui/kbd";
import { Switch } from "@/components/ui/switch";

const SINGLE_KEY_GROUPS: Array<{ title: string; rows: Array<[string[], string]> }> = [
  {
    title: "Anywhere",
    rows: [
      [["N"], "Log expense"],
      [["?"], "Show shortcuts"],
    ],
  },
  {
    title: "Go to: G, then",
    rows: [
      [["G", "O"], "Overview"],
      [["G", "P"], "Plan"],
      [["G", "A"], "Activity"],
      [["G", "B"], "Bills"],
      [["G", "G"], "Goals"],
      [["G", "R"], "Reports"],
      [["G", "H"], "History"],
    ],
  },
];

export function ShortcutsDialog({ open, onOpenChange, singleKeys, onSingleKeysChange }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  singleKeys: boolean;
  onSingleKeysChange: (enabled: boolean) => void;
}) {
  const aiEnabled = useAiEnabled();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
        </DialogHeader>
        {aiEnabled && <div className="flex items-center gap-3">
          <Kbd>⌘ / Ctrl</Kbd>
          <Kbd>J</Kbd>
          <span className="text-sm text-muted-foreground">Toggle Assistant</span>
        </div>}
        <div className="flex items-center gap-3">
          <Kbd>F6</Kbd>
          <span className="text-sm text-muted-foreground">Go to the latest message, then Tab to its Undo button</span>
        </div>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="single-key-shortcuts">Single-key shortcuts</FieldLabel>
            <FieldDescription>Use these keys outside text fields.</FieldDescription>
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
