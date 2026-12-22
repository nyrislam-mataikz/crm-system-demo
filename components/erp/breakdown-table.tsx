import type { ReactNode } from "react";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { count } from "@/lib/reports/format";
import { dateRu } from "./format";

/** Строка расшифровки: дата, сделка (ссылка в CRM), подробности, сумма. */
export type BreakdownRow = {
  key: string;
  date: string;
  time?: string;
  number: number | null;
  client: string | null;
  owner?: string | null;
  /** у кого сделка сейчас, если её передали после этой оплаты/сделки (засчитано — тому, кто вёл) */
  ownerNow?: string | null;
  detail?: ReactNode;
  value?: ReactNode;
  /** строка не входит в сумму (ошибочная оплата, отмена) */
  muted?: boolean;
};

/** Сделку передали другому — засчитано тому, кто вёл её тогда. */
function OwnerNow({ name }: { name?: string | null }) {
  if (!name) return null;
  return (
    <div className="mt-0.5 text-xs text-subtle" title="Засчитано тому, кто вёл сделку в тот момент; потом сделку передали">
      сейчас у: {name}
    </div>
  );
}

/** Ссылка на сделку в CRM: открывается в новой вкладке, ERP остаётся открытой. */
function DealLink({ crm, number, client }: { crm: string; number: number | null; client: string | null }) {
  return (
    <div className="min-w-0">
      {number !== null ? (
        <a href={`${crm}/deals/${number}`} target="_blank" rel="noopener noreferrer" className="font-semibold text-accent hover:underline">
          № {number}
        </a>
      ) : (
        <span className="text-muted">Сделка недоступна</span>
      )}
      <div className="max-w-64 truncate text-xs text-muted">{client || "Без имени"}</div>
    </div>
  );
}

/**
 * Раздел расшифровки: заголовок с итогом, «как считается», таблица на компьютере и список на телефоне.
 * Каждая строка — сделка со ссылкой в CRM.
 */
export function BreakdownSection({
  id,
  eyebrow,
  title,
  total,
  how,
  rows,
  crm,
  showOwner,
  dateLabel = "Дата",
  detailLabel,
  valueLabel = "Сумма",
  footer,
  shown,
  all,
  empty,
}: {
  id: string;
  eyebrow: string;
  title: string;
  total?: ReactNode;
  how: ReactNode;
  rows: BreakdownRow[];
  crm: string;
  showOwner: boolean;
  dateLabel?: string;
  /** без подписи — колонки «подробно» нет */
  detailLabel?: string;
  /** null — колонки суммы нет (например, у лидов) */
  valueLabel?: string | null;
  /** строка «Итого» под таблицей */
  footer?: ReactNode;
  shown: number;
  all: number;
  empty: string;
}) {
  return (
    <Card className="scroll-mt-20" id={id}>
      <CardHeader eyebrow={eyebrow} title={title} actions={total ? <span className="text-sm text-muted">{total}</span> : null} />
      <p className="border-b border-rule px-5 py-3 text-xs text-muted">{how}</p>
      {rows.length === 0 ? (
        <EmptyState title={empty} />
      ) : (
        <>
          {/* компьютер — таблица */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-sunken text-left text-[11px] uppercase tracking-eyebrow text-subtle">
                <tr>
                  <th className="px-5 py-3 font-semibold">{dateLabel}</th>
                  <th className="px-3 py-3 font-semibold">Сделка</th>
                  {showOwner ? <th className="px-3 py-3 font-semibold">Менеджер</th> : null}
                  {detailLabel ? <th className="px-3 py-3 font-semibold">{detailLabel}</th> : null}
                  {valueLabel !== null ? <th className="px-5 py-3 text-right font-semibold">{valueLabel}</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {rows.map((r) => (
                  <tr key={r.key} className={cn(r.muted && "text-muted")}>
                    <td className="whitespace-nowrap px-5 py-3 tabular-nums">
                      {dateRu(r.date)}
                      {r.time ? <span className="ml-1.5 text-xs text-subtle">{r.time}</span> : null}
                    </td>
                    <td className="px-3 py-3">
                      <DealLink crm={crm} number={r.number} client={r.client} />
                      <OwnerNow name={r.ownerNow} />
                    </td>
                    {showOwner ? <td className="px-3 py-3">{r.owner ?? "—"}</td> : null}
                    {detailLabel ? <td className="px-3 py-3">{r.detail ?? "—"}</td> : null}
                    {valueLabel !== null ? <td className={cn("whitespace-nowrap px-5 py-3 text-right tabular-nums", r.muted ? "line-through" : "font-semibold")}>{r.value ?? ""}</td> : null}
                  </tr>
                ))}
              </tbody>
              {footer ? (
                <tfoot className="border-t border-rule-strong">
                  <tr>
                    <td className="px-5 py-3 font-semibold" colSpan={2 + (showOwner ? 1 : 0) + (detailLabel ? 1 : 0)}>
                      Итого
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-right font-semibold tabular-nums">{footer}</td>
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
          {/* телефон — список */}
          <ul className="divide-y divide-rule md:hidden">
            {rows.map((r) => (
              <li key={r.key} className={cn("flex items-start justify-between gap-3 px-5 py-3 text-sm", r.muted && "text-muted")}>
                <div className="min-w-0">
                  <DealLink crm={crm} number={r.number} client={r.client} />
                  <div className="mt-0.5 text-xs text-subtle">
                    {dateRu(r.date)}
                    {r.time ? ` ${r.time}` : ""}
                    {showOwner && r.owner ? ` · ${r.owner}` : ""}
                  </div>
                  {r.detail ? <div className="mt-0.5 text-xs text-muted">{r.detail}</div> : null}
                  <OwnerNow name={r.ownerNow} />
                </div>
                <div className={cn("shrink-0 text-right tabular-nums", r.muted ? "line-through" : "font-semibold")}>{r.value ?? ""}</div>
              </li>
            ))}
            {footer ? (
              <li className="flex justify-between gap-3 px-5 py-3 text-sm font-semibold">
                <span>Итого</span>
                <span className="tabular-nums">{footer}</span>
              </li>
            ) : null}
          </ul>
          {all > shown ? <p className="border-t border-rule px-5 py-3 text-xs text-warning">Показаны первые {count(shown)} из {count(all)} — итог посчитан по всем. Сузьте период, чтобы увидеть все строки.</p> : null}
        </>
      )}
    </Card>
  );
}
