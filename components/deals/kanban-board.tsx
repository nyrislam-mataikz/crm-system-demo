"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { moveDealStageAction } from "@/app/(crm)/deals/actions";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { formatMoney } from "@/lib/domain/money";
import { orderLine } from "@/lib/domain/order-summary";
import { OFFER_STAGE_CODE } from "@/lib/domain/stages";
import {
  effectiveTaskFilter,
  serializeColumnFilters,
  TASK_FILTER_LABEL,
  TASK_FILTERS,
  type ColumnTaskFilter,
  type TaskFilter,
} from "@/lib/domain/task-filter";
import type { BoardCardDTO, BoardColumnDTO } from "@/lib/server/dal/deals";
import { MeasurementBadgeView, PaymentBadge, StageDot, TaskSignalBadge } from "./bits";
import { CheckMark, useBulkSelect } from "./bulk-select";
import { Icon } from "@/components/shell/icons";
import { BoardScrollbar } from "./board-scrollbar";
import { LostReasonDialog, type LostReasonOption } from "./lost-reason-dialog";
import { OfferAmountDialog } from "./offer-amount-dialog";
import { LeadTime } from "./lead-time";
import { useBoardDrag } from "./use-board-drag";

type PendingMove = { card: BoardCardDTO; fromStageId: string; toStageId: string } | null;

