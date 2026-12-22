"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { dateRu } from "@/components/erp/format";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { bizToday } from "@/lib/domain/dates";
import { formatMoney, groupThousands, parseMoneyInput } from "@/lib/domain/money";
import type { ExpenseCategoryDTO, ExpenseDTO } from "@/lib/server/dal/erp";
import { addExpenseAction, updateExpenseAction, voidExpenseAction } from "./actions";

export function ExpenseDialogButton({ categories }: { categories: ExpenseCategoryDTO[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>+ Расход</Button>
      <ExpenseDialog open={open} onClose={() => setOpen(false)} categories={categories} />
    </>
  );
}

export function ExpenseList({ expenses, categories }: { expenses: ExpenseDTO[]; categories: ExpenseCategoryDTO[] }) {
  const router = useRouter();
  const toast = useToast();
  const [, start] = useTransition();
  const [editing, setEditing] = useState<ExpenseDTO | null>(null);
  if (expenses.length === 0) return <EmptyState title="Пусто" />;
  return (
    <>
      <ul className="divide-y divide-rule">
        {expenses.map((e) => (
          <li key={e.id} className="flex items-center gap-3 px-5 py-3 text-sm">
            <span className="w-20 shrink-0 tabular-nums text-muted">{dateRu(e.spentOn)}</span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{e.categoryName}</span>
              {e.comment ? <span className="block truncate text-muted">{e.comment}</span> : null}
            </span>
            <span className="font-semibold tabular-nums">{formatMoney(e.amount)}</span>
            <button type="button" className="text-xs text-accent hover:underline" onClick={() => setEditing(e)}>
              изменить
            </button>
            <button
              type="button"
              className="text-xs text-muted hover:text-danger"
              onClick={() => {
                const reason = window.prompt("Причина аннулирования расхода:");
                if (!reason) return;
                start(async () => {
                  const r = await voidExpenseAction({ id: e.id, version: e.version, reason });
                  if (!r.ok) return toast.show(r.message, "error");
                  toast.show("Расход аннулирован", "success");
                  router.refresh();
                });
              }}
            >
              аннулировать
            </button>
          </li>
        ))}
      </ul>
      {editing ? <ExpenseDialog open onClose={() => setEditing(null)} categories={categories} expense={editing} /> : null}
    </>
  );
}

function ExpenseDialog({ open, onClose, categories, expense }: { open: boolean; onClose: () => void; categories: ExpenseCategoryDTO[]; expense?: ExpenseDTO }) {
  const uid = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [categoryId, setCategoryId] = useState(expense?.categoryId ?? categories[0]?.id ?? "");
  const [date, setDate] = useState(expense?.spentOn ?? bizToday());
  const [amount, setAmount] = useState(expense ? expense.amount.replace(/\.00$/, "") : "");
  const [comment, setComment] = useState(expense?.comment ?? "");
  return (
    <Dialog open={open} onClose={onClose} title={expense ? "Изменить расход" : "Новый расход"}>
      <form
        noValidate
        className="p-5"
        onSubmit={(e) => {
          e.preventDefault();
          setErrors({});
          start(async () => {
            const payload = { categoryId, spentOn: date, amount: parseMoneyInput(amount), comment: comment || null };
            const r = expense ? await updateExpenseAction({ id: expense.id, version: expense.version, ...payload }) : await addExpenseAction(payload);
            if (!r.ok) {
              setErrors(r.fieldErrors ?? {});
              return toast.show(r.message, "error");
            }
            toast.show(expense ? "Расход изменён" : "Расход записан", "success");
            if (!expense) {
              setAmount("");
              setComment("");
            }
            onClose();
            router.refresh();
          });
        }}
      >
        <Field label="Статья" htmlFor={`${uid}-cat`} error={errors.categoryId?.[0]}>
          <Select id={`${uid}-cat`} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <Field label="Дата" htmlFor={`${uid}-date`} error={errors.spentOn?.[0]}>
            <Input id={`${uid}-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Сумма, ₸" htmlFor={`${uid}-amount`} error={errors.amount?.[0]}>
            <Input id={`${uid}-amount`} inputMode="decimal" value={groupThousands(amount)} onChange={(e) => setAmount(parseMoneyInput(e.target.value))} placeholder="350 000" />
          </Field>
        </div>
        <Field label="Комментарий" htmlFor={`${uid}-comment`} error={errors.comment?.[0]}>
          <Textarea id={`${uid}-comment`} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} className="min-h-16" placeholder="За ноябрь, счёт № …" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={pending}>
            {expense ? "Сохранить" : "Записать"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
