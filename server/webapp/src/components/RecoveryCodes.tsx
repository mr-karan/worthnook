import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useArrival } from "@/lib/keepFocus";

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

export function SaveNow() {
  const arrival = useArrival<HTMLElement>();
  return <strong ref={arrival} tabIndex={-1} className="focus-ring rounded-sm">Save this token now. You won’t see it again.</strong>;
}

export function RecoveryCodes({ codes }: { codes: string[] }) {
  const arrival = useArrival<HTMLHeadingElement>();
  return <section className="flex flex-col gap-3 rounded-xl bg-muted p-4">
    <h2 ref={arrival} tabIndex={-1} className="focus-ring rounded-sm font-semibold">Save your recovery codes</h2>
    <p>If you forget your password, one of these codes lets you in. Each works once. Write them down or save them now: you won’t see them again.</p>
    <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,19ch),1fr))] gap-2 font-mono text-sm tabular-nums">
      {codes.map(code => <li key={code}>{code}</li>)}
    </ul>
    <CopyButton value={codes.join("\n")} label="Copy recovery codes" />
  </section>;
}
