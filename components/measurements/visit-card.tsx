import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { mapsLinks, mapsLinksForAddress } from "@/lib/chat/maps";
import { addDays, bizToday, formatDateRu, toBizParts } from "@/lib/domain/dates";
import { formatDealNumber } from "@/lib/domain/deal-number";
import type { MeasurementBadge } from "@/lib/domain/measurement";
import { formatPhone } from "@/lib/domain/phone";

export type VisitInfo = {
  dealNumber: number | null;
  scheduledStart: string | null;
  durationMin: number;
  instructions: string | null;
  lat: number | null;
  lng: number | null;
  customerName: string | null;
  customerPhone: string | null;
  city: string | null;
  address: string | null;
  measurerName: string | null;
};

/** «Сегодня, 14:00» / «Завтра, 10:30» / «24.10.2026, 11:00» — по Алматы. */
export function visitWhen(iso: string, today = bizToday()): string {
  const { date, time } = toBizParts(new Date(iso));
  const day = date === today ? "Сегодня" : date === addDays(today, 1) ? "Завтра" : date === addDays(today, -1) ? "Вчера" : formatDateRu(date);
  return `${day}, ${time}`;
}

/** Выезд: когда, куда (2ГИС / Google), кому звонить, что сказал менеджер. Для замерщика — всё нужное на объекте. */
export function VisitCard({ v, badge, dealHref }: { v: VisitInfo; badge?: MeasurementBadge; dealHref?: string }) {
  const place = [v.city, v.address].filter(Boolean).join(", ");
  const maps = v.lat !== null && v.lng !== null ? mapsLinks(v.lat, v.lng) : place ? mapsLinksForAddress(place) : null;
  return (
    <Card className="print:hidden">
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">
              Замер{v.dealNumber ? ` · ${formatDealNumber(v.dealNumber)}` : ""}
              {v.measurerName ? ` · ${v.measurerName}` : ""}
            </div>
            <div className="mt-1 font-display text-xl font-semibold tracking-display">
              {v.scheduledStart ? visitWhen(v.scheduledStart) : "Время не назначено"}
              {v.scheduledStart ? <span className="font-sans text-sm font-normal text-muted"> · {v.durationMin} мин</span> : null}
            </div>
          </div>
          {badge ? <Badge tone={badge.tone}>{badge.label}</Badge> : null}
        </div>

        <div>
          <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Адрес</div>
          <p className="mt-1 text-base font-semibold">{place || "Адрес не указан"}</p>
          {maps ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <a href={maps.twoGis} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "sm")}>
                2ГИС
              </a>
              <a href={maps.google} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "sm")}>
                Google Карты
              </a>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Клиент</div>
            <p className="mt-1 font-semibold">
              {v.customerName ?? "—"}
              {v.customerPhone ? <span className="font-normal text-muted"> · {formatPhone(v.customerPhone)}</span> : null}
            </p>
          </div>
          {v.customerPhone ? (
            <a href={`tel:${v.customerPhone}`} className={buttonClass("primary", "sm")}>
              Позвонить
            </a>
          ) : null}
        </div>

        {v.instructions ? (
          <div className="rounded-sm bg-sunken px-4 py-3 text-sm">
            <div className="mb-0.5 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">От менеджера</div>
            <p className="whitespace-pre-line">{v.instructions}</p>
          </div>
        ) : null}

        {dealHref ? (
          <Link href={dealHref} className="inline-block text-sm text-accent hover:underline">
            Карточка сделки →
          </Link>
        ) : null}
      </div>
    </Card>
  );
}
