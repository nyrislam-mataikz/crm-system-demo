"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addNoteAction } from "@/app/(crm)/deals/actions";
import { MentionTextarea } from "./mention-textarea";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { formatDayMonth, toBizParts } from "@/lib/domain/dates";
import { callFailed, callOutcome, callTitle } from "@/lib/calls/format";
import { formatMoney } from "@/lib/domain/money";
import { formatPhone } from "@/lib/domain/phone";
import type { TimelineItem } from "@/lib/server/dal/deals";

const FIELD_LABEL: Record<string, string> = {
  title: "Заказ",
  amount: "Сумма",
  prepayment_percent: "Предоплата, %",
  city: "Город",
  address: "Адрес",
  doors_count: "Кол-во дверей",
  production_term_days: "Срок изготовления",
  installation_required: "Установка",
  production_due_on: "Готовность к",
  contract_number: "№ договора",
  comment: "Комментарий",
  offer_amount: "Сумма КП",
  order_summary: "Что заказал",
};

function show(field: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (field === "amount" || field === "offer_amount") return formatMoney(String(v));
  if (field === "installation_required") return v ? "есть" : "нет";
  if (field === "production_term_days") return `${v} дн.`;
  if (field === "comment") return String(v).length > 140 ? `${String(v).slice(0, 140)}…` : String(v);
  return String(v);
}

function when(at: string) {
  const { date, time } = toBizParts(new Date(at));
  return `${formatDayMonth(date)} ${time}`;
}

function Line({ at, who, children }: { at: string; who: string | null; children: React.ReactNode }) {
  return (
    <li className="relative pl-5">
      <span className="absolute left-0 top-2 size-2 rounded-pill bg-rule-strong" aria-hidden="true" />
      <div className="text-xs text-subtle">
        {when(at)}
        {who ? ` · ${who}` : ""}
      </div>
      <div className="mt-0.5 text-sm">{children}</div>
    </li>
  );
}

function CallLine({ item }: { item: Extract<TimelineItem, { type: "call" }> }) {
  const c = item.call;
  const src = `/api/calls/${c.id}/recording`;
  return (
    <Line at={item.at} who={c.employeeName ?? (c.employeeExt ? `внутр. ${c.employeeExt}` : null)}>
      <div className={`rounded-md px-3 py-2 ${callFailed(c) ? "bg-danger-soft" : "bg-sunken"}`}>
        <div>
          <span className="font-semibold">{callTitle(c)}</span>
          <span className={callFailed(c) ? "text-danger" : "text-muted"}> · {callOutcome(c)}</span>
          {c.origin === "crm" ? <span className="text-subtle"> · из CRM</span> : null}
        </div>
        {c.recording === "stored" ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <audio controls preload="none" src={src} className="h-9 w-64 max-w-full" />
            <a href={`${src}?download=1`} className="text-xs font-semibold text-accent hover:underline">
              Скачать запись
            </a>
          </div>
        ) : c.recording === "pending" ? (
          <div className="mt-1 text-xs text-subtle">Запись разговора загружается…</div>
        ) : null}
      </div>
    </Line>
  );
}

function render(item: TimelineItem) {
  switch (item.type) {
    case "call":
      return <CallLine key={item.id} item={item} />;
    case "note":
      return (
        <Line key={item.id} at={item.at} who={item.author}>
          <div className={`whitespace-pre-wrap rounded-md px-3 py-2 ${item.kind === "note" ? "bg-sunken" : "bg-accent-soft"}`}>{item.body}</div>
          {item.editedAt ? <div className="mt-0.5 text-xs text-subtle">изменено</div> : null}
        </Line>
      );
    case "stage":
      return (
        <Line key={item.id} at={item.at} who={item.source === "system" ? "Автоматически" : item.source === "import" ? "Из amoCRM" : item.who}>
          {item.from ? (
            <>
              Этап: <span className="text-muted">{item.from}</span> → <span className="font-semibold">{item.to}</span>
            </>
          ) : (
            <>
              Сделка создана в этапе <span className="font-semibold">{item.to}</span>
            </>
          )}
        </Line>
      );
    case "event": {
      if (item.kind === "fields_changed") {
        return (
          <Line key={item.id} at={item.at} who={item.who}>
            {Object.entries(item.payload).map(([field, change]) => {
              const [from, to] = Array.isArray(change) ? change : [null, null];
              return (
                <div key={field}>
                  {FIELD_LABEL[field] ?? field}: <span className="text-muted">{show(field, from)}</span> → <span className="font-semibold">{show(field, to)}</span>
                </div>
              );
            })}
          </Line>
        );
      }
      if (item.kind === "merged" || item.kind === "merged_into" || item.kind === "phone_added") {
        const phone = typeof item.payload.phone === "string" ? formatPhone(item.payload.phone) : "";
        const numbers = Array.isArray(item.payload.numbers) ? item.payload.numbers.map((n) => `№ ${String(n)}`).join(", ") : "";
        return (
          <Line key={item.id} at={item.at} who={item.who}>
            {item.kind === "phone_added" ? (
              <>Клиенту добавлен номер {phone}</>
            ) : item.kind === "merged" ? (
              <>
                По номеру {phone} {numbers ? <>объединена со сделками {numbers}: их переписка, заметки, задачи и файлы — здесь</> : <>клиенты объединены</>}
              </>
            ) : (
              <>
                Объединена со сделкой{" "}
                <Link href={`/deals/${String(item.payload.number)}`} className="text-accent hover:underline">
                  № {String(item.payload.number)}
                </Link>{" "}
                — всё её теперь там
              </>
            )}
          </Line>
        );
      }
      const text: Record<string, string> = {
        owner_changed: "Сменился ответственный",
        archived: "Сделка убрана в архив",
        reopened: "Сделка открыта снова",
        import_event: "Событие из amoCRM",
      };
      return (
        <Line key={item.id} at={item.at} who={item.who}>
          {text[item.kind] ?? item.kind}
        </Line>
      );
    }
  }
}

export function Timeline({
  dealId,
  items,
  canAddNote,
  people = [],
}: {
  dealId: string;
  items: TimelineItem[];
  canAddNote: boolean;
  /** коллеги для «@упоминания» в заметке */
  people?: { id: string; name: string }[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [body, setBody] = useState("");
  const [pending, startTransition] = useTransition();

  return (
    <Card>
      <CardHeader eyebrow="История" title="Лента сделки" />
      {canAddNote ? (
        <form
          className="border-b border-rule p-4"
          onSubmit={(e) => {
            e.preventDefault();
            startTransition(async () => {
              const r = await addNoteAction({ dealId, body });
              if (!r.ok) {
                toast.show(r.fieldErrors?.body?.[0] ?? r.message, "error");
                return;
              }
              setBody("");
              router.refresh();
            });
          }}
        >
          <label htmlFor="note-body" className="sr-only">
            Заметка
          </label>
          <MentionTextarea id="note-body" value={body} onChange={setBody} people={people} placeholder="Заметка по сделке. «@» — упомянуть коллегу, ему придёт уведомление" />
          <div className="mt-2 flex justify-end">
            <Button type="submit" size="sm" disabled={!body.trim()} loading={pending}>
              Добавить заметку
            </Button>
          </div>
        </form>
      ) : null}
      {items.length ? <ul className="space-y-4 p-5">{items.map(render)}</ul> : <p className="p-5 text-sm text-subtle">Пока пусто.</p>}
    </Card>
  );
}
