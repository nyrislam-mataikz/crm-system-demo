import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { formatDayMonth, toBizParts } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { doorsCount, doorsCountLabel, quoteTitle } from "@/lib/domain/quotes";
import type { QuoteDTO } from "@/lib/server/dal/quotes";

function when(at: string): string {
  const { date, time } = toBizParts(new Date(at));
  return `${formatDayMonth(date)}, ${time}`;
}

/** Коммерческие предложения сделки: список версий и кнопка «Составить КП» (цены считает прайс, PDF — в файлах сделки). */
export function QuotesPanel({ dealNumber, quotes, canCreate }: { dealNumber: number; quotes: QuoteDTO[]; canCreate: boolean }) {
  return (
    <Card>
      <CardHeader
        eyebrow="Коммерческие предложения"
        title={quotes.length ? `КП: ${quotes.length}` : "КП ещё нет"}
        actions={
          canCreate ? (
            <Link href={`/deals/${dealNumber}/kp/new`} className={buttonClass("primary", "sm")}>
              Составить КП
            </Link>
          ) : null
        }
      />
      {quotes.length ? (
        <ul className="divide-y divide-rule">
          {quotes.map((q) => {
            const doors = doorsCount(q.lines);
            return (
              <li key={q.id}>
                <Link href={`/deals/${dealNumber}/kp/${q.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-sunken">
                  <span className="font-semibold">{quoteTitle(dealNumber, q.seq)}</span>
                  <span className="text-sm text-muted">
                    {when(q.createdAt)}
                    {q.creatorName ? ` · ${q.creatorName}` : ""}
                    {doors ? ` · ${doorsCountLabel(doors)}` : ""}
                  </span>
                  <span className="ml-auto font-semibold tabular-nums">{formatMoney(q.total)}</span>
                  {q.sentAt ? <Badge tone="success">Отправлено {formatDayMonth(toBizParts(new Date(q.sentAt)).date)}</Badge> : <Badge>Не отправлено</Badge>}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="px-5 py-4 text-sm text-muted">
          {canCreate ? "Двери подставятся из бланка замера или пожеланий клиента, цены — из прайса. Останется проверить и отправить." : "Составить КП может ответственный менеджер по открытой сделке."}
        </p>
      )}
    </Card>
  );
}
