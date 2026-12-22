import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CallButton } from "@/components/calls/call-button";
import { SOURCE_LABEL } from "@/components/deals/bits";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { formatDateRu, toBizParts } from "@/lib/domain/dates";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { formatPhone } from "@/lib/domain/phone";
import { requireRole } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { getContact } from "@/lib/server/dal/contacts";
import { ContactForm } from "./contact-form";

export const metadata: Metadata = { title: "Клиент" };

const STATUS = { open: ["В работе", "accent"], won: ["Завершена", "success"], lost: ["Отказ", "danger"] } as const;

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireRole("admin", "manager");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  let contact;
  try {
    contact = await getContact(user, id);
  } catch (err) {
    if (err instanceof AppError && err.code === "not_found") notFound();
    throw err;
  }

  return (
    <div className="mx-auto max-w-5xl">
      <nav className="mb-3 text-sm">
        <Link href="/contacts" className="text-muted hover:text-ink">
          ← Клиенты
        </Link>
      </nav>
      <div className="mb-5">
        <h1 className="font-display text-2xl font-semibold tracking-display">{contact.fullName || "Без имени"}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-x-1 text-sm text-muted">
          <span>
            {[contact.phone ? formatPhone(contact.phone) : null, SOURCE_LABEL[contact.source], `в базе с ${formatDateRu(toBizParts(new Date(contact.createdAt)).date)}`]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {contact.phone && !contact.archived ? <CallButton phone={contact.phone} label="Позвонить" /> : null}
        </p>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Card>
          <CardHeader eyebrow="Клиент" title="Данные" />
          <ContactForm
            contact={{
              id: contact.id,
              version: contact.version,
              fullName: contact.fullName,
              phone: contact.phone,
              city: contact.city,
              address: contact.address,
              companyName: contact.companyName,
              email: contact.email,
              note: contact.note,
            }}
          />
        </Card>
        <Card>
          <CardHeader eyebrow="Сделки" title={`Сделки (${contact.deals.length})`} />
          <ul className="divide-y divide-rule">
            {contact.deals.map((d) => {
              const [label, tone] = STATUS[d.status];
              return (
                <li key={d.number}>
                  <Link href={`/deals/${d.number}`} className="block px-5 py-3 hover:bg-sunken">
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{formatDealNumber(d.number)}</span>
                      <Badge tone={tone}>{label}</Badge>
                    </span>
                    <span className="mt-0.5 block truncate text-sm text-muted">{[d.stageName, d.title].filter(Boolean).join(" · ")}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>
    </div>
  );
}
