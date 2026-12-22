import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { KanbanBoard } from "@/components/deals/kanban-board";
import { MeasurementBadgeView, PaymentBadge, SOURCE_LABEL, TaskSignalBadge } from "@/components/deals/bits";
import { NewDealDialog } from "@/components/deals/new-deal-dialog";
import { TaskDatesToggle } from "@/components/deals/task-dates-toggle";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { formatMoney } from "@/lib/domain/money";
import { formatPhone } from "@/lib/domain/phone";
import { seesMoney } from "@/lib/domain/policy";
import {
  parseColumnFilters,
  parseTaskFilter,
  serializeColumnFilters,
  TASK_FILTER_HINT,
  TASK_FILTER_LABEL,
  TASK_FILTERS,
  type ColumnTaskFilter,
  type TaskFilter,
} from "@/lib/domain/task-filter";
import { requireRole } from "@/lib/server/auth";
import { getBoard, getTaskFilterCounts, listDeals, type DealExtraFilter, type OwnerFilter } from "@/lib/server/dal/deals";
import { AdminDealFilter } from "@/components/deals/admin-deal-filter";
import { LeadTime } from "@/components/deals/lead-time";
import { resolvePeriod } from "@/lib/domain/periods";
import { sharedPoolOpen } from "@/lib/server/dal/shared-pool";
import { listDealOwners, listLostReasons, listPipelines, listStages } from "@/lib/server/dal/stages";
import { BulkSelectProvider, BulkSelectToggle, SelectAllButton, SelectableRow } from "@/components/deals/bulk-select";

export const metadata: Metadata = { title: "Сделки" };

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
const many = (v: string | string[] | undefined) => (typeof v === "string" ? [v] : (v ?? []));

/** Обёртка страницы: атрибут data-dates (галочка «Даты задач») управляет видом задач не на сегодня (кружок или дата). */
const ROOT_ID = "deals-root";

/** Точка у кнопки фильтра — как метка на карточке: просрочено — красная, сегодня — зелёная, позже — пустой кружок, нет задач — оранжевая. */
const TASK_FILTER_DOT: Partial<Record<TaskFilter, string>> = {
  overdue: "bg-overdue",
  today: "bg-success",
  tomorrow: "border-[1.5px] border-task-ring",
  none: "bg-task-none-dot",
};

function FilterLink({ href, active, children, title }: { href: string; active: boolean; children: React.ReactNode; title?: string }) {
  return (
    <Link
      href={href}
      title={title}
      aria-current={active ? "page" : undefined}
      className={cn(
        "shrink-0 whitespace-nowrap rounded-pill px-3.5 py-1.5 text-sm font-medium transition-colors",
        active ? "bg-inverse text-ink-inverse" : "text-muted hover:bg-sunken hover:text-ink",
      )}
    >
      {children}
    </Link>
  );
}

