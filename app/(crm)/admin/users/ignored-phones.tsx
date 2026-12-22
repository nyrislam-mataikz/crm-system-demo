"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { PhoneInput } from "@/components/ui/phone-input";
import { useToast } from "@/components/ui/toast";
import { formatPhone } from "@/lib/domain/phone";
import type { IgnoredPhoneDTO } from "@/lib/server/dal/ignored-phones";
import { addIgnoredPhoneAction, removeIgnoredPhoneAction, setUserPhoneAction } from "./actions";

type StaffPhone = { id: string; fullName: string; roleLabel: string; phone: string | null; active: boolean };

type Result = { ok: true } | { ok: false; message: string; fieldErrors?: Record<string, string[]> };

function useRun() {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  function run(fn: () => Promise<Result | { ok: true; data: unknown }>, success: string, after?: () => void) {
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) {
        const fe = "fieldErrors" in r ? r.fieldErrors : undefined;
        toast.show(fe?.phone?.[0] ?? fe?.label?.[0] ?? r.message, "error");
        return;
      }
      toast.show(success, "success");
      after?.();
    });
  }
  return { pending, run };
}

function StaffRow({ m }: { m: StaffPhone }) {
  const { pending, run } = useRun();
  const [phone, setPhone] = useState(m.phone ?? "");
  const dirty = (phone || null) !== m.phone;
  return (
    <li className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{m.fullName}</div>
        <div className="text-xs text-subtle">
          {m.roleLabel}
          {!m.active ? " · отключён" : ""}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <PhoneInput id={`staff-phone-${m.id}`} value={phone} onChange={setPhone} disabled={pending} className="w-56" />
        {dirty ? (
          <Button size="sm" loading={pending} onClick={() => run(() => setUserPhoneAction({ userId: m.id, phone: phone || null }), phone ? "Телефон сохранён" : "Телефон убран")}>
            Сохранить
          </Button>
        ) : m.phone ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              setPhone("");
              run(() => setUserPhoneAction({ userId: m.id, phone: null }), "Телефон убран");
            }}
          >
            Убрать
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/**
 * «Не заявки»: телефоны сотрудников (и свой) и другие номера (поставщики, партнёры, родственники). Если с такого номера
 * пишут в WhatsApp или звонят, CRM не заводит «Новую заявку», чат не «ждёт ответа», ИИ не отвечает.
 */
export function IgnoredPhones({ staff, numbers }: { staff: StaffPhone[]; numbers: IgnoredPhoneDTO[] }) {
  const { pending, run } = useRun();
  const [phone, setPhone] = useState("");
  const [label, setLabel] = useState("");

  return (
    <Card className="mt-5">
      <CardHeader eyebrow="Не заявки" title="Номера сотрудников и свои" />
      <p className="px-5 pt-4 text-sm text-muted">
        Если с этих номеров пишут в WhatsApp или звонят на номер компании, CRM не создаёт «Новую заявку», чат не отмечается «без ответа», ИИ не
        отвечает. Переписка при этом сохраняется. Уже созданные с этих номеров заявки не меняются — закройте их сами.
      </p>

      <div className="mt-4 border-t border-rule px-5 pt-4 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Сотрудники и руководители</div>
      <ul className="divide-y divide-rule">
        {staff.map((m) => (
          <StaffRow key={`${m.id}:${m.phone ?? ""}`} m={m} />
        ))}
      </ul>

      <div className="border-t border-rule px-5 pt-4 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Другие номера</div>
      {numbers.length ? (
        <ul className="divide-y divide-rule">
          {numbers.map((n) => (
            <li key={n.id} className="flex items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{n.label}</div>
                <div className="text-sm tabular-nums text-muted">{formatPhone(n.phone)}</div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  if (!window.confirm(`Убрать ${formatPhone(n.phone)} из списка? Новые сообщения с него снова будут заявками.`)) return;
                  run(() => removeIgnoredPhoneAction({ id: n.id }), "Номер убран из списка");
                }}
              >
                Убрать
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-5 py-3 text-sm text-subtle">Пока пусто: поставщики, партнёры, служебные номера.</p>
      )}
      <form
        className="flex flex-col gap-2 border-t border-rule p-5 sm:flex-row sm:items-center"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => addIgnoredPhoneAction({ phone, label }), "Номер добавлен", () => {
            setPhone("");
            setLabel("");
          });
        }}
      >
        <PhoneInput id="ignored-phone" value={phone} onChange={setPhone} disabled={pending} className="sm:w-56" />
        <Input
          aria-label="Кто это"
          placeholder="Кто это — например, «Поставщик фурнитуры»"
          value={label}
          maxLength={120}
          onChange={(e) => setLabel(e.target.value)}
          disabled={pending}
          className="min-w-0 flex-1"
        />
        <Button type="submit" loading={pending} disabled={!phone || !label.trim()}>
          Добавить
        </Button>
      </form>
    </Card>
  );
}
