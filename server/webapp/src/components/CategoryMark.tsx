import {
  ArrowDownLeft, ArrowLeftRight, Baby, BookOpen, Bus, CircleHelp, Clapperboard, Coffee, CreditCard, Dumbbell, Fuel, Gift,
  HandHelping, HeartPulse, House, Landmark, PawPrint, Plane, Repeat, Shield, Shirt, ShoppingBag, ShoppingBasket,
  Smartphone, Tag, TrendingUp, Utensils, Wrench, Zap, type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";

/** Name fragments to an icon, first match wins. Order matters where one name
 *  holds two fragments: "Credit card payments" is a card, not a payment. The
 *  icon only decorates; the category name beside it is the label. */
const ICONS: ReadonlyArray<readonly [readonly string[], LucideIcon]> = [
  [["uncategor"], CircleHelp],
  [["credit card", "card"], CreditCard],
  [["grocer"], ShoppingBasket],
  [["coffee", "snack"], Coffee],
  [["dining", "food", "restaurant"], Utensils],
  [["fuel", "petrol"], Fuel],
  [["transport", "commut", "cab"], Bus],
  [["travel", "holiday", "flight"], Plane],
  [["rent", "housing", "home"], House],
  [["utilit", "electric", "water", "gas"], Zap],
  [["mobile", "internet", "phone", "broadband"], Smartphone],
  [["cloth", "apparel"], Shirt],
  [["shop"], ShoppingBag],
  [["health", "medical", "doctor", "pharma"], HeartPulse],
  [["insur"], Shield],
  [["household", "help", "maid", "cook"], HandHelping],
  [["repair", "maintenance"], Wrench],
  [["entertain", "movie"], Clapperboard],
  [["educat", "school", "course", "book"], BookOpen],
  [["subscri"], Repeat],
  [["fitness", "gym", "sport"], Dumbbell],
  [["gift", "festival", "donation"], Gift],
  [["child", "kid", "baby"], Baby],
  [["pet"], PawPrint],
  [["invest", "saving"], TrendingUp],
  [["fee", "bank", "tax", "interest"], Landmark],
  [["income", "salary"], ArrowDownLeft],
  [["transfer"], ArrowLeftRight],
];

export function categoryIcon(name: string): LucideIcon {
  const lower = name.toLowerCase();
  return ICONS.find(([fragments]) => fragments.some((fragment) => lower.includes(fragment)))?.[1] ?? Tag;
}

/** A category's glyph in muted ink. Colour carries meaning in this app
 *  (money in, deficits, warnings), so a category is told apart by its icon and
 *  its name, never by a hue. `icon` is for a row whose kind the server states,
 *  such as a card payment envelope. */
export function CategoryMark({ name, icon, className }: { name: string; icon?: LucideIcon; className?: string }) {
  const Icon = icon ?? categoryIcon(name);
  return (
    <Icon
      data-slot="category-mark"
      aria-hidden="true"
      strokeWidth={1.75}
      className={cn("size-4 shrink-0 text-muted-foreground", className)}
    />
  );
}
