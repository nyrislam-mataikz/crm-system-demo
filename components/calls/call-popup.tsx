"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type HTMLAttributes } from "react";
import { getJson, usePoll } from "@/components/inbox/poll";
import { Icon } from "@/components/shell/icons";
import { formatDuration } from "@/lib/calls/format";
import { cn } from "@/lib/cn";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { formatPhone } from "@/lib/domain/phone";
import type { ColorKey } from "@/lib/domain/stages";
import type { CallDTO } from "@/lib/server/dal/calls";
import { StageDot } from "../deals/bits";
import { useSoftphone } from "./softphone-store";
import { useDraggable } from "./use-draggable";

type ActiveCall = CallDTO & { stageName: string | null; stageColor: ColorKey | null };
type Response = { calls: ActiveCall[]; hasExtension: boolean; serverTime: string };

/** Звонок, который только что закончился, ещё несколько секунд виден с отметкой «завершён». */
type Shown = ActiveCall & { endedLocally?: number };

function headline(c: Shown): string {
  if (c.endedLocally) return "Звонок завершён";
  if (c.direction === "out") return c.answeredAt ? "Разговор" : "Исходящий звонок";
  return c.answeredAt ? "Разговор" : "Входящий звонок";
}

function CallCard({ c, now, onHide, handle }: { c: Shown; now: number; onHide: () => void; handle: HTMLAttributes<HTMLDivElement> }) {
  const ringing = !c.answeredAt && !c.endedLocally;
  const since = c.answeredAt ?? c.startedAt;
  const name = c.clientName || (c.clientPhone ? formatPhone(c.clientPhone) : "Скрытый номер");
  return (
    <div role="status" aria-live="polite" className="w-[min(300px,calc(100vw-2rem))] rounded-lg border border-rule bg-raised shadow-lg">
      {/* шапка — за неё окно перетаскивается */}
      <div {...handle} className="flex touch-none items-center gap-2 py-1.5 pl-3 pr-1.5 text-xs font-semibold uppercase tracking-eyebrow text-subtle sm:cursor-grab">
        <span className={cn("relative inline-flex size-2 rounded-pill", c.endedLocally ? "bg-rule-strong" : ringing ? "bg-accent" : "bg-success")}>
          {ringing ? <span className="absolute inset-0 animate-ping rounded-pill bg-accent opacity-60" /> : null}
        </span>
        <span className="flex-1">{headline(c)}</span>
        {!c.endedLocally ? <span className="tabular-nums normal-case tracking-normal">{formatDuration((now - Date.parse(since)) / 1000)}</span> : null}
        <button type="button" onClick={onHide} className="inline-flex size-6 items-center justify-center rounded-pill text-muted hover:bg-sunken" aria-label="Скрыть">
          ✕
        </button>
      </div>
      <div className="flex items-start gap-2.5 px-3 pb-3">
        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-pill bg-accent-soft text-accent" aria-hidden="true">
          <Icon name="phone" className="size-4" />
        </span>
        <div className="min-w-0 flex-1 leading-snug">
          <div className="truncate text-sm font-semibold">{name}</div>
          {c.clientName && c.clientPhone ? <div className="text-xs text-muted">{formatPhone(c.clientPhone)}</div> : null}
          {c.dealNumber ? (
            <Link href={`/deals/${c.dealNumber}`} className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs font-semibold text-accent hover:underline">
              {c.stageColor ? <StageDot colorKey={c.stageColor} className="size-2" /> : null}
              <span className="whitespace-nowrap">Сделка {formatDealNumber(c.dealNumber)}</span>
              {c.stageName ? <span className="truncate font-normal text-muted">· {c.stageName}</span> : null}
            </Link>
          ) : (
            <div className="mt-0.5 text-xs text-subtle">Сделки нет</div>
          )}
          {c.dealCreated ? <div className="mt-0.5 text-xs font-medium text-warning">Новый клиент — заявка создана автоматически</div> : null}
          {ringing && c.direction === "in" ? <div className="mt-1 text-xs text-muted">Ответьте на телефоне или в приложении Sipuni</div> : null}
        </div>
      </div>
    </div>
  );
}

/**
 * Всплывающая карточка звонка (как карточка звонка в amoCRM, но в стиле CRM): у кого звонит телефон — видит клиента
 * и его сделку ещё до ответа. Опрос раз в 3 секунды при открытой вкладке (без внутреннего номера — реже).
 */
export function CallPopup() {
  const [calls, setCalls] = useState<Shown[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [hasExt, setHasExt] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const softphone = useSoftphone();
  const { ref: dragRef, style: dragStyle, dragging, handleProps: dragHandle } = useDraggable<HTMLDivElement>();

  // звонок идёт в звонилке CRM — там же видно клиента и сделку; эти звонки здесь больше не показываем
  if (softphone.inCall && calls.some((c) => !hidden.has(c.id))) {
    setHidden(new Set([...hidden, ...calls.map((c) => c.id)]));
  }

  usePoll(
    async () => {
      const r = await getJson<Response>("/api/calls/active");
      setHasExt(r.hasExtension);
      setCalls((prev) => {
        const fresh = new Map(r.calls.map((c) => [c.id, c]));
        const next: Shown[] = r.calls.map((c) => c);
        for (const old of prev) {
          if (fresh.has(old.id) || old.endedLocally) continue;
          // звонок закончился — показать «завершён» ещё 6 секунд
          next.push({ ...old, endedLocally: Date.now() });
          const t = setTimeout(() => {
            setCalls((list) => list.filter((x) => x.id !== old.id));
            timers.current.delete(old.id);
          }, 6000);
          timers.current.set(old.id, t);
        }
        for (const old of prev) if (old.endedLocally && !next.some((x) => x.id === old.id)) next.push(old);
        return next;
      });
    },
    hasExt ? 3000 : 20_000,
  );

  // секундомер разговора
  useEffect(() => {
    if (!calls.some((c) => !c.endedLocally)) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [calls]);

  useEffect(() => {
    const map = timers.current;
    return () => map.forEach((t) => clearTimeout(t));
  }, []);

  const visible = softphone.inCall ? [] : calls.filter((c) => !hidden.has(c.id)).slice(0, 3);
  if (!visible.length) return null;
  return (
    // при включённой звонилке её кнопка стоит в том же углу — карточки поднимаются над ней
    <div
      ref={dragRef}
      style={dragStyle}
      className={cn(
        "fixed bottom-20 right-4 z-40 flex flex-col items-end gap-2 lg:bottom-6 lg:right-6 [html[data-softphone]_&]:bottom-36 lg:[html[data-softphone]_&]:bottom-24",
        dragging && "select-none",
      )}
      aria-label="Звонки"
    >
      {visible.map((c) => (
        <CallCard key={c.id} c={c} now={now} handle={dragHandle} onHide={() => setHidden((s) => new Set(s).add(c.id))} />
      ))}
    </div>
  );
}