export default async function DealsPage({ searchParams }: { searchParams: SP }) {
  const user = await requireRole("admin", "manager");
  const sp = await searchParams;
  const view = one(sp.view) === "list" ? "list" : "board";
  const ownerRaw = one(sp.owner);
  const owner: OwnerFilter = ownerRaw === "mine" || ownerRaw === "unassigned" || ownerRaw === "shared" ? ownerRaw : "all";
  const status = (["open", "won", "lost", "all"] as const).find((s) => s === one(sp.status)) ?? "open";
  const page = Math.max(0, Number.parseInt(one(sp.page) ?? "0", 10) || 0);
  const [pipelines, pool] = await Promise.all([listPipelines(), sharedPoolOpen()]);
  const pipeline = pipelines.find((p) => p.code === one(sp.pipeline)) ?? pipelines.find((p) => p.isDefault) ?? pipelines[0];
  const pipelineCode = pipeline && !pipeline.isDefault ? (pipeline.code ?? undefined) : undefined;
  const q = (one(sp.q) ?? "").slice(0, 100);
  const stageId = /^[0-9a-f-]{36}$/.test(one(sp.stage) ?? "") ? one(sp.stage) : undefined;
  const task = parseTaskFilter(one(sp.task));
  const columnFilters = parseColumnFilters(many(sp.cf));
  const cf = serializeColumnFilters(columnFilters);
  const showDates = (await cookies()).get("task_dates")?.value === "on";
  // руководитель: когда поступила заявка и чьи сделки (менеджер и так видит только свои)
  const isAdmin = user.role === "admin";
  const periodRaw = isAdmin ? one(sp.p) : undefined;
  const period = periodRaw ? resolvePeriod({ p: periodRaw, from: one(sp.from), to: one(sp.to) }) : null;
  // отключённые — тоже: за ними могут остаться сделки, которые нужно найти и передать
  const owners = isAdmin ? await listDealOwners() : [];
  const staff = owners.map((s) => ({ id: s.id, name: s.active ? s.fullName : `${s.fullName} (отключён)` }));
  const employeeId = isAdmin ? (staff.find((s) => s.id === one(sp.emp))?.id ?? null) : null;
  const extra: DealExtraFilter | undefined = isAdmin ? { employeeId, from: period?.from ?? null, to: period?.to ?? null } : undefined;
  const extraParams: Record<string, string | undefined> = {
    p: period?.key,
    from: period?.key === "custom" ? period.fromDate : undefined,
    to: period?.key === "custom" ? period.toDate : undefined,
    emp: employeeId ?? undefined,
  };
  // параметры доски (без вида, страницы и поиска): для поиска, «Показать ещё» и фильтров колонок
  const boardParams = new URLSearchParams(
    Object.entries({ owner: owner === "all" ? "" : owner, pipeline: pipelineCode ?? "", task: task ?? "", ...extraParams }).filter((e): e is [string, string] => Boolean(e[1])),
  );
  for (const c of cf) boardParams.append("cf", c);
  const boardQuery = boardParams.toString();

  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged = { view, owner, status, pipeline: pipelineCode, stage: view === "list" ? stageId : undefined, task, ...extraParams, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v && !(k === "owner" && v === "all") && !(k === "view" && v === "board")) p.set(k, v);
    // фильтры колонок привязаны к этапам воронки: при смене воронки не тянем их за собой
    if (!("pipeline" in patch)) for (const c of cf) p.append("cf", c);
    const s = p.toString();
    return s ? `/deals?${s}` : "/deals";
  };

  const counts = await getTaskFilterCounts(user, { owner, pipelineId: view === "board" ? pipeline?.id : undefined, extra });

  const content = (
    <div id={ROOT_ID} data-dates={showDates ? "on" : "off"} className="group/dates">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">{view === "board" ? (pipeline?.name ?? "Продажи") : "Все воронки"}</div>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Сделки</h1>
        </div>
        <NewDealDialog showAmount={seesMoney(user)} />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-1">
        {view === "board" && pipelines.length > 1 ? (
          <>
            {pipelines.map((p) => (
              <FilterLink key={p.id} href={qs({ pipeline: p.isDefault ? undefined : (p.code ?? undefined), page: undefined })} active={p.id === pipeline?.id}>
                {p.name}
              </FilterLink>
            ))}
            <span className="mx-2 h-5 w-px bg-rule" aria-hidden="true" />
          </>
        ) : null}
        <FilterLink href={qs({ view: "board", page: undefined })} active={view === "board"}>
          Доска
        </FilterLink>
        <FilterLink href={qs({ view: "list", page: undefined })} active={view === "list"}>
          Список
        </FilterLink>
        {isAdmin ? (
          <>
            <span className="mx-2 h-5 w-px bg-rule" aria-hidden="true" />
            <BulkSelectToggle />
          </>
        ) : null}
        <span className="mx-2 h-5 w-px bg-rule" aria-hidden="true" />
        <FilterLink href={qs({ owner: "all", emp: undefined, page: undefined })} active={owner === "all" && !employeeId}>
          Все
        </FilterLink>
        <FilterLink href={qs({ owner: "mine", emp: undefined, page: undefined })} active={owner === "mine"}>
          Мои
        </FilterLink>
        <FilterLink href={qs({ owner: "unassigned", emp: undefined, page: undefined })} active={owner === "unassigned"}>
          Неразобранные
        </FilterLink>
        {pool || owner === "shared" ? (
          <FilterLink href={qs({ owner: "shared", page: undefined })} active={owner === "shared"} title="Сделки, что были до раздачи: их видят все менеджеры, пока кто-нибудь не возьмёт">
            Общие
          </FilterLink>
        ) : null}
      </div>

      {isAdmin ? <AdminDealFilter period={period ? { key: period.key, fromDate: period.fromDate, toDate: period.toDate } : null} employeeId={employeeId} staff={staff} /> : null}

      {/* на телефоне — одна строка с прокруткой вбок, чтобы фильтр не съедал экран */}
      <nav
        aria-label="Фильтр по задачам"
        className="-mx-4 mb-4 flex items-center gap-1 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0"
      >
        <span className="mr-1 shrink-0 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Задачи</span>
        <FilterLink href={qs({ task: undefined, page: undefined })} active={!task}>
          Все
        </FilterLink>
        {TASK_FILTERS.map((f) => (
          <FilterLink key={f} href={qs({ task: f, page: undefined })} active={task === f} title={TASK_FILTER_HINT[f]}>
            <span className="inline-flex items-center gap-1.5">
              {TASK_FILTER_DOT[f] ? <span className={cn("size-2 shrink-0 rounded-pill", TASK_FILTER_DOT[f])} aria-hidden="true" /> : null}
              {TASK_FILTER_LABEL[f]}
              <span className="tabular-nums opacity-60">{counts[f]}</span>
            </span>
          </FilterLink>
        ))}
        <span className="mx-2 h-5 w-px shrink-0 bg-rule" aria-hidden="true" />
        <TaskDatesToggle initial={showDates} rootId={ROOT_ID} />
      </nav>

      {view === "board" && pipeline ? (
        <BoardView
          owner={owner}
          pipelineId={pipeline.id}
          q={q}
          boardQuery={boardQuery}
          task={task}
          columnFilters={columnFilters}
          extra={extra}
          showOrder={pipeline.code === "workshop"}
        />
      ) : (
        <ListView owner={owner} status={status} page={page} qs={qs} stageId={stageId} task={task} extra={extra} />
      )}
    </div>
  );
  if (!isAdmin) return content;

  // «Выбрать» (руководитель): при смене отбора выбор начинается заново
  const [stages, reasons] = await Promise.all([listStages({ all: true }), listLostReasons()]);
  const pipelineName = new Map(pipelines.map((p) => [p.id, p.name]));
  const pipelineOrder = (id: string) => pipelines.findIndex((p) => p.id === id);
  const bulkStages = stages
    .filter((s) => pipelineName.has(s.pipelineId))
    .sort((a, b) => pipelineOrder(a.pipelineId) - pipelineOrder(b.pipelineId) || a.sort - b.sort)
    .map((s) => ({ id: s.id, name: s.name, kind: s.kind, pipelineName: pipelineName.get(s.pipelineId) ?? "" }));
  return (
    <BulkSelectProvider
      key={`${view}|${boardQuery}|${status}|${page}|${stageId ?? ""}`}
      owners={owners.filter((o) => o.active).map((o) => ({ id: o.id, name: o.fullName }))}
      stages={bulkStages}
      lostReasons={reasons}
    >
      {content}
    </BulkSelectProvider>
  );
}

