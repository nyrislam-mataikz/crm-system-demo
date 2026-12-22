import type { Metadata } from "next";
import { SearchBox } from "@/components/search/search-box";
import { requireRole } from "@/lib/server/auth";

export const metadata: Metadata = { title: "Поиск" };

export default async function SearchPage() {
  await requireRole("admin", "manager");
  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-5">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Поиск</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Найти сделку или клиента</h1>
        <p className="mt-1 text-sm text-muted">По номеру сделки или бланка, имени или телефону.</p>
      </div>
      <SearchBox autoFocus />
    </div>
  );
}
