import { cn } from "cn";
import { type Brand, brandOfAccount, brandOfPayee } from "../../../src/merchants/brands";

/** Rows repeat the same few names on every render. */
function remembered(find: (name: string) => Brand | undefined) {
  const known = new Map<string, string | null>();
  return (name: string | null | undefined): string | null => {
    if (!name) return null;
    if (!known.has(name)) {
      const brand = find(name);
      known.set(name, brand?.logo ? brand.id : null);
    }
    return known.get(name)!;
  };
}

/** The logo that belongs to a name, or null when a category or account icon has to do. */
export const payeeLogo = remembered(brandOfPayee);
export const accountLogo = remembered(brandOfAccount);

/** Decorative: the name always stands beside it. */
export function BrandLogo({ id, className }: { id: string; className?: string }) {
  return (
    <img
      data-slot="brand-logo"
      src={`${import.meta.env.BASE_URL}brands/${id}.webp`}
      alt=""
      width={128}
      height={128}
      loading="lazy"
      decoding="async"
      className={cn("shrink-0 rounded-lg object-cover ring-1 ring-border", className)}
    />
  );
}