async function BoardView({
  owner,
  pipelineId,
  q,
  boardQuery,
  task,
  columnFilters,
  extra,
  showOrder,
}: {
  owner: OwnerFilter;
  pipelineId: string;
  /** доска цеха: на карточках — что заказал клиент */
  showOrder: boolean;
  q: string;
  boardQuery: string;
  task: TaskFilter | undefined;
  columnFilters: Record<string, ColumnTaskFilter>;
  extra: DealExtraFilter | undefined;
}) {
  const user = await requireRole("admin", "manager");
  const [columns, reasons] = await Promise.all([getBoard(user, { owner, pipelineId, q, task, columns: columnFilters, extra }), listLostReasons()]);
  // при смене фильтров доска собирается заново: догруженные «Показать ещё» карточки старого отбора не остаются
  return (
    <KanbanBoard
      key={boardQuery}
      columns={columns}
      lostReasons={reasons}
      listQuery={boardQuery}
      initialQuery={q}
      taskFilter={task}
      columnFilters={columnFilters}
      showOrder={showOrder}
    />
  );
}

async function ListView({
  owner,
  status,
  page,
  qs,
  stageId,
  task,
  extra,
}: {
  owner: OwnerFilter;
  status: "open" | "won" | "lost" | "all";
  page: number;
  stageId?: string;
  task: TaskFilter | undefined;
  extra: DealExtraFilter | undefined;
  qs: (patch: Record<string, string | undefined>) => string;
}) {
  const user = await requireRole("admin", "manager");
  const [{ items, hasMore }, stages] = await Promise.all([listDeals(user, { owner, status, page, stageId, task, extra }), listStages({ includeArchived: true, all: true })]);
  const stageName = new Map(stages.map((s) => [s.id, s.name]));
  const stageFilter = stageId ? stageName.get(stageId) : undefined;

  return (
    <>
      <div className="mb-3 flex flex-wrap gap-1">
        {(
          [
            ["open", "В работе"],
            ["won", "Завершённые"],
            ["lost", "Отказы"],
            ["all", "Все"],
          ] as const
        ).map(([s, label]) => (
          <FilterLink key={s} href={qs({ status: s, page: undefined })} active={status === s}>
            {label}
          </FilterLink>
        ))}
        <span className="ml-auto self-center">
          <SelectAllButton ids={items.map((d) => d.id)} />
        </span>
        {stageFilter ? (
          <span className="ml-2 inline-flex items-center gap-2 rounded-pill bg-accent-soft px-3 py-1 text-sm text-accent">
            Этап: {stageFilter}
            <Link href={qs({ stage: undefined, page: undefined })} className="font-semibold hover:underline" aria-label="Показать все этапы">
              ✕
            </Link>
          </span>
        ) : null}
      </div>
      <Card>
        {items.length === 0 ? (
          <EmptyState title="Сделок нет" text="Измените фильтр или создайте новую сделку." />
        ) : (
          <ul className="divide-y divide-rule">
            {items.map((d) => (
              <li key={d.id}>
                <SelectableRow id={d.id} href={`/deals/${d.number}`} className="flex flex-col gap-1 px-5 py-3.5 hover:bg-sunken sm:flex-row sm:items-center sm:gap-4">
                  <span className="w-24 shrink-0 text-sm font-semibold text-subtle">{formatDealNumber(d.number)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{d.contactName || d.title || "Без имени"}</span>
                    <span className="block truncate text-sm text-muted">
                      {[stageName.get(d.stageId), d.contactPhone ? formatPhone(d.contactPhone) : null, SOURCE_LABEL[d.source]].filter(Boolean).join(" · ")}
                      {" · "}
                      <LeadTime at={d.createdAt} />
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5 sm:justify-end">
                    {d.amount ? <span className="text-sm font-semibold">{formatMoney(d.amount)}</span> : null}
                    {d.status === "open" ? <TaskSignalBadge nextTaskAt={d.nextTaskAt} openTasks={d.openTasks} /> : null}
                    <PaymentBadge amount={d.amount} netPaid={d.netPaid} requiredPrepayment={d.requiredPrepayment} />
                    {d.receiptsMissing ? <Badge tone="warning">Нет чека</Badge> : null}
                    <MeasurementBadgeView m={d.measurement ? { status: d.measurement.status, dueOn: d.measurement.dueOn, start: d.measurement.start } : null} />
                    {!d.ownerId && d.status === "open" ? <Badge tone="accent">Новая</Badge> : null}
                    {d.shared ? <Badge tone="warning">Общая</Badge> : null}
                  </span>
                </SelectableRow>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <div className="mt-4 flex justify-between">
        {page > 0 ? (
          <Link className={buttonClass("secondary", "sm")} href={qs({ page: String(page - 1) })}>
            ← Назад
          </Link>
        ) : (
          <span />
        )}
        {hasMore ? (
          <Link className={buttonClass("secondary", "sm")} href={qs({ page: String(page + 1) })}>
            Дальше →
          </Link>
        ) : null}
      </div>
    </>
  );
}
