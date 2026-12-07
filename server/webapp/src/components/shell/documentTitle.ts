import { useEffect } from "react";

export function useDocumentTitle(...parts: string[]): void {
  const title = [...parts, "Worthnook"].join(" · ");
  useEffect(() => {
    document.title = title;
  }, [title]);
}
