"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { searchAction } from "@/app/(crm)/contacts/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { formatPhone } from "@/lib/domain/phone";
import type { SearchResultDTO } from "@/lib/server/dal/contacts";

const STATUS: Record<string, { label: string; tone: "accent" | "success" | "danger" }> = {
  open: { label: "В работе", tone: "accent" },
  won: { label: "Завершена", tone: "success" },
  lost: { label: "Отказ", tone: "danger" },
};

export function SearchBox({ autoFocus = false }: { autoFocus?: boolean }) {
  const [q, setQ] = useState("");
  const [result, setResult] = useState<SearchResultDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div>
      <form
        role="search"
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          startTransition(async () => {
            const r = await searchAction({ q });
            if (!r.ok) {
              setError(r.fieldErrors?.q?.[0] ?? r.message);
              setResult(null);
              return;
            }
            setResult(r.data);
          });
        }}
      >
        <label htmlFor="global-search" className="sr-only">
          Поиск
        </label>
        <input
          id="global-search"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          maxLength={64}
          autoFocus={autoFocus}
          autoComplete="off"
          placeholder="№ сделки, имя или телефон"
          className="min-w-0 flex-1 rounded-pill border border-rule bg-raised px-4 py-2.5 placeholder:text-subtle focus:border-accent focus:outline-none"
        />
        <Button type="submit" loading={pending}>
          Найти
        </Button>
      </form>
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}

      {result ? (
        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <Card>
            <h2 className="border-b border-rule px-5 py-3 text-sm font-semibold">Сделки ({result.deals.length})</h2>
            {result.deals.length ? (
              <ul className="divide-y divide-rule">
                {result.deals.map((d) => (
                  <li key={d.number}>
                    <Link href={`/deals/${d.number}`} className="flex items-center gap-3 px-5 py-3 hover:bg-sunken">
                      <span className="w-24 shrink-0 text-sm font-semibold text-subtle">{formatDealNumber(d.number)}</span>
                      <span className="min-w-0 flex-1 truncate">{d.contactName || d.title || "Без имени"}</span>
                      <Badge tone={STATUS[d.status]!.tone}>{STATUS[d.status]!.label}</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-4 text-sm text-subtle">Не найдено</p>
            )}
          </Card>
          <Card>
            <h2 className="border-b border-rule px-5 py-3 text-sm font-semibold">Клиенты ({result.contacts.length})</h2>
            {result.contacts.length ? (
              <ul className="divide-y divide-rule">
                {result.contacts.map((c) => (
                  <li key={c.id}>
                    <Link href={`/contacts/${c.id}`} className="block px-5 py-3 hover:bg-sunken">
                      <span className="block truncate font-semibold">{c.fullName || "Без имени"}</span>
                      <span className="block truncate text-sm text-muted">{[c.phone ? formatPhone(c.phone) : null, c.city, c.companyName].filter(Boolean).join(" · ")}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-4 text-sm text-subtle">Не найдено</p>
            )}
          </Card>
        </div>
      ) : null}
    </div>
  );
}
