"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addExtraOrderAction, deleteExtraOrderAction, updateExtraOrderAction } from "@/app/(crm)/deals/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Eyebrow, Input, Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { useToast } from "@/components/ui/toast";
import { EXTRA_DESCRIPTION_MAX, EXTRA_KINDS, EXTRA_KIND_LABEL, extraOrdersTotal, type ExtraKind, type ExtraOrderDTO } from "@/lib/domain/extra-orders";
import { formatMoney, fromTiyn, groupThousands, parseMoneyInput, toTiyn } from "@/lib/domain/money";

type Draft = { kind: ExtraKind; description: string; amount: string };
const EMPTY: Draft = { kind: "stairs", description: "", amount: "" };

const PLACEHOLDER: Record<ExtraKind, string> = {
  stairs: "Например: лестница на второй этаж, 14 ступеней, дуб, с подступенками",
  furniture: "Например: шкаф-купе в прихожую 2400×2600, зеркало на одной створке",
  partition: "Например: стеклянная перегородка в кабинет 3000×2700, алюминий чёрный",
  other: "Что ещё заказал клиент",
};

/** Форма доп. заказа: вид (чипами), описание, сумма по желанию. */
function OrderForm({ value, onChange, idPrefix }: { value: Draft; onChange: (d: Draft) => void; idPrefix: string }) {
  return (
    <div className="space-y-3">
      <div>
        <Eyebrow>Что заказали</Eyebrow>
        <Segmented
          variant="chips"
          label="Вид доп. заказа"
          value={value.kind}
          options={EXTRA_KINDS.map((k) => ({ value: k, label: EXTRA_KIND_LABEL[k] }))}
          onChange={(kind) => onChange({ ...value, kind })}
        />
      </div>
      <div>
        <Eyebrow htmlFor={`${idPrefix}-desc`}>Описание</Eyebrow>
        <Textarea
          id={`${idPrefix}-desc`}
          rows={2}
          className="min-h-16"
          maxLength={EXTRA_DESCRIPTION_MAX}
          value={value.description}
          placeholder={PLACEHOLDER[value.kind]}
          onChange={(e) => onChange({ ...value, description: e.target.value })}
        />
      </div>
      <div className="max-w-[14rem]">
        <Eyebrow htmlFor={`${idPrefix}-amount`}>Сумма, ₸ — если уже известна</Eyebrow>
        <Input
          id={`${idPrefix}-amount`}
          inputMode="decimal"
          autoComplete="off"
          value={groupThousands(value.amount)}
          onChange={(e) => onChange({ ...value, amount: parseMoneyInput(e.target.value) })}
        />
      </div>
    </div>
  );
}

/**
 * Доп. заказы сделки: лестница, мебель, перегородка к дверям. Сумма сделки от них не меняется (предоплата считается от
 * основной суммы) — доп. заказы идут отдельным итогом. Менять и убирать может тот, кто добавил, или руководитель.
 */
