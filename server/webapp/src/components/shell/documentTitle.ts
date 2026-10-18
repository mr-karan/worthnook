import { useEffect } from "react";

/** Each route names its tab and history entry: "Insights · Overview · Worthnook".
 * No parts gives the bare product name. */
export function useDocumentTitle(...parts: string[]): void {
  const title = [...parts, "Worthnook"].join(" · ");
  useEffect(() => {
    document.title = title;
  }, [title]);
}
