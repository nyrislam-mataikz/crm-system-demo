"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { plural } from "@/lib/domain/dates";
import type { Role } from "@/lib/domain/policy";
import { resetPasswordAction, setActiveAction, setAutoAssignAction, setCanReversePaymentsAction, setPipelineAccessAction, setRoleAction, setTeamAction, transferDealsAction } from "./actions";
import { TempPassword } from "./temp-password";

/** Кому можно передать сделки: активный руководитель или менеджер. */
export type TransferRecipient = { id: string; name: string; team: "sales" | "workshop" };

const dealsWord = (n: number) => plural(n, "сделка", "сделки", "сделок");

export function MemberActions({
  userId,
  fullName,
  openDeals,
  recipients,
  role,
  team,
  autoAssign,
  canReversePayments,
  seesWorkshopDeals,
  seesSalesDeals,
  active,
  version,
  isSelf,
}: {
  userId: string;
  role: Role;
  team: "sales" | "workshop";
  autoAssign: boolean;
  canReversePayments: boolean;
  seesWorkshopDeals: boolean;
  seesSalesDeals: boolean;
  active: boolean;
  version: number;
  isSelf: boolean;
  fullName: string;
  /** открытые сделки на сотруднике */
  openDeals: number;
  recipients: TransferRecipient[];
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);

  function run(fn: () => Promise<{ ok: true } | { ok: false; message: string }>) {
    setError(null);
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) setError(r.message);
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Роль"
        inline
        className="py-1.5 text-sm"
        value={role}
        disabled={pending || !active}
        onChange={(e) => {
          const next = e.target.value as Role;
          if (next === role) return;
          const msg =
            next === "admin"
              ? "Сделать руководителем? Он получит доступ ко всему и при входе подключит код подтверждения."
              : "Сменить роль сотрудника?";
          if (!window.confirm(msg)) {
            e.target.value = role;
            return;
          }
          run(async () => {
            const r = await setRoleAction({ userId, role: next, version });
            return r.ok ? { ok: true } : { ok: false, message: r.message };
          });
        }}
      >
        <option value="manager">Менеджер</option>
        <option value="measurer">Замерщик</option>
        <option value="admin">Руководитель</option>
      </Select>

      {role !== "measurer" ? (
        <Select
          aria-label="Отдел"
          inline
          className="py-1.5 text-sm"
          value={team}
          disabled={pending || !active}
          onChange={(e) => {
            const next = e.target.value as "sales" | "workshop";
            run(async () => {
              const r = await setTeamAction({ userId, team: next });
              return r.ok ? { ok: true } : { ok: false, message: r.message };
            });
          }}
        >
          <option value="sales">Продажи</option>
          <option value="workshop">Цех</option>
        </Select>
      ) : null}

      {role !== "measurer" && team === "sales" ? (
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-pill border border-rule px-3 py-1.5 text-sm" title="Заявки из WhatsApp, с сайта и пропущенные звонки раздаются по кругу тем, у кого стоит галочка">
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={autoAssign}
            disabled={pending || !active}
            onChange={(e) => {
              const next = e.target.checked;
              run(async () => {
                const r = await setAutoAssignAction({ userId, autoAssign: next });
                return r.ok ? { ok: true } : { ok: false, message: r.message };
              });
            }}
          />
          Получает новые заявки
        </label>
      ) : null}

      {role !== "measurer"
        ? (
            [
              { pipeline: "workshop", label: "Видит все карточки Цеха", on: seesWorkshopDeals },
              { pipeline: "sales", label: "Видит все карточки Продаж", on: seesSalesDeals },
            ] as const
          ).map((p) => (
            <label
              key={p.pipeline}
              className={`inline-flex items-center gap-2 rounded-pill border border-rule px-3 py-1.5 text-sm ${role === "admin" ? "text-muted" : "cursor-pointer"}`}
              title={
                role === "admin"
                  ? "Руководитель видит все сделки всегда"
                  : "Видит все сделки этой воронки, а не только свои. Только смотреть: вести чужую сделку галочка не даёт."
              }
            >
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={role === "admin" || p.on}
                disabled={pending || !active || role === "admin"}
                onChange={(e) => {
                  const next = e.target.checked;
                  run(async () => {
                    const r = await setPipelineAccessAction({ userId, pipeline: p.pipeline, on: next });
                    return r.ok ? { ok: true } : { ok: false, message: r.message };
                  });
                }}
              />
              {p.label}
            </label>
          ))
        : null}

      {role === "manager" ? (
        <label
          className="inline-flex cursor-pointer items-center gap-2 rounded-pill border border-rule px-3 py-1.5 text-sm"
          title="Может сам отменить (сторнировать) ошибочно внесённую оплату в любой сделке. Руководитель может это всегда."
        >
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={canReversePayments}
            disabled={pending || !active}
            onChange={(e) => {
              const next = e.target.checked;
              run(async () => {
                const r = await setCanReversePaymentsAction({ userId, canReversePayments: next });
                return r.ok ? { ok: true } : { ok: false, message: r.message };
              });
            }}
          />
          Может сторнировать оплаты
        </label>
      ) : null}

      {!isSelf ? (
        <>
          <Button
            size="sm"
            variant="secondary"
            disabled={pending || !active}
            onClick={() => {
              if (!window.confirm("Сбросить пароль? Сотрудник войдёт с временным паролем и придумает новый.")) return;
              setError(null);
              startTransition(async () => {
                const r = await resetPasswordAction({ userId });
                if (r.ok) setTempPassword(r.data.tempPassword);
                else setError(r.message);
              });
            }}
          >
            Сбросить пароль
          </Button>
          <Button
            size="sm"
            variant={active ? "ghost" : "secondary"}
            disabled={pending}
            onClick={() => {
              const msg = active
                ? openDeals > 0
                  ? `Отключить сотрудника? Доступ пропадёт сразу на всех устройствах. За ним ${openDeals} ${dealsWord(openDeals)} в работе — после отключения CRM предложит передать их другому.`
                  : "Отключить сотрудника? Доступ пропадёт сразу на всех устройствах."
                : "Вернуть доступ сотруднику?";
              if (!window.confirm(msg)) return;
              setError(null);
              startTransition(async () => {
                const r = await setActiveAction({ userId, active: !active });
                if (!r.ok) return setError(r.message);
                if (active && openDeals > 0) setTransferOpen(true);
              });
            }}
          >
            {active ? "Отключить" : "Включить"}
          </Button>
        </>
      ) : null}

      {role !== "measurer" && openDeals > 0 ? (
        <Button size="sm" variant={active ? "ghost" : "primary"} disabled={pending} onClick={() => setTransferOpen(true)}>
          Передать сделки ({openDeals})
        </Button>
      ) : null}

      {error ? (
        <p className="w-full text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}

      <Dialog open={tempPassword !== null} onClose={() => setTempPassword(null)} title="Пароль сброшен">
        {tempPassword ? <TempPassword password={tempPassword} /> : null}
      </Dialog>
      <TransferDealsDialog
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        fromId={userId}
        fromName={fullName}
        openDeals={openDeals}
        recipients={recipients.filter((r) => r.id !== userId)}
      />
    </div>
  );
}

/** Все открытые сделки сотрудника — другому: при уходе или на время больничного. */
function TransferDealsDialog({
  open,
  onClose,
  fromId,
  fromName,
  openDeals,
  recipients,
}: {
  open: boolean;
  onClose: () => void;
  fromId: string;
  fromName: string;
  openDeals: number;
  recipients: TransferRecipient[];
}) {
  const toast = useToast();
  const [toId, setToId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const fieldId = `transfer-to-${fromId}`;

  return (
    <Dialog open={open} onClose={onClose} title="Передать сделки">
      <p className="mb-4 text-sm text-muted">
        {fromName}: {openDeals} {dealsWord(openDeals)} в работе. Они перейдут выбранному сотруднику вместе с открытыми задачами. Оплаты и успешные
        сделки, что уже были, останутся за {fromName.split(" ")[0]} — в отчётах и в «Зарплате». Вернуть сделки можно так же: этой кнопкой у
        нового ответственного или в «Сделках» → «Выбрать».
      </p>
      <Field label="Кому передать" htmlFor={fieldId}>
        <Select id={fieldId} value={toId} onChange={(e) => setToId(e.target.value)} required>
          <option value="" disabled>
            Выберите сотрудника
          </option>
          {recipients.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
              {r.team === "workshop" ? " (цех)" : ""}
            </option>
          ))}
        </Select>
      </Field>
      {error ? (
        <p className="mb-3 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={onClose}>
          Отмена
        </Button>
        <Button
          className="flex-1"
          disabled={!toId}
          loading={pending}
          onClick={() => {
            setError(null);
            startTransition(async () => {
              const r = await transferDealsAction({ fromId, toId });
              if (!r.ok) return setError(r.message);
              toast.show(`Передано сделок: ${r.data.count}`, "success");
              setToId("");
              onClose();
            });
          }}
        >
          Передать
        </Button>
      </div>
    </Dialog>
  );
}