export function ExtraOrdersPanel({
  dealId,
  orders,
  dealAmount,
  currentUserId,
  isAdmin,
  canAdd,
  showMoney = true,
}: {
  dealId: string;
  orders: ExtraOrderDTO[];
  dealAmount: string | null;
  currentUserId: string;
  isAdmin: boolean;
  canAdd: boolean;
  /** false — цех: видно, что заказано, без сумм и итогов */
  showMoney?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [adding, setAdding] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<(Draft & { id: string; version: number }) | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const { total, withoutAmount } = extraOrdersTotal(orders);
  const hasTotal = total !== "0.00";
  const grand = hasTotal && dealAmount ? fromTiyn(toTiyn(dealAmount) + toTiyn(total)) : null;

  function submitAdd() {
    if (!adding) return;
    if (!adding.description.trim()) {
      toast.show("Опишите доп. заказ", "error");
      return;
    }
    startTransition(async () => {
      const r = await addExtraOrderAction({ dealId, kind: adding.kind, description: adding.description, amount: adding.amount || null });
      if (!r.ok) {
        toast.show(r.message, "error");
        return;
      }
      setAdding(null);
      toast.show("Доп. заказ добавлен", "success");
      router.refresh();
    });
  }

  function submitEdit() {
    if (!editing) return;
    if (!editing.description.trim()) {
      toast.show("Опишите доп. заказ", "error");
      return;
    }
    startTransition(async () => {
      const r = await updateExtraOrderAction({ orderId: editing.id, version: editing.version, kind: editing.kind, description: editing.description, amount: editing.amount || null });
      if (!r.ok) {
        toast.show(r.error === "conflict" ? "Доп. заказ только что изменил другой сотрудник — обновите страницу" : r.message, "error");
        return;
      }
      setEditing(null);
      router.refresh();
    });
  }

  function remove(id: string) {
    startTransition(async () => {
      const r = await deleteExtraOrderAction({ orderId: id });
      setConfirmDelete(null);
      if (!r.ok) {
        toast.show(r.message, "error");
        return;
      }
      toast.show("Доп. заказ убран", "success");
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader
        eyebrow="Кроме дверей"
        title={orders.length ? `Доп. заказы · ${orders.length}` : "Доп. заказы"}
        actions={
          canAdd && !adding ? (
            <Button size="sm" variant="secondary" onClick={() => setAdding(EMPTY)}>
              + Добавить
            </Button>
          ) : null
        }
      />

      {adding ? (
        <div className="space-y-3 border-b border-rule bg-sunken/50 p-5">
          <OrderForm value={adding} onChange={setAdding} idPrefix="xo-new" />
          <div className="flex flex-wrap gap-2">
            <Button loading={pending} onClick={submitAdd}>
              Добавить доп. заказ
            </Button>
            <Button variant="ghost" disabled={pending} onClick={() => setAdding(null)}>
              Отмена
            </Button>
          </div>
        </div>
      ) : null}

      {orders.length ? (
        <ul className="divide-y divide-rule">
          {orders.map((o) => {
            const canChange = canAdd && (o.createdBy === currentUserId || isAdmin);
            if (editing?.id === o.id) {
              return (
                <li key={o.id} className="space-y-3 bg-sunken/50 p-5">
                  <OrderForm value={editing} onChange={(d) => setEditing({ ...editing, ...d })} idPrefix={`xo-${o.id}`} />
                  <div className="flex flex-wrap gap-2">
                    <Button loading={pending} onClick={submitEdit}>
                      Сохранить
                    </Button>
                    <Button variant="ghost" disabled={pending} onClick={() => setEditing(null)}>
                      Отмена
                    </Button>
                  </div>
                </li>
              );
            }
            return (
              <li key={o.id} className="flex gap-3 px-5 py-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="accent">{EXTRA_KIND_LABEL[o.kind]}</Badge>
                    {showMoney ? (
                      <span className="text-sm font-semibold tabular-nums">{o.amount ? formatMoney(o.amount) : <span className="font-normal text-subtle">сумма не указана</span>}</span>
                    ) : null}
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-sm">{o.description}</p>
                  <div className="mt-1 text-xs text-subtle">{o.creatorName ?? "сотрудник"}</div>
                  {canChange ? (
                    <div className="mt-1.5 flex flex-wrap gap-x-3 text-sm">
                      <button
                        type="button"
                        className="text-muted hover:text-ink"
                        onClick={() => setEditing({ id: o.id, version: o.version, kind: o.kind, description: o.description, amount: o.amount?.replace(/\.00$/, "") ?? "" })}
                      >
                        Изменить
                      </button>
                      {confirmDelete === o.id ? (
                        <>
                          <button type="button" className="font-semibold text-danger" disabled={pending} onClick={() => remove(o.id)}>
                            Точно убрать?
                          </button>
                          <button type="button" className="text-muted hover:text-ink" onClick={() => setConfirmDelete(null)}>
                            Нет
                          </button>
                        </>
                      ) : (
                        <button type="button" className="text-muted hover:text-danger" onClick={() => setConfirmDelete(o.id)}>
                          Убрать
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : !adding ? (
        <div className="p-5 text-sm text-muted">
          {canAdd ? (
            <button type="button" onClick={() => setAdding(EMPTY)} className="w-full rounded-md border border-dashed border-rule px-4 py-6 text-center hover:border-accent hover:text-ink">
              Клиент заказал ещё лестницу, мебель или перегородку? Добавьте сюда — с описанием и суммой.
            </button>
          ) : (
            "Доп. заказов нет."
          )}
        </div>
      ) : null}

      {orders.length && showMoney ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-rule px-5 py-3 text-sm">
          <span className="text-muted">
            Итого доп. заказы: <span className="font-semibold text-ink tabular-nums">{hasTotal ? formatMoney(total) : "—"}</span>
            {withoutAmount ? <span className="text-subtle"> · без суммы: {withoutAmount}</span> : null}
          </span>
          {grand !== null ? (
            <span className="text-muted">
              Вместе со сделкой: <span className="font-semibold text-ink tabular-nums">{formatMoney(grand)}</span>
            </span>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
