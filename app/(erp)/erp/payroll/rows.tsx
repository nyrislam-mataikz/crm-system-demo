"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { dateRu } from "@/components/erp/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { bizToday, toBizParts } from "@/lib/domain/dates";
import { breakdownHref, COMMISSION_BASIS_LABEL, planTitle, type CommissionBasis, type MonthKey } from "@/lib/domain/erp";
import { groupThousands, parseMoneyInput } from "@/lib/domain/money";
import { money } from "@/lib/reports/format";
import type { PayrollRow } from "@/lib/server/dal/erp";
import { addAdvanceAction, closePayslipAction, reverseAdvanceAction, saveCompensationAction, voidPayslipAction } from "./actions";

function Row({ label, value, strong = false, tone }: { label: React.ReactNode; value: React.ReactNode; strong?: boolean; tone?: "success" | "danger" }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3 py-2", strong && "py-3")}>
      <dt className={cn("text-sm", strong ? "font-semibold text-ink" : "text-muted")}>{label}</dt>
      <dd className={cn("tabular-nums", strong ? "font-display text-xl font-semibold" : "font-semibold", tone === "success" && "text-success", tone === "danger" && "text-danger")}>{value}</dd>
    </div>
  );
}

/** Карточка сотрудника в зарплате: расчёт (или закрытый лист), оклад и процент, авансы месяца, действия. */
/** periodQuery — период месяца для ссылки «откуда сумма» (null — будущий месяц) */
export function PayrollRowCard({ row, month, canClose, periodQuery }: { row: PayrollRow; month: MonthKey; canClose: boolean; periodQuery: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [comp, setComp] = useState(false);
  const [adv, setAdv] = useState(false);
  const c = row.calc;
  const s = row.payslip;
  const closed = s !== null;

  const close = () => {
    if (!window.confirm(`Закрыть ${row.name}: к выплате ${money(c.total)}? После закрытия расчёт за месяц не меняется.`)) return;
    start(async () => {
      const r = await closePayslipAction({ employeeId: row.id, month });
      if (!r.ok) return toast.show(r.message, "error");
      toast.show("Месяц закрыт", "success");
      router.refresh();
    });
  };
  const unclose = () => {
    const reason = window.prompt("Причина аннулирования расчётного листа:");
    if (!reason) return;
    start(async () => {
      const r = await voidPayslipAction({ id: s!.id, reason });
      if (!r.ok) return toast.show(r.message, "error");
      toast.show("Лист аннулирован — месяц снова открыт", "success");
      router.refresh();
    });
  };

  return (
    <Card>
      <CardHeader
        eyebrow={row.team === "workshop" ? "Цех" : row.role === "admin" ? "Руководитель" : "Менеджер"}
        title={row.name}
        actions={
          <>
            {closed ? <Badge tone="success">Закрыт {dateRu(toBizParts(new Date(s.closed_at)).date)}</Badge> : <Badge>Расчёт</Badge>}
            {!row.active ? (
              <Badge tone="danger" title="Последний месяц сотрудника — закройте его, когда рассчитаетесь">
                {row.deactivated_on ? `Отключён ${dateRu(row.deactivated_on)}` : "Отключён"}
              </Badge>
            ) : null}
            <Button size="sm" variant="secondary" onClick={() => setComp(true)} disabled={closed}>
              Оклад и %
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setAdv(true)}>
              + Аванс
            </Button>
            {closed ? (
              <Button size="sm" variant="ghost" loading={pending} onClick={unclose}>
                Аннулировать
              </Button>
            ) : (
              <Button size="sm" loading={pending} onClick={close} disabled={!canClose || !c.has_compensation}>
                Закрыть месяц
              </Button>
            )}
          </>
        }
      />
      <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <dl className="divide-y divide-rule">
          {!c.has_compensation && !closed ? <p className="pb-2 text-sm text-warning">Оклад и процент не заданы — укажите их, чтобы закрыть месяц.</p> : null}
          <Row label="Оклад" value={money(closed ? s.base_salary : c.base_salary)} />
          <Row
            label={
              <>
                {`Процент ${closed ? s.commission_percent : c.commission_percent} % ${COMMISSION_BASIS_LABEL[closed ? s.commission_basis : c.commission_basis]} (${money(closed ? s.commission_base_amount : c.commission_base_amount)})`}
                {periodQuery ? (
                  <Link href={breakdownHref(row.id, periodQuery, (closed ? s.commission_basis : c.commission_basis) === "payments" ? "cash" : "won")} className="block text-xs font-medium text-accent hover:underline">
                    откуда сумма
                  </Link>
                ) : null}
              </>
            }
            value={money(closed ? s.commission : c.commission)}
          />
          <Row
            label={
              <>
                Бонус за планы
                {(closed ? s.plans : c.plans).length ? (
                  <span className="block text-xs text-subtle">{(closed ? s.plans : c.plans).map((p) => `${planTitle(p.metric, p.door_kind, p.title)}: ${Math.floor(p.percent)} %`).join(" · ")}</span>
                ) : null}
              </>
            }
            value={money(closed ? s.kpi_bonus : c.kpi_bonus)}
            tone={(closed ? s.kpi_bonus : c.kpi_bonus) > 0 ? "success" : undefined}
          />
          <Row
            label={
              <>
                Удержание аванса
                <span className="block text-xs text-subtle">
                  долг {money(closed ? s.advances_outstanding : c.advances_outstanding)}
                  {(closed ? s.advances_outstanding - s.advance_deducted : c.advance_carry) > 0 ? ` · остаток ${money(closed ? s.advances_outstanding - s.advance_deducted : c.advance_carry)} на следующий месяц` : ""}
                </span>
              </>
            }
            value={(closed ? s.advance_deducted : c.advance_deducted) > 0 ? `−${money(closed ? s.advance_deducted : c.advance_deducted)}` : money(0)}
          />
          <Row label="К выплате" value={money(closed ? s.total : c.total)} strong />
        </dl>
        <div>
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Авансы за месяц</div>
          {row.advances.length === 0 ? (
            <p className="text-sm text-muted">Авансов не было.</p>
          ) : (
            <ul className="divide-y divide-rule text-sm">
              {row.advances.map((a) => (
                <li key={a.id} className={cn("flex items-center gap-3 py-2", a.reverses && "text-muted")}>
                  <span className="w-20 shrink-0 tabular-nums">{dateRu(a.paid_on)}</span>
                  <span className="min-w-0 flex-1 truncate">{a.reverses ? "Сторно: " : ""}{a.comment ?? "Аванс"}</span>
                  <span className={cn("font-semibold tabular-nums", a.amount < 0 && "text-muted")}>{money(a.amount)}</span>
                  {!a.reverses && !a.reversed ? (
                    <button
                      type="button"
                      className="text-xs text-muted hover:text-danger"
                      onClick={() => {
                        const reason = window.prompt("Причина сторно аванса:");
                        if (!reason) return;
                        start(async () => {
                          const r = await reverseAdvanceAction({ id: a.id, comment: reason });
                          if (!r.ok) return toast.show(r.message, "error");
                          toast.show("Аванс сторнирован", "success");
                          router.refresh();
                        });
                      }}
                    >
                      сторно
                    </button>
                  ) : a.reversed ? (
                    <span className="text-xs text-subtle">сторнирован</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {row.compensation ? (
            <p className="mt-3 text-xs text-subtle">
              Оклад {money(row.compensation.base_salary)} и {row.compensation.commission_percent} % {COMMISSION_BASIS_LABEL[row.compensation.commission_basis]} — с {dateRu(row.compensation.effective_from)}
              {row.compensation.note ? ` · ${row.compensation.note}` : ""}
            </p>
          ) : null}
        </div>
      </div>
      {comp ? <CompensationDialog open onClose={() => setComp(false)} row={row} month={month} /> : null}
      {adv ? <AdvanceDialog open onClose={() => setAdv(false)} employeeId={row.id} name={row.name} /> : null}
    </Card>
  );
}

/** Сотрудники, которым оклад и процент ещё не заданы (и авансов в месяце нет): коротким списком, а не расчётом из нулей. */
export function PayrollUnsetList({ rows, month }: { rows: PayrollRow[]; month: MonthKey }) {
  if (!rows.length) return null;
  return (
    <Card>
      <CardHeader eyebrow="Оклад не задан" title={`Сотрудники без оклада · ${rows.length}`} />
      <p className="px-5 pt-3 text-sm text-muted">Расчёт появится, когда вы укажете оклад и процент. Пока не задано — сотрудник в итог не входит.</p>
      <ul className="divide-y divide-rule">
        {rows.map((r) => (
          <UnsetRow key={`${r.id}-${month}`} row={r} month={month} />
        ))}
      </ul>
    </Card>
  );
}

function UnsetRow({ row, month }: { row: PayrollRow; month: MonthKey }) {
  const [comp, setComp] = useState(false);
  const [adv, setAdv] = useState(false);
  return (
    <li className="flex flex-wrap items-center gap-3 px-5 py-3">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{row.name}</div>
        <div className="text-xs text-subtle">
          {row.team === "workshop" ? "Цех" : row.role === "admin" ? "Руководитель" : "Менеджер"}
          {!row.active ? ` · отключён${row.deactivated_on ? ` ${dateRu(row.deactivated_on)}` : ""}` : ""}
        </div>
      </div>
      <Button size="sm" variant="secondary" onClick={() => setComp(true)}>
        Оклад и %
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setAdv(true)}>
        + Аванс
      </Button>
      {comp ? <CompensationDialog open onClose={() => setComp(false)} row={row} month={month} /> : null}
      {adv ? <AdvanceDialog open onClose={() => setAdv(false)} employeeId={row.id} name={row.name} /> : null}
    </li>
  );
}

function CompensationDialog({ open, onClose, row, month }: { open: boolean; onClose: () => void; row: PayrollRow; month: MonthKey }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const k = row.compensation;
  const [from, setFrom] = useState(k && k.effective_from >= `${month}-01` ? k.effective_from : `${month}-01`);
  const [base, setBase] = useState(k ? String(k.base_salary) : "");
  const [pct, setPct] = useState(k ? String(k.commission_percent) : "0");
  const [basis, setBasis] = useState<CommissionBasis>(k?.commission_basis ?? "payments");
  const [note, setNote] = useState(k?.note ?? "");
  return (
    <Dialog open={open} onClose={onClose} title={`Оклад и процент: ${row.name}`}>
      <form
        noValidate
        className="p-5"
        onSubmit={(e) => {
          e.preventDefault();
          setErrors({});
          start(async () => {
            const r = await saveCompensationAction({
              employeeId: row.id,
              // та же дата, что у текущей записи, — правка с её версией; иначе новая запись
              version: k && k.effective_from === from ? k.version : null,
              effectiveFrom: from,
              baseSalary: parseMoneyInput(base),
              commissionPercent: pct.replace(",", "."),
              commissionBasis: basis,
              note: note || null,
            });
            if (!r.ok) {
              setErrors(r.fieldErrors ?? {});
              return toast.show(r.message, "error");
            }
            toast.show("Сохранено", "success");
            onClose();
            router.refresh();
          });
        }}
      >
        <Field label="Действует с" htmlFor={`cf-${row.id}`} hint="Новая дата — новая запись, прежний оклад сохраняется в истории" error={errors.effectiveFrom?.[0]}>
          <Input id={`cf-${row.id}`} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Оклад в месяц, ₸" htmlFor={`cb-${row.id}`} error={errors.baseSalary?.[0]}>
          <Input id={`cb-${row.id}`} inputMode="decimal" value={groupThousands(base)} onChange={(e) => setBase(parseMoneyInput(e.target.value))} placeholder="250 000" />
        </Field>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <Field label="Процент от продаж, %" htmlFor={`cp-${row.id}`} error={errors.commissionPercent?.[0]}>
            <Input id={`cp-${row.id}`} inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value.replace(/[^\d.,]/g, ""))} />
          </Field>
          <Field label="Считать процент" htmlFor={`cs-${row.id}`}>
            <Select id={`cs-${row.id}`} value={basis} onChange={(e) => setBasis(e.target.value as CommissionBasis)}>
              <option value="payments">{COMMISSION_BASIS_LABEL.payments}</option>
              <option value="revenue_won">{COMMISSION_BASIS_LABEL.revenue_won}</option>
            </Select>
          </Field>
        </div>
        <Field label="Примечание" htmlFor={`cn-${row.id}`} error={errors.note?.[0]}>
          <Input id={`cn-${row.id}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={pending}>
            Сохранить
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AdvanceDialog({ open, onClose, employeeId, name }: { open: boolean; onClose: () => void; employeeId: string; name: string }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [date, setDate] = useState(bizToday());
  const [amount, setAmount] = useState("");
  const [comment, setComment] = useState("");
  return (
    <Dialog open={open} onClose={onClose} title={`Аванс: ${name}`}>
      <form
        noValidate
        className="p-5"
        onSubmit={(e) => {
          e.preventDefault();
          setErrors({});
          start(async () => {
            const r = await addAdvanceAction({ employeeId, paidOn: date, amount: parseMoneyInput(amount), comment: comment || null });
            if (!r.ok) {
              setErrors(r.fieldErrors ?? {});
              return toast.show(r.message, "error");
            }
            toast.show("Аванс записан", "success");
            setAmount("");
            setComment("");
            onClose();
            router.refresh();
          });
        }}
      >
        <Field label="Дата выдачи" htmlFor={`ad-${employeeId}`} error={errors.paidOn?.[0]}>
          <Input id={`ad-${employeeId}`} type="date" value={date} max={bizToday()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Сумма, ₸" htmlFor={`aa-${employeeId}`} error={errors.amount?.[0]} hint="Удерживается из оклада при закрытии месяца">
          <Input id={`aa-${employeeId}`} inputMode="decimal" value={groupThousands(amount)} onChange={(e) => setAmount(parseMoneyInput(e.target.value))} placeholder="50 000" />
        </Field>
        <Field label="Комментарий" htmlFor={`ac-${employeeId}`} error={errors.comment?.[0]}>
          <Textarea id={`ac-${employeeId}`} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={300} className="min-h-16" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={pending}>
            Записать аванс
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
