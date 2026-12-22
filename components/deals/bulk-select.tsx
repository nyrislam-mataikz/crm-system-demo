"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useMemo, useState, useTransition, type ReactNode } from "react";
import { bulkAddTaskAction, bulkMoveStageAction, bulkReassignAction, type BulkFailure } from "@/app/(crm)/deals/actions";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { addDays, bizToday, plural } from "@/lib/domain/dates";
import { BULK_MAX } from "@/lib/validation/deals";
import type { LostReasonOption } from "./lost-reason-dialog";

/**
 * «Выбрать» в «Сделках» (руководитель): отметить несколько сделок на доске или в списке и разом сменить ответственного
 * (больничный, уход), перенести на этап (в том числе в «Отказ») или поставить задачу.
 */

type BulkCtx = {
  selecting: boolean;
  selected: ReadonlySet<string>;
  start: () => void;
  toggle: (id: string) => void;
  /** отметить или снять сразу несколько (колонка доски, страница списка) */
  setMany: (ids: readonly string[], on: boolean) => void;
};

const Ctx = createContext<BulkCtx | null>(null);

/** null — режим выбора недоступен (менеджер). */
export function useBulkSelect(): BulkCtx | null {
  return useContext(Ctx);
}

export type BulkOwner = { id: string; name: string };
export type BulkStage = { id: string; name: string; kind: "open" | "won" | "lost"; pipelineName: string };

const dealsWord = (n: number) => plural(n, "сделка", "сделки", "сделок");

export function BulkSelectProvider({
  children,
  owners,
  stages,
  lostReasons,
}: {
  children: ReactNode;
  /** кому можно передать: активные руководители и менеджеры */
  owners: BulkOwner[];
  stages: BulkStage[];
  lostReasons: LostReasonOption[];
}) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const setMany = useCallback((ids: readonly string[], on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);
  const start = useCallback(() => setSelecting(true), []);
  const stop = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);

  const value = useMemo(() => ({ selecting, selected, start, toggle, setMany }), [selecting, selected, start, toggle, setMany]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {selecting ? (
        <BulkActionBar selected={[...selected]} onClear={() => setSelected(new Set())} onDone={stop} owners={owners} stages={stages} lostReasons={lostReasons} />
      ) : null}
    </Ctx.Provider>
  );
}

/** Кнопка «Выбрать» рядом с фильтрами. */
export function BulkSelectToggle() {
  const bulk = useBulkSelect();
  if (!bulk || bulk.selecting) return null;
  return (
    <button
      type="button"
      onClick={bulk.start}
      className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border border-rule px-3.5 py-1.5 text-sm font-medium text-muted transition-colors hover:border-accent hover:text-accent"
      title="Отметить несколько сделок и сменить ответственного, этап или поставить задачу"
    >
      <CheckMark on={false} />
      Выбрать
    </button>
  );
}

/** Кружок-галочка выбора. */
export function CheckMark({ on, className }: { on: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded-pill border-2 text-[11px] font-bold leading-none",
        on ? "border-accent bg-accent text-ink-inverse" : "border-rule-strong bg-raised text-transparent",
        className,
      )}
    >
      ✓
    </span>
  );
}

/** Строка списка: обычная ссылка на сделку, в режиме выбора — отметка. */
export function SelectableRow({ id, href, className, children }: { id: string; href: string; className?: string; children: ReactNode }) {
  const bulk = useBulkSelect();
  if (!bulk?.selecting) {
    return (
      <Link href={href} className={className}>
        {children}
      </Link>
    );
  }
  const on = bulk.selected.has(id);
  return (
    <button type="button" onClick={() => bulk.toggle(id)} aria-pressed={on} className={cn(className, "w-full text-left", on && "bg-accent-soft hover:bg-accent-soft")}>
      <CheckMark on={on} className="max-sm:mb-1" />
      {children}
    </button>
  );
}

/** «Выбрать все» для набора сделок (страница списка). */
export function SelectAllButton({ ids, label = "Выбрать все на странице" }: { ids: readonly string[]; label?: string }) {
  const bulk = useBulkSelect();
  if (!bulk?.selecting || ids.length === 0) return null;
  const all = ids.every((id) => bulk.selected.has(id));
  return (
    <button type="button" onClick={() => bulk.setMany(ids, !all)} className="text-sm font-semibold text-accent hover:underline">
      {all ? "Снять все на странице" : label}
    </button>
  );
}

type Mode = "owner" | "stage" | "task" | null;
type Result = { title: string; failed: BulkFailure[] } | null;

