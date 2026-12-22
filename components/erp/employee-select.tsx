"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { Select } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";

/** Чья расшифровка: «Вся компания» или сотрудник (?emp=… в адресе; период и прочее в адресе сохраняются). */
export function EmployeeSelect({ value, options }: { value: string | null; options: { id: string; name: string }[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex items-center gap-2">
      <Select
        inline
        className="min-w-56"
        aria-label="Сотрудник"
        value={value ?? ""}
        onChange={(e) => {
          const next = new URLSearchParams(params.toString());
          if (e.target.value) next.set("emp", e.target.value);
          else next.delete("emp");
          startTransition(() => router.push(`${pathname}?${next.toString()}`, { scroll: false }));
        }}
      >
        <option value="">Вся компания</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </Select>
      {pending ? <Spinner className="size-4 text-muted" /> : null}
    </div>
  );
}
