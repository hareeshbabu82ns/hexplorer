"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AiProviderView, modelRef, ModelRole } from "@/lib/organizer/types";

const NONE = "__none__";

/** pick one of the configured models for a role ("" = automatic / default) */
export function ModelSelect({
  providers,
  role,
  value,
  onChange,
  placeholder = "Automatic",
}: {
  providers: AiProviderView[];
  role: ModelRole;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const opts = providers
    .filter((p) => p.enabled)
    .flatMap((p) => p.models.filter((m) => m.roles.includes(role)).map((m) => ({ ref: modelRef(p.id, m.id), label: `${p.name} · ${m.id}` })));
  return (
    <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
      <SelectTrigger className="w-full">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{placeholder}</SelectItem>
        {opts.map((o) => (
          <SelectItem key={o.ref} value={o.ref}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

