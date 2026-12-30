import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";

import { invalidateLedger } from "@/api/ledger";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { momentText } from "@/lib/dates";
import { ExpandableList } from "../import/ExpandableList";
import { AccessPanel, AccessRow, useAccessPanel } from "./AccessPanel";

type PastImport = { id: number; at: number; operation: string; count: number; fileName: string | null };

/** Without `userId`, login is off and nobody has signed in. */
export function ImportPanel({ userId }: { userId?: string }) {
  return <AccessPanel title="Import" description="Bring entries in from a CSV, or a whole budget from Actual.">
    {!userId && <p className="text-sm text-muted-foreground">Log in as the owner to import.</p>}
    {userId
      ? <Link to="/import" className={buttonVariants({ variant: "outline", size: "sm", className: "self-start" })}>Import</Link>
      : <Link to="/login" state={{ from: "/import" }} className={buttonVariants({ variant: "outline", size: "sm", className: "self-start" })}>Log in</Link>}
    {userId && <PastImports userId={userId} />}
  </AccessPanel>;
}

function PastImports({ userId }: { userId: string }) {
  const client = useQueryClient();
  const { data, busy, run, refused, feedback } = useAccessPanel<{ imports: PastImport[] }>(userId, "/api/v1/auth/import");
  const [chosen, setChosen] = useState<number>();
  if (!data) return feedback;
  if (!data.imports.length) return null;

  const undo = (id: number) => {
    setChosen(id);
    void run(async () => {
      await api.post("/api/v1/changes/undo", { id });
      void invalidateLedger(client);
      toast.add({ title: "Import undone.", type: "success" });
    });
  };
  return <section aria-labelledby="past-imports" className="flex flex-col gap-3">
    <h3 id="past-imports" className="font-semibold">Past imports</h3>
    <ExpandableList items={data.imports} keyOf={item => item.id} className="flex flex-col gap-3" renderItem={({ id, at, operation, count, fileName }) => {
      const when = momentText(at);
      return <div className="flex flex-col gap-2">
        <AccessRow title={fileName ?? when} detail={`${fileName ? `${when} · ` : ""}${count.toLocaleString()} ${count === 1 ? "entry" : "entries"} from ${operation === "import_actual" ? "Actual" : "a CSV"}`}>
          <Button variant="outline" size="sm" disabled={busy} aria-label={`Undo the import of ${fileName ? `${fileName}, ` : ""}${when}`} onClick={() => undo(id)}>
            {busy && chosen === id ? "Undoing…" : "Undo"}
          </Button>
        </AccessRow>
        {chosen === id && feedback}
        {chosen === id && refused && id !== data.imports[0]!.id && <p className="text-sm">If a newer import added to the same account, undo that one first.</p>}
      </div>;
    }} />
  </section>;
}
