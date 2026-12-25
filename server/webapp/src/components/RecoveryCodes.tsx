import { useState } from "react";
import { Button } from "@/components/ui/button";

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("Copied");
    } catch {
      setStatus("Select the text and copy it manually.");
    }
  }
  return <div className="flex flex-wrap items-center gap-2">
    <Button type="button" variant="outline" size="sm" onClick={copy}>{label}</Button>
    <span role="status" className="text-sm">{status}</span>
  </div>;
}

export function RecoveryCodes({ codes }: { codes: string[] }) {
  return <section className="flex flex-col gap-3 rounded-xl bg-muted p-4">
    <h2 className="font-semibold">Save your recovery codes</h2>
    <p>Keep these in a safe place. Each code works once. You won’t see them again.</p>
    <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,19ch),1fr))] gap-2 font-mono text-sm tabular-nums">
      {codes.map(code => <li key={code}>{code}</li>)}
    </ul>
    <CopyButton value={codes.join("\n")} label="Copy recovery codes" />
  </section>;
}
