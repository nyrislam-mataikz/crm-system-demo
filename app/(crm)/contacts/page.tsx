import type { Metadata } from "next";
import Link from "next/link";
import { SearchBox } from "@/components/search/search-box";
import { buttonClass } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/card";
import { formatDateRu, toBizParts } from "@/lib/domain/dates";
import { formatPhone } from "@/lib/domain/phone";
import { requireRole } from "@/lib/server/auth";
import { listContacts } from "@/lib/server/dal/contacts";

export const metadata: Metadata = { title: "Клиенты" };

export default async function ContactsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("admin", "manager");
  const raw = (await searchParams).page;
  const page = Math.max(0, Number.parseInt(typeof raw === "string" ? raw : "0", 10) || 0);
  const { items, hasMore } = await listContacts(user, page);

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-5">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">База</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Клиенты</h1>
      </div>
      <div className="mb-6">
        <SearchBox />
      </div>
      <Card>
        {items.length === 0 ? (
          <EmptyState title="Клиентов пока нет" text="Клиенты появляются из заявок WhatsApp и новых сделок." />
        ) : (
          <ul className="divide-y divide-rule">
            {items.map((c) => (
              <li key={c.id}>
                <Link href={`/contacts/${c.id}`} className="flex flex-col gap-0.5 px-5 py-3 hover:bg-sunken sm:flex-row sm:items-center sm:gap-4">
                  <span className="min-w-0 flex-1 truncate font-semibold">{c.fullName || "Без имени"}</span>
                  <span className="text-sm text-muted">{c.phone ? formatPhone(c.phone) : "—"}</span>
                  <span className="w-40 truncate text-sm text-muted">{c.city ?? ""}</span>
                  <span className="text-xs text-subtle">{formatDateRu(toBizParts(new Date(c.createdAt)).date)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <div className="mt-4 flex justify-between">
        {page > 0 ? (
          <Link className={buttonClass("secondary", "sm")} href={`/contacts?page=${page - 1}`}>
            ← Назад
          </Link>
        ) : (
          <span />
        )}
        {hasMore ? (
          <Link className={buttonClass("secondary", "sm")} href={`/contacts?page=${page + 1}`}>
            Дальше →
          </Link>
        ) : null}
      </div>
    </div>
  );
}