function matches(card: BoardCardDTO, q: string): boolean {
  if (!q) return true;
  const digits = q.replace(/\D/g, "");
  // «№ 1043» (как CRM пишет номер, с неразрывным пробелом) и «#1043» — это номер сделки
  if (/^\s*(?:№|#)\s*\d+\s*$/u.test(q)) return String(card.number) === digits;
  const hay = `${card.contactName} ${card.title} ${card.number} ${card.contractNumber ?? ""}`.toLowerCase();
  if (q.toLowerCase().split(/\s+/).every((w) => hay.includes(w))) return true;
  return digits.length >= 4 && (card.contactPhone ?? "").replace(/\D/g, "").includes(digits);
}

export function KanbanBoard({
  columns: initial,
  lostReasons,
  listQuery,
  initialQuery = "",
  taskFilter,
  columnFilters = {},
  showOrder = false,
}: {
  columns: BoardColumnDTO[];
  lostReasons: LostReasonOption[];
  /** параметры текущей доски (ответственный, воронка, фильтры по задачам) — для поиска, «Показать ещё» и фильтров колонок */
  listQuery: string;
  initialQuery?: string;
  /** общий фильтр доски по задачам */
  taskFilter?: TaskFilter;
  /** свой фильтр по задачам у отдельных колонок (id этапа → фильтр) */
  columnFilters?: Readonly<Record<string, ColumnTaskFilter>>;
  /** доска цеха: на карточке — что заказал клиент */
  showOrder?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  // «Выбрать» (руководитель): нажатие отмечает карточку, перетаскивание выключено
  const bulk = useBulkSelect();
  const selecting = bulk?.selecting ?? false;
  const [columns, setColumns] = useState(initial);
  const [prevInitial, setPrevInitial] = useState(initial);
  const [query, setQuery] = useState(initialQuery);
  // на доске видны не все сделки — поиск уходит на сервер (с паузой, пока человек печатает)
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function search(value: string) {
    setQuery(value);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      const params = new URLSearchParams(listQuery);
      if (value.trim()) params.set("q", value.trim());
      const qs = params.toString();
      router.replace(qs ? `/deals?${qs}` : "/deals", { scroll: false });
    }, 400);
  }
  // карточки, догруженные кнопкой «Показать ещё»: после обновления доски с сервера они остаются в своих колонках
  const [loadedMore, setLoadedMore] = useState<ReadonlySet<string>>(() => new Set());
  const [loadingStage, setLoadingStage] = useState<string | null>(null);
  // свежие данные с сервера (после router.refresh) заменяют локальное состояние
  if (initial !== prevInitial) {
    setPrevInitial(initial);
    const fresh = new Set(initial.flatMap((c) => c.cards.map((x) => x.id)));
    setColumns(
      initial.map((col) => {
        const old = columns.find((c) => c.stage.id === col.stage.id);
        const extra = (old?.cards ?? []).filter((c) => loadedMore.has(c.id) && !fresh.has(c.id));
        return extra.length ? { ...col, cards: [...col.cards, ...extra], truncated: old?.truncated ?? col.truncated } : col;
      }),
    );
  }

  async function loadMore(stageId: string) {
    const col = columns.find((c) => c.stage.id === stageId);
    if (!col || loadingStage) return;
    setLoadingStage(stageId);
    try {
      const params = new URLSearchParams(listQuery);
      const sp = new URLSearchParams({ stage: stageId, offset: String(col.cards.length), owner: params.get("owner") ?? "all" });
      // отбор руководителя (ответственный, когда поступила) — тот же, что у доски
      for (const k of ["emp", "p", "from", "to"]) {
        const v = params.get(k);
        if (v) sp.set(k, v);
      }
      if (query.trim()) sp.set("q", query.trim());
      const task = col.stage.kind === "open" ? effectiveTaskFilter(taskFilter, columnFilters[stageId]) : undefined;
      if (task) sp.set("task", task);
      const res = await fetch(`/api/deals/board?${sp.toString()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { cards: BoardCardDTO[]; hasMore: boolean };
      setLoadedMore((prev) => new Set([...prev, ...data.cards.map((c) => c.id)]));
      setColumns((cols) =>
        cols.map((c) => {
          if (c.stage.id !== stageId) return c;
          const have = new Set(c.cards.map((x) => x.id));
          return { ...c, cards: [...c.cards, ...data.cards.filter((x) => !have.has(x.id))], truncated: data.hasMore };
        }),
      );
    } catch {
      toast.show("Не удалось загрузить сделки — попробуйте ещё раз", "error");
    } finally {
      setLoadingStage(null);
    }
  }
  const [pendingLost, setPendingLost] = useState<PendingMove>(null);
  // перенос в «Коммерческое отправлено» ждёт суммы КП
  const [pendingOffer, setPendingOffer] = useState<PendingMove>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const [isPending, startTransition] = useTransition();

  const stageById = new Map(columns.map((c) => [c.stage.id, c.stage]));

  function placeCard(card: BoardCardDTO, toStageId: string) {
    setColumns((cols) =>
      cols.map((col) => {
        const without = col.cards.filter((c) => c.id !== card.id);
        return col.stage.id === toStageId ? { ...col, cards: [{ ...card, stageId: toStageId }, ...without] } : { ...col, cards: without };
      }),
    );
  }

  function commitMove(card: BoardCardDTO, fromStageId: string, toStageId: string, extra?: { lost?: { reasonId: string; comment: string }; offerAmount?: string }) {
    const lost = extra?.lost;
    const offerAmount = extra?.offerAmount;
    placeCard(offerAmount ? { ...card, offerAmount } : card, toStageId); // сразу двигаем, при ошибке вернём
    startTransition(async () => {
      const result = await moveDealStageAction({
        dealId: card.id,
        toStageId,
        version: card.version,
        ...(lost ? { lostReasonId: lost.reasonId, lostComment: lost.comment || undefined } : {}),
        ...(offerAmount ? { offerAmount } : {}),
      });
      if (!result.ok) {
        placeCard(card, fromStageId);
        toast.show(result.message, "error");
        return;
      }
      setColumns((cols) =>
        cols.map((col) => ({ ...col, cards: col.cards.map((c) => (c.id === card.id ? { ...c, version: result.data.version } : c)) })),
      );
      router.refresh();
    });
  }

  const { overStage, onPointerDown, justDragged } = useBoardDrag((dealId, toStageId) => {
    const fromCol = columns.find((col) => col.cards.some((c) => c.id === dealId));
    const card = fromCol?.cards.find((c) => c.id === dealId);
    if (!fromCol || !card || fromCol.stage.id === toStageId) return;
    const target = stageById.get(toStageId);
    if (!target) return;
    if (target.kind === "lost") {
      setPendingLost({ card, fromStageId: fromCol.stage.id, toStageId });
      return;
    }
    if (target.code === OFFER_STAGE_CODE) {
      setPendingOffer({ card, fromStageId: fromCol.stage.id, toStageId });
      return;
    }
    commitMove(card, fromCol.stage.id, toStageId);
  });

  const q = query.trim();

  /** Свой фильтр колонки по задачам: меняет адрес страницы, доска перерисовывается с сервера. */
  function setColumnFilter(stageId: string, value: ColumnTaskFilter | null) {
    const params = new URLSearchParams(listQuery);
    const next: Record<string, ColumnTaskFilter> = { ...columnFilters };
    if (value) next[stageId] = value;
    else delete next[stageId];
    params.delete("cf");
    for (const c of serializeColumnFilters(next)) params.append("cf", c);
    if (q) params.set("q", q);
    const qs = params.toString();
    router.push(qs ? `/deals?${qs}` : "/deals", { scroll: false });
  }

  return (
    <>
      <div className="mb-3">
        <label htmlFor="board-filter" className="sr-only">
          Найти на доске
        </label>
        <input
          id="board-filter"
          type="search"
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder="Найти: имя, телефон, № сделки или договора"
          className="w-full max-w-sm rounded-pill border border-rule bg-raised px-4 py-2 text-sm placeholder:text-subtle focus:border-accent focus:outline-none"
          autoComplete="off"
        />
      </div>
      <BoardScrollbar boardRef={boardRef} watch={columns.length} />
      <div
        ref={boardRef}
        className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:snap-none lg:px-8"
      >
        {columns.map((col) => (
          <section
            key={col.stage.id}
            data-stage-id={col.stage.id}
            aria-label={col.stage.name}
            className={cn(
              "flex w-[85vw] max-w-[300px] shrink-0 snap-start flex-col rounded-lg bg-sunken sm:w-72",
              overStage === col.stage.id && "ring-2 ring-accent",
            )}
          >
            <header className="flex items-center gap-2 px-3 pb-2 pt-3">
              <StageDot colorKey={col.stage.colorKey} />
              <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{col.stage.name}</h2>
              {col.stage.kind === "open" ? (
                <ColumnFilterButton
                  stageName={col.stage.name}
                  value={columnFilters[col.stage.id]}
                  globalFilter={taskFilter}
                  onChange={(v) => setColumnFilter(col.stage.id, v)}
                />
              ) : null}
              <span className="text-xs font-semibold text-subtle">
                {col.total ?? `${col.cards.length}${col.truncated ? "+" : ""}`}
              </span>
            </header>
            {selecting && col.cards.some((c) => matches(c, q)) ? (
              <ColumnSelectAll ids={col.cards.filter((c) => matches(c, q)).map((c) => c.id)} truncated={col.truncated} />
            ) : null}
            {col.stage.kind === "open" && columnFilters[col.stage.id] ? (
              <div className="px-3 pb-2">
                <span className="inline-flex items-center gap-1.5 rounded-pill bg-accent-soft py-0.5 pl-2.5 pr-1 text-xs font-semibold text-accent">
                  {columnFilters[col.stage.id] === "all" ? "Все сделки" : TASK_FILTER_LABEL[columnFilters[col.stage.id] as TaskFilter]}
                  <button
                    type="button"
                    onClick={() => setColumnFilter(col.stage.id, null)}
                    className="inline-flex size-5 items-center justify-center rounded-pill hover:bg-raised"
                    aria-label={`Снять фильтр колонки «${col.stage.name}»`}
                    title="Снять фильтр колонки"
                  >
                    ✕
                  </button>
                </span>
              </div>
            ) : null}
            <ul className="flex min-h-24 flex-1 flex-col gap-2 px-2 pb-2">
              {col.cards.filter((c) => matches(c, q)).map((card) => {
                const picked = selecting && (bulk?.selected.has(card.id) ?? false);
                return (
                <li key={card.id}>
                  <article
                    onPointerDown={selecting ? undefined : (e) => onPointerDown(e, card.id)}
                    onClick={(e) => {
                      if (bulk && selecting) {
                        bulk.toggle(card.id);
                        return;
                      }
                      if (justDragged()) {
                        e.preventDefault();
                        return;
                      }
                      router.push(`/deals/${card.number}`);
                    }}
                    data-selected={picked ? "" : undefined}
                    className={cn(
                      "relative cursor-pointer select-none rounded-md border border-rule bg-raised p-3 shadow-xs transition-shadow hover:shadow-sm",
                      picked && "border-accent bg-accent-soft ring-2 ring-accent",
                    )}
                  >
                    {selecting ? (
                      <CheckMark on={picked} className="absolute right-2 top-2" />
                    ) : (
                      <span
                        data-drag-handle
                        aria-hidden="true"
                        title="Перетащить"
                        className="absolute right-1 top-1 flex size-8 touch-none items-center justify-center rounded-sm text-subtle lg:hidden"
                      >
                        ⠿
                      </span>
                    )}
                    <div className={cn("mb-1 flex items-center justify-between gap-2 pr-6", !selecting && "lg:pr-0")}>
                      {selecting ? (
                        <span className="text-xs font-semibold text-subtle">{formatDealNumber(card.number)}</span>
                      ) : (
                        <Link
                          href={`/deals/${card.number}`}
                          className="text-xs font-semibold text-subtle hover:text-accent"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {formatDealNumber(card.number)}
                        </Link>
                      )}
                      {card.ownerName ? (
                        <span className="flex min-w-0 items-center gap-1">
                          {card.shared ? (
                            <Badge tone="warning" title="Общая: её видят все менеджеры, пока кто-нибудь не возьмёт">
                              Общая
                            </Badge>
                          ) : null}
                          <span className="truncate text-xs text-subtle">{card.ownerName.split(" ")[0]}</span>
                        </span>
                      ) : card.status === "open" ? (
                        <Badge tone="accent">Новая</Badge>
                      ) : null}
                    </div>
                    <div className="line-clamp-2 text-sm font-semibold">{card.contactName || card.title || "Без имени"}</div>
                    {card.title && card.contactName ? <div className="mt-0.5 line-clamp-1 text-xs text-muted">{card.title}</div> : null}
                    {card.contractNumber ? <div className="mt-0.5 truncate text-xs font-semibold text-muted">Договор № {card.contractNumber}</div> : null}
                    {showOrder ? <OrderLine card={card} /> : null}
                    <LeadTime at={card.createdAt} className="mt-1 block text-xs text-subtle" />
                    {card.amount ? <div className="mt-1.5 text-sm font-semibold tracking-tight">{formatMoney(card.amount)}</div> : null}
                    {card.offerAmount && card.offerAmount !== card.amount ? (
                      <div className="mt-1 text-xs text-muted" title="Сумма коммерческого предложения">
                        КП: <span className="font-semibold tabular-nums text-ink">{formatMoney(card.offerAmount)}</span>
                      </div>
                    ) : null}
                    <div className="mt-2 flex flex-wrap gap-1">
                      {card.status === "open" ? <TaskSignalBadge nextTaskAt={card.nextTaskAt} openTasks={card.openTasks} /> : null}
                      <PaymentBadge amount={card.amount} netPaid={card.netPaid} requiredPrepayment={card.requiredPrepayment} />
                      {card.receiptsMissing ? (
                        <Badge tone="warning" title="К оплате не прикреплён чек — откройте сделку и прикрепите фото чека">
                          Нет чека
                        </Badge>
                      ) : null}
                      <MeasurementBadgeView
                        m={card.measurement ? { status: card.measurement.status, dueOn: card.measurement.dueOn, start: card.measurement.start } : null}
                      />
                    </div>
                  </article>
                </li>
                );
              })}
            </ul>
            {col.truncated ? (
              <button
                type="button"
                onClick={() => void loadMore(col.stage.id)}
                disabled={loadingStage !== null}
                className="mx-2 mb-2 inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-semibold text-accent hover:bg-raised disabled:opacity-60"
              >
                {loadingStage === col.stage.id ? <Spinner className="size-4" /> : null}
                Показать ещё{col.total !== null && col.total > col.cards.length ? ` · ${col.total - col.cards.length}` : ""}
              </button>
            ) : null}
          </section>
        ))}
      </div>

      <LostReasonDialog
        open={pendingLost !== null}
        reasons={lostReasons}
        pending={isPending}
        onCancel={() => setPendingLost(null)}
        onConfirm={(reasonId, comment) => {
          if (!pendingLost) return;
          commitMove(pendingLost.card, pendingLost.fromStageId, pendingLost.toStageId, { lost: { reasonId, comment } });
          setPendingLost(null);
        }}
      />
      <OfferAmountDialog
        open={pendingOffer !== null}
        initial={pendingOffer?.card.offerAmount ?? null}
        pending={isPending}
        onCancel={() => setPendingOffer(null)}
        onConfirm={(offerAmount) => {
          if (!pendingOffer) return;
          commitMove(pendingOffer.card, pendingOffer.fromStageId, pendingOffer.toStageId, { offerAmount });
          setPendingOffer(null);
        }}
      />
    </>
  );
}

/** «Выбрать все» в колонке: видимые карточки (с поиском — найденные). */
function ColumnSelectAll({ ids, truncated }: { ids: string[]; truncated: boolean }) {
  const bulk = useBulkSelect();
  if (!bulk) return null;
  const all = ids.every((id) => bulk.selected.has(id));
  return (
    <div className="flex items-center gap-2 px-3 pb-2">
      <button type="button" onClick={() => bulk.setMany(ids, !all)} className="text-xs font-semibold text-accent hover:underline">
        {all ? "Снять все" : `Выбрать все (${ids.length})`}
      </button>
      {truncated ? <span className="text-xs text-subtle">остальные — «Показать ещё»</span> : null}
    </div>
  );
}

/** Что заказал клиент (доска цеха): вписанное менеджером или сводка по бланку замера / пожеланиям. */
function OrderLine({ card }: { card: BoardCardDTO }) {
  const line = orderLine(card.orderSummary, card.orderDoors);
  if (!line) return null;
  const source = card.orderDoors?.src === "measurement" ? "по бланку замера" : "по пожеланиям клиента";
  return (
    <div
      className="mt-1.5 line-clamp-2 rounded-sm bg-accent-soft px-2 py-1 text-xs font-semibold text-accent"
      title={line.auto ? `Что заказал клиент — ${source}` : "Что заказал клиент"}
    >
      {line.text}
    </div>
  );
}

/**
 * Кнопка-воронка в шапке колонки: свой фильтр по задачам только для этой колонки.
 * Внутри — обычный выпадающий список (прозрачный поверх значка): на телефоне открывается системный выбор,
 * список не обрезается краями доски.
 */
function ColumnFilterButton({
  stageName,
  value,
  globalFilter,
  onChange,
}: {
  stageName: string;
  value: ColumnTaskFilter | undefined;
  globalFilter: TaskFilter | undefined;
  onChange: (v: ColumnTaskFilter | null) => void;
}) {
  return (
    <span
      className={cn(
        "relative inline-flex size-7 shrink-0 items-center justify-center rounded-sm hover:bg-raised has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus",
        value ? "text-accent" : "text-subtle hover:text-ink",
      )}
      title="Фильтр колонки по задачам"
    >
      <Icon name="filter" className="size-4" />
      <select
        aria-label={`Фильтр по задачам в колонке «${stageName}»`}
        value={value ?? ""}
        onChange={(e) => {
          const v = e.target.value;
          onChange(v === "all" ? "all" : (TASK_FILTERS.find((f) => f === v) ?? null));
        }}
        className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
      >
        <option value="">{globalFilter ? `Как на доске: ${TASK_FILTER_LABEL[globalFilter]}` : "Все сделки"}</option>
        {globalFilter ? <option value="all">Все сделки</option> : null}
        {TASK_FILTERS.map((f) => (
          <option key={f} value={f}>
            {TASK_FILTER_LABEL[f]}
          </option>
        ))}
      </select>
    </span>
  );
}
