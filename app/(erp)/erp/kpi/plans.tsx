"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { metricValue, percentLabel } from "@/components/erp/format";
import { planTone, ProgressBar } from "@/components/erp/progress";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  DOOR_KIND_LABEL,
  DOOR_KINDS,
  EMPLOYEE_METRICS,
  LEAD_METRICS,
  METRIC_HINT,
  METRIC_LABEL,
  metricAllowsDoorKind,
  metricIsMoney,
  monthLabel,
  planTitle,
  type DoorKind,
  type MonthKey,
  type PlanMetric,
  type RewardKind,
  type Tier,
} from "@/lib/domain/erp";
import { groupThousands, parseMoneyInput } from "@/lib/domain/money";
import { count, money } from "@/lib/reports/format";
import type { EmployeeOption, PlanProgress, TeamPlan } from "@/lib/server/dal/erp";
import { archivePlanAction, createPlanAction, updatePlanAction } from "./actions";

type TierDraft = { threshold: string; kind: RewardKind; value: string };

const emptyTier = (threshold = "100"): TierDraft => ({ threshold, kind: "fixed", value: "" });

/** Значение «Все менеджеры» в выборе сотрудника: общий план лидов, делится поровну. */
const TEAM = "team";

/**
 * Карточка плана: прогресс, цель, достигнутая ступень и бонус. editable — кнопки руководителя.
 * Доля общего плана (plan.shared) правится в карточке общего плана; здесь — «Свой план» (заменит долю).
 */
