import type { ComponentProps } from "react";

import { NativeSelect } from "@/components/ui/native-select";

const names = new Intl.DisplayNames(undefined, { type: "currency" });
const codes = Intl.supportedValuesOf("currency");

export function CurrencySelect({ value, ...props }: Omit<ComponentProps<typeof NativeSelect>, "children"> & { value: string }) {
  return <NativeSelect value={value} {...props}>
    {(codes.includes(value) ? codes : [value, ...codes]).map(code => <option key={code} value={code}>{code} · {names.of(code)}</option>)}
  </NativeSelect>;
}