function BulkActionBar({
  selected,
  onClear,
  onDone,
  owners,
  stages,
  lostReasons,
}: {
  selected: string[];
  onClear: () => void;
  onDone: () => void;
  owners: BulkOwner[];
  stages: BulkStage[];
  lostReasons: LostReasonOption[];
}) {
  const [mode, setMode] = useState<Mode>(null);
  const [result, setResult] = useState<Result>(null);
  const n = selected.length;
  const tooMany = n > BULK_MAX;

  /** После действия: выбор снят, доска обновлена; непрошедшие сделки — списком. */
  function finished(title: string, failed: BulkFailure[]) {
    setMode(null);
    onClear();
    if (failed.length) setResult({ title, failed });
  }

  return (
    <>
      {/* на телефоне — над нижним меню */}
      <div className="sticky bottom-[61px] z-30 mt-4 lg:bottom-4" role="region" aria-label="Действия с выбранными сделками">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-rule bg-raised px-4 py-3 shadow-lg">
          <span className="mr-auto text-sm font-semibold" aria-live="polite">
            {n ? `Выбрано: ${n}` : "Нажимайте на сделки, чтобы выбрать"}
            {tooMany ? <span className="ml-2 font-normal text-danger">не больше {BULK_MAX} за раз</span> : null}
          </span>
          <Button size="sm" variant="secondary" disabled={!n || tooMany} onClick={() => setMode("owner")}>
            Ответственный
          </Button>
          <Button size="sm" variant="secondary" disabled={!n || tooMany} onClick={() => setMode("stage")}>
            Этап
          </Button>
          <Button size="sm" variant="secondary" disabled={!n || tooMany} onClick={() => setMode("task")}>
            Задача
          </Button>
          {n ? (
            <Button size="sm" variant="ghost" onClick={onClear}>
              Снять выбор
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={onDone}>
            Готово
          </Button>
        </div>
      </div>

      <OwnerDialog open={mode === "owner"} ids={selected} owners={owners} onClose={() => setMode(null)} onFinished={finished} />
      <StageDialog open={mode === "stage"} ids={selected} stages={stages} lostReasons={lostReasons} onClose={() => setMode(null)} onFinished={finished} />
      <TaskDialog open={mode === "task"} ids={selected} owners={owners} onClose={() => setMode(null)} onFinished={finished} />

      <Dialog open={result !== null} onClose={() => setResult(null)} title={result?.title ?? ""}>
        <p className="mb-3 text-sm text-muted">Эти сделки не изменились:</p>
        <ul className="mb-4 max-h-72 divide-y divide-rule overflow-y-auto rounded-md border border-rule text-sm">
          {result?.failed.map((f) => (
            <li key={f.number} className="flex gap-3 px-3 py-2">
              <Link href={`/deals/${f.number}`} target="_blank" className="shrink-0 font-semibold text-accent hover:underline">
                {formatDealNumber(f.number)}
              </Link>
              <span className="text-muted">{f.message}</span>
            </li>
          ))}
        </ul>
        <Button variant="secondary" className="w-full" onClick={() => setResult(null)}>
          Понятно
        </Button>
      </Dialog>
    </>
  );
}

type DialogProps = { open: boolean; ids: string[]; onClose: () => void; onFinished: (title: string, failed: BulkFailure[]) => void };

function useBulkRun() {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return {
    pending,
    error,
    setError,
    toast,
    run: (fn: () => Promise<void>) => {
      setError(null);
      startTransition(async () => {
        await fn();
        router.refresh();
      });
    },
  };
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p className="mb-3 text-sm text-danger" role="alert">
      {error}
    </p>
  ) : null;
}

function OwnerDialog({ open, ids, owners, onClose, onFinished }: DialogProps & { owners: BulkOwner[] }) {
  const [ownerId, setOwnerId] = useState("");
  const { pending, error, setError, run, toast } = useBulkRun();
  return (
    <Dialog open={open} onClose={onClose} title="Сменить ответственного">
      <p className="mb-4 text-sm text-muted">
        {ids.length} {dealsWord(ids.length)} перейдут выбранному сотруднику вместе с открытыми задачами. Оплаты и успешные сделки, что уже были,
        останутся за прежним ответственным.
      </p>
      <Field label="Новый ответственный" htmlFor="bulk-owner">
        <Select id="bulk-owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)} required>
          <option value="" disabled>
            Выберите сотрудника
          </option>
          {owners.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      </Field>
      <ErrorLine error={error} />
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={onClose}>
          Отмена
        </Button>
        <Button
          className="flex-1"
          disabled={!ownerId}
          loading={pending}
          onClick={() =>
            run(async () => {
              const r = await bulkReassignAction({ dealIds: ids, ownerId });
              if (!r.ok) return setError(r.message);
              toast.show(`Передано: ${r.data.count}${r.data.skipped ? ` · уже были у него: ${r.data.skipped}` : ""}`, "success");
              setOwnerId("");
              onFinished("Ответственный", []);
            })
          }
        >
          Передать
        </Button>
      </div>
    </Dialog>
  );
}

function StageDialog({ open, ids, stages, lostReasons, onClose, onFinished }: DialogProps & { stages: BulkStage[]; lostReasons: LostReasonOption[] }) {
  const [stageId, setStageId] = useState("");
  const [reasonId, setReasonId] = useState("");
  const [comment, setComment] = useState("");
  const { pending, error, setError, run, toast } = useBulkRun();
  const lost = stages.find((s) => s.id === stageId)?.kind === "lost";
  const groups = [...new Set(stages.map((s) => s.pipelineName))];
  return (
    <Dialog open={open} onClose={onClose} title="Перенести на этап">
      <p className="mb-4 text-sm text-muted">
        {ids.length} {dealsWord(ids.length)}. Проверки этапов — как при переносе одной сделки: если сделку на этот этап поставить нельзя, она останется
        на месте, а CRM покажет почему.
      </p>
      <Field label="Этап" htmlFor="bulk-stage">
        <Select id="bulk-stage" value={stageId} onChange={(e) => setStageId(e.target.value)} required>
          <option value="" disabled>
            Выберите этап
          </option>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {stages
                .filter((s) => s.pipelineName === g)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </optgroup>
          ))}
        </Select>
      </Field>
      {lost ? (
        <>
          <Field label="Причина отказа" htmlFor="bulk-lost-reason">
            <Select id="bulk-lost-reason" value={reasonId} onChange={(e) => setReasonId(e.target.value)} required>
              <option value="" disabled>
                Выберите причину
              </option>
              {lostReasons.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Комментарий (необязательно)" htmlFor="bulk-lost-comment">
            <Textarea id="bulk-lost-comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} rows={2} />
          </Field>
        </>
      ) : null}
      <ErrorLine error={error} />
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={onClose}>
          Отмена
        </Button>
        <Button
          className="flex-1"
          variant={lost ? "danger" : "primary"}
          disabled={!stageId || (lost && !reasonId)}
          loading={pending}
          onClick={() =>
            run(async () => {
              const r = await bulkMoveStageAction({ dealIds: ids, toStageId: stageId, ...(lost ? { lostReasonId: reasonId, lostComment: comment.trim() || undefined } : {}) });
              if (!r.ok) return setError(r.message);
              const { moved, skipped, failed } = r.data;
              toast.show(
                `Перенесено: ${moved}${skipped ? ` · уже были на этапе: ${skipped}` : ""}${failed.length ? ` · не перенесено: ${failed.length}` : ""}`,
                failed.length ? "info" : "success",
              );
              setComment("");
              onFinished(`Не перенесено: ${failed.length}`, failed);
            })
          }
        >
          {lost ? "В отказ" : "Перенести"}
        </Button>
      </div>
    </Dialog>
  );
}

function TaskDialog({ open, ids, owners, onClose, onFinished }: DialogProps & { owners: BulkOwner[] }) {
  const [title, setTitle] = useState("");
  const [assignee, setAssignee] = useState("");
  const [dueDate, setDueDate] = useState(() => addDays(bizToday(), 1));
  const [dueTime, setDueTime] = useState("10:00");
  const { pending, error, setError, run, toast } = useBulkRun();
  return (
    <Dialog open={open} onClose={onClose} title="Поставить задачу">
      <p className="mb-4 text-sm text-muted">По задаче в каждой выбранной сделке: {ids.length}.</p>
      <Field label="Что сделать" htmlFor="bulk-task-title">
        <Input id="bulk-task-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Например: перезвонить, уточнить замер" required />
      </Field>
      <Field label="Кому" htmlFor="bulk-task-assignee">
        <Select id="bulk-task-assignee" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
          <option value="">Ответственному каждой сделки</option>
          {owners.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid grid-cols-[1fr_110px] gap-2">
        <Field label="Когда" htmlFor="bulk-task-date">
          <Input id="bulk-task-date" type="date" value={dueDate} min={bizToday()} onChange={(e) => setDueDate(e.target.value)} required />
        </Field>
        <Field label="Время" htmlFor="bulk-task-time">
          <Input id="bulk-task-time" type="time" value={dueTime} onChange={(e) => setDueTime(e.target.value)} required />
        </Field>
      </div>
      <ErrorLine error={error} />
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={onClose}>
          Отмена
        </Button>
        <Button
          className="flex-1"
          disabled={!title.trim() || !dueDate || !dueTime}
          loading={pending}
          onClick={() =>
            run(async () => {
              const r = await bulkAddTaskAction({ dealIds: ids, assigneeId: assignee || null, kind: "follow_up", title: title.trim(), dueDate, dueTime });
              if (!r.ok) return setError(r.fieldErrors?.title?.[0] ?? r.message);
              const { created, failed } = r.data;
              toast.show(`Задач поставлено: ${created}${failed.length ? ` · не поставлено: ${failed.length}` : ""}`, failed.length ? "info" : "success");
              setTitle("");
              onFinished(`Задача не поставлена: ${failed.length}`, failed);
            })
          }
        >
          Поставить
        </Button>
      </div>
    </Dialog>
  );
}
