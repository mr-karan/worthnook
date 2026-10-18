import type { ReactNode } from "react";

import { Field, FieldContent, FieldDescription, FieldError, FieldLabel, FieldTitle } from "@/components/ui/field";

export function SettingsField({ id, label, hint, hintId = `${id}-help`, error, errorId = `${id}-error`, staticLabel = false, children }: {
  id: string;
  label: string;
  hint?: string;
  hintId?: string;
  error?: string;
  errorId?: string;
  staticLabel?: boolean;
  children: ReactNode;
}) {
  return (
    <Field data-invalid={!!error || undefined} className="md:flex-row md:items-start md:gap-6">
      <FieldContent className="gap-2 md:w-56 md:flex-none md:pt-2">
        {staticLabel
          ? <FieldTitle id={`${id}-label`}>{label}</FieldTitle>
          : <FieldLabel id={`${id}-label`} htmlFor={id}>{label}</FieldLabel>}
        {hint ? <FieldDescription id={hintId}>{hint}</FieldDescription> : null}
      </FieldContent>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {children}
        {error ? <FieldError id={errorId}>{error}</FieldError> : null}
      </div>
    </Field>
  );
}