export function PlanCard({
  plan,
  pacePercent,
  editable = false,
  own,
}: {
  plan: PlanProgress;
  pacePercent: number;
  editable?: boolean;
  /** для «Свой план» у доли общего плана: сотрудник, месяц, список для формы */
  own?: { employeeId: string; month: MonthKey; employees: EmployeeOption[] };
}) {
  const [open, setOpen] = useState(false);
  const tone = planTone(plan.percent, pacePercent);
  const reached = plan.tiers.filter((t) => t.reached).at(-1);
  return (
    <div className="rounded-md border border-rule p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate font-semibold">{planTitle(plan.metric, plan.door_kind, plan.title)}</div>
          <div className="mt-0.5 text-sm text-muted">
            {metricValue(plan.metric, plan.achieved)} из {metricValue(plan.metric, plan.target)}
          </div>
          {plan.shared ? (
            <div className="mt-1">
              <Badge tone="accent" title="Общий план делится поровну между менеджерами, которые получают заявки">
                Доля общего плана {metricValue(plan.metric, plan.team_target ?? plan.target)}
              </Badge>
            </div>
          ) : null}
        </div>
        <div className={cn("shrink-0 font-display text-2xl font-semibold tabular-nums", tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : "text-ink")}>{percentLabel(plan.percent)}</div>
      </div>
      <ProgressBar percent={plan.percent} tone={tone} className="mt-3" label={planTitle(plan.metric, plan.door_kind, plan.title)} />
      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        {plan.tiers.length === 0 ? <span className="text-subtle">Без ступеней бонуса</span> : null}
        {plan.tiers.map((t) => (
          <Badge key={t.threshold_percent} tone={t.reached ? "success" : "neutral"} title={`Цель ${metricValue(plan.metric, t.target_value)}`}>
            {percentLabel(t.threshold_percent)} → {money(t.bonus)}
          </Badge>
        ))}
        {reached ? <span className="ml-auto font-semibold text-success">Бонус: {money(reached.bonus)}</span> : null}
      </div>
      {editable && plan.shared && own ? (
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)} title="Поставить сотруднику свою цель вместо доли общего плана">
            Свой план
          </Button>
          {open ? (
            <PlanDialog open onClose={() => setOpen(false)} mode="create" month={own.month} employees={own.employees} employeeId={own.employeeId} initialMetric={plan.metric} />
          ) : null}
        </div>
      ) : editable && !plan.shared ? (
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            Изменить
          </Button>
          <ArchiveButton id={plan.id} version={plan.version} />
          {open ? <PlanDialog open onClose={() => setOpen(false)} mode="edit" plan={plan} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function ArchiveButton({ id, version }: { id: string; version: number }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="ghost"
      loading={pending}
      onClick={() => {
        if (!window.confirm("Убрать этот план в архив?")) return;
        start(async () => {
          const r = await archivePlanAction({ id, version });
          if (!r.ok) return toast.show(r.message, "error");
          toast.show("План убран в архив", "success");
          router.refresh();
        });
      }}
    >
      В архив
    </Button>
  );
}

/** Кнопка «План»: новый план сотруднику (или выбрать сотрудника) на выбранный месяц. */
export function PlanDialogButton({ month, employees, employeeId, compact = false }: { month: MonthKey; employees: EmployeeOption[]; employeeId?: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size={compact ? "sm" : "md"} variant={compact ? "secondary" : "primary"} onClick={() => setOpen(true)}>
        {compact ? "+ План" : "+ Новый план"}
      </Button>
      {open ? <PlanDialog open onClose={() => setOpen(false)} mode="create" month={month} employees={employees} employeeId={employeeId ?? null} /> : null}
    </>
  );
}

/**
 * Общие планы лидов на месяц: цель на всех, итог по компании и доля каждого менеджера (поровну; свой план — вместо доли,
 * остаток делится между остальными). Ступени бонуса общего плана действуют для каждой доли.
 */
export function TeamPlansCard({ month, plans, employees, pacePercent }: { month: MonthKey; plans: TeamPlan[]; employees: EmployeeOption[]; pacePercent: number }) {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<TeamPlan | null>(null);
  const free = LEAD_METRICS.filter((m) => !plans.some((p) => p.metric === m));
  return (
    <Card>
      <CardHeader
        eyebrow="Лиды"
        title={`Общий план на ${monthLabel(month).toLowerCase()}`}
        actions={
          free.length ? (
            <Button size="sm" variant="secondary" onClick={() => setCreating(true)}>
              + Общий план
            </Button>
          ) : null
        }
      />
      <div className="space-y-4 p-5">
        {plans.length === 0 ? (
          <p className="text-sm text-muted">
            Общего плана лидов нет. Поставьте цель на всех — например, 500 лидов в месяц: она разделится поровну между менеджерами, которые получают
            заявки. Кому нужно — поставьте свой план, остаток разделится между остальными.
          </p>
        ) : null}
        {plans.map((p) => {
          const tone = planTone(p.percent, pacePercent);
          return (
            <div key={p.id} className="rounded-md border border-rule p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{planTitle(p.metric, null, p.title)}</div>
                  <div className="mt-0.5 text-sm text-muted">
                    Вся компания: {metricValue(p.metric, p.achieved)} из {metricValue(p.metric, p.target)}
                  </div>
                </div>
                <div className={cn("shrink-0 font-display text-2xl font-semibold tabular-nums", tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : "text-ink")}>
                  {percentLabel(p.percent)}
                </div>
              </div>
              <ProgressBar percent={p.percent} tone={tone} className="mt-3" label={planTitle(p.metric, null, p.title)} />
              <div className="mt-3 flex flex-wrap gap-2 text-sm">
                {p.members.length === 0 ? <span className="text-warning">Никто не получает заявки — делить не на кого («Команда» → «Получает новые заявки»).</span> : null}
                {p.members.map((m) => (
                  <Badge key={m.id} tone={m.own ? "warning" : "neutral"} title={m.own ? "Свой план вместо доли" : "Доля общего плана"}>
                    {m.name}: {m.target === null ? "—" : metricValue(p.metric, m.target)}
                    {m.own ? " (свой)" : ""}
                    {m.active === false ? " (отключён)" : ""}
                  </Badge>
                ))}
              </div>
              <div className="mt-3 flex gap-2">
                <Button size="sm" variant="secondary" onClick={() => setEditing(p)}>
                  Изменить
                </Button>
                <ArchiveButton id={p.id} version={p.version} />
              </div>
            </div>
          );
        })}
      </div>
      {creating ? <PlanDialog open onClose={() => setCreating(false)} mode="create" month={month} employees={employees} employeeId={TEAM} initialMetric={free[0]} /> : null}
      {editing ? (
        <PlanDialog
          open
          onClose={() => setEditing(null)}
          mode="edit"
          plan={{ id: editing.id, version: editing.version, target: editing.target, title: editing.title, tiers: editing.tiers.map((t) => ({ ...t, target_value: 0, bonus: 0, reached: false })), metric: editing.metric, door_kind: null }}
        />
      ) : null}
    </Card>
  );
}

/** План цеха: один на месяц, показатель — изготовленные двери. */
export function WorkshopPlanCard({ month, plan, produced, pacePercent }: { month: MonthKey; plan: { id: string; target: number; title: string | null; version: number; percent: number } | null; produced: number; pacePercent: number }) {
  const [open, setOpen] = useState(false);
  const tone = plan ? planTone(plan.percent, pacePercent) : "accent";
  return (
    <Card>
      <CardHeader
        eyebrow="Цех"
        title={`План цеха на ${monthLabel(month).toLowerCase()}`}
        actions={
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            {plan ? "Изменить" : "+ План цеха"}
          </Button>
        }
      />
      <div className="p-5">
        {plan ? (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-sm text-muted">
                Изготовлено {count(produced)} из {count(plan.target)} дверей
              </span>
              <span className={cn("font-display text-2xl font-semibold tabular-nums", tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : "text-ink")}>{percentLabel(plan.percent)}</span>
            </div>
            <ProgressBar percent={plan.percent} tone={tone} className="mt-3" label="План цеха" />
          </>
        ) : (
          <p className="text-sm text-muted">Плана по дверям на этот месяц нет. Изготовлено пока {count(produced)}.</p>
        )}
      </div>
      {open && plan ? (
        <PlanDialog open onClose={() => setOpen(false)} mode="edit" workshop plan={{ id: plan.id, version: plan.version, target: plan.target, title: plan.title, tiers: [], metric: "doors_produced", door_kind: null }} />
      ) : null}
      {open && !plan ? <PlanDialog open onClose={() => setOpen(false)} mode="create" month={month} employees={[]} employeeId={null} workshop /> : null}
    </Card>
  );
}

type PlanDialogProps =
  | { open: boolean; onClose: () => void; mode: "create"; month: MonthKey; employees: EmployeeOption[]; employeeId: string | null; workshop?: boolean; plan?: undefined; initialMetric?: PlanMetric }
  | { open: boolean; onClose: () => void; mode: "edit"; plan: Pick<PlanProgress, "id" | "version" | "target" | "title" | "tiers" | "metric" | "door_kind">; month?: MonthKey; employees?: EmployeeOption[]; employeeId?: null; workshop?: boolean };

/** Форма плана: сотрудник, показатель, вид дверей, цель и ступени бонуса. */
export function PlanDialog(props: PlanDialogProps) {
  const { open, onClose, mode } = props;
  const uid = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const workshop = props.workshop === true || (mode === "edit" && props.plan.metric === "doors_produced");
  const [employeeId, setEmployeeId] = useState<string>(mode === "create" ? (props.employeeId ?? props.employees[0]?.id ?? "") : "");
  const [metric, setMetric] = useState<PlanMetric>(mode === "edit" ? props.plan.metric : workshop ? "doors_produced" : (props.initialMetric ?? "revenue_won"));
  const team = mode === "create" && employeeId === TEAM;
  const metrics = team ? LEAD_METRICS : EMPLOYEE_METRICS;
  const [doorKind, setDoorKind] = useState<DoorKind | "">(mode === "edit" ? (props.plan.door_kind ?? "") : "");
  const [target, setTarget] = useState(mode === "edit" ? String(props.plan.target) : "");
  const [title, setTitle] = useState(mode === "edit" ? (props.plan.title ?? "") : "");
  const [tiers, setTiers] = useState<TierDraft[]>(
    mode === "edit" ? props.plan.tiers.map((t) => ({ threshold: String(t.threshold_percent), kind: t.reward_kind, value: String(t.reward_value) })) : workshop ? [] : [emptyTier()],
  );
  const isMoney = metricIsMoney(metric);
  // ошибки отдельных ступеней приходят как tiers.0.reward_value — показываем первую под списком
  const tiersError = Object.entries(errors).find(([k]) => k === "tiers" || k.startsWith("tiers."))?.[1]?.[0];

  const parsedTiers = (): Tier[] =>
    tiers.map((t) => ({ threshold_percent: Number(t.threshold.replace(",", ".")), reward_kind: t.kind, reward_value: Number(parseMoneyInput(t.value) || "0") }));

  const submit = () => {
    setErrors({});
    start(async () => {
      const common = { target: isMoney ? parseMoneyInput(target) : target, title: title || null, tiers: parsedTiers() };
      const r =
        mode === "edit"
          ? await updatePlanAction({ id: props.plan.id, version: props.plan.version, ...common })
          : await createPlanAction({
              scope: workshop ? "workshop" : team ? "sales_team" : "employee",
              employeeId: workshop || team ? null : employeeId,
              month: props.month,
              metric,
              doorKind: metricAllowsDoorKind(metric) && doorKind ? doorKind : null,
              ...common,
            });
      if (!r.ok) {
        setErrors(r.fieldErrors ?? {});
        toast.show(r.error === "conflict" ? "Такой план на этот месяц уже есть." : r.message, "error");
        return;
      }
      toast.show(mode === "edit" ? "План сохранён" : "План создан", "success");
      onClose();
      router.refresh();
    });
  };

  return (
    <Dialog open={open} onClose={onClose} title={mode === "edit" ? "Изменить план" : workshop ? "План цеха" : "Новый план"} className="sm:max-w-lg">
      <form
        noValidate
        className="p-5"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {mode === "create" && !workshop ? (
          <Field label="Сотрудник" htmlFor={`${uid}-emp`} error={errors.employeeId?.[0]}>
            <Select
              id={`${uid}-emp`}
              value={employeeId}
              onChange={(e) => {
                setEmployeeId(e.target.value);
                // общий план — только по лидам
                if (e.target.value === TEAM && !LEAD_METRICS.includes(metric)) setMetric(LEAD_METRICS[0]!);
              }}
            >
              <option value={TEAM}>Все менеджеры — общий план лидов</option>
              {props.employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {mode === "create" && !workshop ? (
          <Field label="Показатель" htmlFor={`${uid}-metric`} hint={METRIC_HINT[metric]} error={errors.metric?.[0]}>
            <Select
              id={`${uid}-metric`}
              value={metric}
              onChange={(e) => {
                setMetric(e.target.value as PlanMetric);
                setDoorKind("");
              }}
            >
              {metrics.map((m) => (
                <option key={m} value={m}>
                  {METRIC_LABEL[m]}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <p className="mb-4 text-sm text-muted">
            {METRIC_LABEL[metric]}
            {mode === "edit" && props.plan.door_kind ? ` · ${DOOR_KIND_LABEL[props.plan.door_kind]}` : ""}
            {mode === "create" ? ` — ${METRIC_HINT[metric]}` : ""}
          </p>
        )}
        {mode === "create" && metricAllowsDoorKind(metric) ? (
          <Field label="Вид дверей" htmlFor={`${uid}-kind`} hint="Пусто — все двери" error={errors.doorKind?.[0]}>
            <Select id={`${uid}-kind`} value={doorKind} onChange={(e) => setDoorKind(e.target.value as DoorKind | "")}>
              <option value="">Все двери</option>
              {DOOR_KINDS.map((k) => (
                <option key={k} value={k}>
                  {DOOR_KIND_LABEL[k]}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field
          label={isMoney ? "Цель, ₸" : "Цель, шт"}
          htmlFor={`${uid}-target`}
          error={errors.target?.[0]}
          hint={team ? "На всех менеджеров — разделится поровну между теми, кто получает заявки" : undefined}
        >
          <Input
            id={`${uid}-target`}
            inputMode={isMoney ? "decimal" : "numeric"}
            value={isMoney ? groupThousands(target) : target}
            onChange={(e) => setTarget(isMoney ? parseMoneyInput(e.target.value) : e.target.value.replace(/[^\d]/g, "").slice(0, 7))}
            placeholder={isMoney ? "5 000 000" : "20"}
          />
        </Field>
        <Field label="Название (необязательно)" htmlFor={`${uid}-title`} error={errors.title?.[0]}>
          <Input id={`${uid}-title`} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Например: Ноябрьский рывок" />
        </Field>

        {!workshop ? (
          <div className="mb-4">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Ступени бонуса</span>
              <button type="button" className="text-sm font-medium text-accent hover:underline" onClick={() => setTiers((t) => [...t, emptyTier(t.length ? String((Number(t[t.length - 1]!.threshold.replace(",", ".")) || 0) + 20) : "100")])} disabled={tiers.length >= 10}>
                + ступень
              </button>
            </div>
            <p className="mb-2 text-sm text-subtle">Бонус — за самую высокую достигнутую ступень. Процент считается от суммы успешных сделок сотрудника за месяц.</p>
            {tiers.length === 0 ? <p className="text-sm text-muted">Без ступеней: план только для контроля, без бонуса.</p> : null}
            <div className="space-y-2">
              {tiers.map((t, i) => (
                <div key={i} className="grid grid-cols-[72px_1fr_1fr_auto] items-center gap-2">
                  <Input aria-label="Порог, %" inputMode="decimal" value={t.threshold} onChange={(e) => setTiers((all) => all.map((x, j) => (j === i ? { ...x, threshold: e.target.value.replace(/[^\d.,]/g, "") } : x)))} className="px-2 text-center" />
                  <Select aria-label="Вид награды" value={t.kind} onChange={(e) => setTiers((all) => all.map((x, j) => (j === i ? { ...x, kind: e.target.value as RewardKind } : x)))} className="px-2">
                    <option value="fixed">₸ фикс.</option>
                    <option value="percent">% от сделок</option>
                  </Select>
                  <Input
                    aria-label={t.kind === "fixed" ? "Сумма, ₸" : "Процент"}
                    inputMode="decimal"
                    value={t.kind === "fixed" ? groupThousands(t.value) : t.value}
                    onChange={(e) => setTiers((all) => all.map((x, j) => (j === i ? { ...x, value: t.kind === "fixed" ? parseMoneyInput(e.target.value) : e.target.value.replace(/[^\d.,]/g, "") } : x)))}
                    placeholder={t.kind === "fixed" ? "50 000" : "5"}
                    className="px-2"
                  />
                  <button type="button" className="text-sm text-muted hover:text-danger" aria-label="Убрать ступень" onClick={() => setTiers((all) => all.filter((_, j) => j !== i))}>
                    ✕
                  </button>
                </div>
              ))}
            </div>
            {tiersError ? <p className="mt-1.5 text-sm text-danger">{tiersError}</p> : null}
          </div>
        ) : null}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={pending}>
            {mode === "edit" ? "Сохранить" : "Создать план"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
