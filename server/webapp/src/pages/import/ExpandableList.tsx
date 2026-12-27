import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

const DEFAULT_LIMIT = 5;

/** Renders only the first few items of a large list until the user asks to see all. */
export function ExpandableList<T>({
  items,
  limit = DEFAULT_LIMIT,
  keyOf,
  renderItem,
  className = "flex flex-col gap-2",
}: {
  items: readonly T[];
  limit?: number;
  keyOf: (item: T, index: number) => string | number;
  renderItem: (item: T, index: number) => ReactNode;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? items : items.slice(0, limit);
  const hidden = items.length - visible.length;
  return (
    <div className="flex flex-col gap-2">
      <ul className={className}>
        {visible.map((item, index) => (
          <li key={keyOf(item, index)}>{renderItem(item, index)}</li>
        ))}
      </ul>
      {hidden > 0 ? (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setExpanded(true)}>
          Show all {items.length.toLocaleString()}
        </Button>
      ) : expanded && items.length > limit ? (
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setExpanded(false)}>
          Show fewer
        </Button>
      ) : null}
    </div>
  );
}
