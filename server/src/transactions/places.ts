import { and, desc, gte, lte, sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { type Transaction, transactions } from "../db/schema.ts";
import { activityMetricPredicate } from "./activity_metrics.ts";

/** Where a transaction was made. The fields keep this order, so equal places are stored alike. */
export interface Location { lat: number; lng: number; name: string | null }

/** A phone can be this far off indoors, so two visits to one shop rarely match exactly. */
const SAME_PLACE_METRES = 75;
const METRES_PER_DEGREE = 111_320;

function metresBetween(a: Location, b: Location): number {
  // Flat-earth distance, which is exact enough across a street. Longitude wraps at 180.
  const lng = Math.abs(a.lng - b.lng);
  const across = Math.min(lng, 360 - lng) * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(a.lat - b.lat, across) * METRES_PER_DEGREE;
}

function mostCommon(values: (string | null)[]): string | null {
  const counts = new Map<string, number>();
  for (const value of values) if (value !== null) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** Purchases less refunds by place. The places add up to `spendingCents`; `unplaced` is the spending with no location. */
export function spendingPlaces(db: Db, startDate: string, endDate: string) {
  const spending = and(gte(transactions.date, startDate), lte(transactions.date, endDate), activityMetricPredicate("spending"));
  const located = db.select().from(transactions).where(and(spending, sql`${transactions.location} IS NOT NULL`))
    .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id)).all();
  const unplaced = db.select({ count: sql<number>`count(*)`, spendingCents: sql<number>`coalesce(-sum(${transactions.amountCents}), 0)` })
    .from(transactions).where(and(spending, sql`${transactions.location} IS NULL`)).get()!;

  const groups: { at: Location; rows: Transaction[] }[] = [];
  for (const row of located) {
    const near = groups.find(({ at }) => metresBetween(at, row.location!) <= SAME_PLACE_METRES);
    if (near) near.rows.push(row);
    else groups.push({ at: row.location!, rows: [row] });
  }
  const spent = (rows: Transaction[]) => rows.reduce((sum, row) => sum - row.amountCents, 0);
  return {
    startDate,
    endDate,
    spendingCents: spent(located),
    count: located.length,
    unplaced,
    places: groups.map(({ at, rows }) => ({
      lat: at.lat,
      lng: at.lng,
      name: mostCommon(rows.map(row => row.location!.name)),
      payeeName: mostCommon(rows.map(row => row.payeeName)),
      payeeCount: new Set(rows.map(row => row.payeeName)).size,
      spendingCents: spent(rows),
      count: rows.length,
      transactions: rows,
    })).sort((a, b) => b.spendingCents - a.spendingCents || b.count - a.count),
  };
}
