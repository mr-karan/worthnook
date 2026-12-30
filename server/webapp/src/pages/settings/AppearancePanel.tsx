import { useEffect, useState } from "react";
import { Check } from "lucide-react";

import { useTheme } from "@/components/shell/ThemeProvider";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import { loadLook, LOOKS, type Look, type Shade } from "@/lib/look";
import { moneyColumn } from "@/lib/money";
import { cn } from "cn";

const ABOUT: Record<Look, { name: string; about: string }> = {
  original: { name: "Original", about: "White cards, a dark sidebar and rounded corners." },
  ledger: { name: "Notebook", about: "Ruled lines, small rows and typewriter amounts." },
  soft: { name: "Soft", about: "Large round type and shapes, with no lines." },
  plain: { name: "Plain", about: "Black, white and yellow with thick frames. The easiest to read." },
};

const SHADES: { id: Shade; label: string }[] = [
  { id: "system", label: "Same as device" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

export function AppearancePanel() {
  const { look, shade, theme, setLook, setShade } = useTheme();
  const choose = (next: Look) => {
    setLook(next).catch((error: Error) => toast.add({ title: error.message, type: "error" }));
  };
  return (
    <Card aria-labelledby="appearance-heading">
      <CardHeader>
        <CardTitle><h2 id="appearance-heading">Appearance</h2></CardTitle>
        <CardDescription>Saved in this browser only.</CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col items-start gap-5">
        <div role="group" aria-label="Light or dark" className="view-strip flex flex-wrap">
          {SHADES.map(({ id, label }) => <button key={id} type="button" aria-pressed={shade === id} onClick={() => setShade(id)}
            className="focus-ring min-h-9 rounded-lg px-3 text-sm font-semibold text-muted-foreground hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs dark:aria-pressed:bg-accent pointer-coarse:min-h-touch">
            {label}
          </button>)}
        </div>
        <div role="group" aria-label="Theme" className="grid w-full gap-4 sm:grid-cols-2">
          {LOOKS.map((id) => <button key={id} type="button" aria-pressed={look === id} aria-label={ABOUT[id].name} aria-describedby={`look-${id}`} onClick={() => choose(id)}
            className={cn("focus-ring grid min-w-0 content-start gap-3 rounded-2xl border-2 p-2 text-start", look === id ? "border-primary ring-2 ring-primary" : "border-border hover:border-control-border")}>
            <Preview look={id} theme={theme} chosen={look === id} />
            <span className="grid gap-1 px-1 pb-1">
              <span className="flex items-center justify-between gap-2 font-semibold">
                {ABOUT[id].name}{look === id && <Check className="size-4 text-primary" aria-hidden="true" />}
              </span>
              <span id={`look-${id}`} className="text-sm text-muted-foreground">{ABOUT[id].about}</span>
            </span>
          </button>)}
        </div>
      </CardContent>
    </Card>
  );
}

const ROWS = [
  { name: "Groceries", cents: 358100, share: 60 },
  { name: "Rent", cents: 0, share: 100 },
  { name: "Transport", cents: 168800, share: 35 },
];

/** A small Plan, drawn with the look's own tokens. It stays plain until they are here. */
function Preview({ look, theme, chosen }: { look: Look; theme: "dark" | "light"; chosen: boolean }) {
  const money = moneyColumn(ROWS.map((row) => row.cents));
  const [ready, setReady] = useState(look === "original");
  useEffect(() => {
    let shown = true;
    loadLook(look).then(() => { if (shown) setReady(true); }, () => {});
    return () => { shown = false; };
  }, [look, chosen]);
  if (!ready) return <span className="min-h-[13rem] rounded-md bg-muted" />;
  return (
    <span data-look={look} data-theme={theme} aria-hidden="true"
      className="flex min-h-[13rem] overflow-clip rounded-md border bg-background font-sans text-sm font-normal text-foreground">
      <span className="flex w-10 shrink-0 flex-col items-center gap-2 border-e border-sidebar-border bg-sidebar pt-3">
        <span className="size-5 rounded-lg bg-sidebar-primary" />
        <span className="h-1 w-5 rounded-full bg-sidebar-foreground/60" />
        <span className="h-1 w-5 rounded-full bg-sidebar-foreground/60" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-2 p-3">
        <span className="flex items-center justify-between gap-2">
          <span className="display-title text-xl">Plan</span>
          <span className="rounded-lg bg-primary px-2 py-1 text-xs font-semibold text-primary-foreground">Add</span>
        </span>
        <span className="rounded-2xl border-(length:--edge) border-panel-foreground/20 bg-panel px-3 py-2 text-xl text-panel-foreground">
          <span className="figure">{money(1250000)}</span>
        </span>
        <span className="grid min-w-0 rounded-2xl border-(length:--edge) bg-card px-3 py-1">
          {ROWS.map((row) => <span key={row.name} className="grid grid-cols-[minmax(0,1fr)_2.5rem_auto] items-center gap-2 py-1">
            <span className="truncate">{row.name}</span>
            <span className="h-bar-thin rounded-full bg-muted"><span className="block h-full rounded-full bg-primary" style={{ width: row.share + "%" }} /></span>
            <span className="text-end tabular-nums">{money(row.cents)}</span>
          </span>)}
        </span>
      </span>
    </span>
  );
}
