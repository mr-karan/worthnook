import type { OverviewResponse } from "@/api/overview";

/**
 * Rows are net of refunds and can be net credits, so a bar is drawn only where a proportion exists.
 * `share`: bars are shares of net spending. `relative`: a credit or overflow exists, so bars scale
 * to the largest row. `none`: no net spending. A net-credit row never gets a bar.
 */
export type CategoryBarBasis = "share" | "relative" | "none";

export interface CategoryBarRow {
  key: string;
  /** A category id, `null` for Uncategorised, `undefined` for the remainder. */
  categoryId: string | null | undefined;
  name: string;
  cents: number;
  /** Bar fill in the range 0–1, or `null` where no proportion may be claimed. */
  fill: number | null;
  /** Refunds outweighed spending here, so the amount is a net credit. */
  credit: boolean;
}

export interface CategoryBars {
  basis: CategoryBarBasis;
  rows: CategoryBarRow[];
}

export function categoryBars(data: OverviewResponse): CategoryBars {
  const rows: Array<Omit<CategoryBarRow, "fill">> = data.categories.map((row) => ({
    key: row.categoryId ?? "uncategorised",
    categoryId: row.categoryId,
    name: row.name,
    cents: row.cents,
    credit: row.cents < 0,
  }));
  if (data.otherCategoryCents !== 0) {
    rows.push({
      key: "__other",
      categoryId: undefined,
      name: "Other categories",
      cents: data.otherCategoryCents,
      credit: data.otherCategoryCents < 0,
    });
  }

  const total = data.flows.spendingCents;
  const largest = rows.reduce((max, row) => Math.max(max, row.cents), 0);
  const proportional = rows.every((row) => !row.credit && row.cents <= total);
  const basis: CategoryBarBasis =
    proportional && total > 0 ? "share" : largest > 0 ? "relative" : "none";
  const scale = basis === "share" ? total : basis === "relative" ? largest : 0;

  return {
    basis,
    rows: rows.map((row) => ({
      ...row,
      fill: scale > 0 && row.cents > 0 ? Math.min(1, row.cents / scale) : null,
    })),
  };
}

/** A relative bar would be misread as a share of the total, so it gets a note. */
export const CATEGORY_BAR_RELATIVE_COPY = "Bars compare to the largest category, not to total spending.";
