"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import type { SettingsDTO } from "@/lib/server/dal/settings";
import { updateSettingsAction } from "./actions";

const DAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

function Toggle({ id, label, hint, checked, onChange }: { id: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label htmlFor={id} className="mb-4 flex cursor-pointer items-start gap-3">
      <input id={id} type="checkbox" className="mt-1 size-5 accent-[var(--accent)]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-sm font-semibold">{label}</span>
        {hint ? <span className="block text-sm text-muted">{hint}</span> : null}
      </span>
    </label>
  );
}

export function SettingsForm({ settings }: { settings: SettingsDTO }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [s, setS] = useState(settings);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const set = <K extends keyof SettingsDTO>(k: K, v: SettingsDTO[K]) => setS((prev) => ({ ...prev, [k]: v }));

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setErrors({});
        startTransition(async () => {
          const r = await updateSettingsAction({
            version: settings.version,
            measurementSlaDays: s.measurementSlaDays,
            defaultPrepaymentPercent: s.defaultPrepaymentPercent,
            workStart: s.workStart,
            workEnd: s.workEnd,
            quietStart: s.quietStart,
            quietEnd: s.quietEnd,
            workDays: s.workDays,
            autoClaimOnReply: s.autoClaimOnReply,
            autoAssignLeads: s.autoAssignLeads,
            tgMeasurerDetails: s.tgMeasurerDetails,
            minMeasurementPhotos: s.minMeasurementPhotos,
            newLeadTg: s.newLeadTg,
            shiftGraceMinutes: s.shiftGraceMinutes,
            lateLeadShare: s.lateLeadShare,
          });
          if (!r.ok) {
            setErrors(r.fieldErrors ?? {});
            toast.show(r.message, "error");
            return;
          }
          toast.show("Настройки сохранены", "success");
          router.refresh();
        });
      }}
    >
      <Card>
        <CardHeader eyebrow="Замер и оплата" title="Правила" />
        <div className="grid gap-x-4 p-5 sm:grid-cols-2">
          <Field label="Срок замера после предоплаты, дней" htmlFor="st-sla" error={errors.measurementSlaDays?.[0]} hint="Срок = дата оплаты + N дней, включительно">
            <Input id="st-sla" type="number" min={1} max={30} value={s.measurementSlaDays} onChange={(e) => set("measurementSlaDays", Number(e.target.value))} />
          </Field>
          <Field label="Предоплата по умолчанию, %" htmlFor="st-pct" error={errors.defaultPrepaymentPercent?.[0]} hint="Для новых сделок; в сделке можно изменить">
            <Input id="st-pct" inputMode="decimal" value={s.defaultPrepaymentPercent} onChange={(e) => set("defaultPrepaymentPercent", e.target.value.replace(",", "."))} />
          </Field>
          <Field label="Минимум фото бланка при завершении замера" htmlFor="st-photos" error={errors.minMeasurementPhotos?.[0]}>
            <Input id="st-photos" type="number" min={0} max={20} value={s.minMeasurementPhotos} onChange={(e) => set("minMeasurementPhotos", Number(e.target.value))} />
          </Field>
        </div>
      </Card>

      <Card>
        <CardHeader eyebrow="Время" title="Рабочие часы и напоминания" />
        <div className="p-5">
          <div className="mb-4">
            <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Рабочие дни</span>
            <div className="flex flex-wrap gap-1.5">
              {DAYS.map((d, i) => {
                const day = i + 1;
                const on = s.workDays.includes(day);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => set("workDays", on ? s.workDays.filter((x) => x !== day) : [...s.workDays, day].sort())}
                    className={cn("rounded-pill border px-3.5 py-1.5 text-sm font-semibold", on ? "border-accent bg-accent-soft text-accent" : "border-rule text-muted")}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
            {errors.workDays?.[0] ? <p className="mt-1.5 text-sm text-danger">{errors.workDays[0]}</p> : null}
          </div>
          <div className="grid gap-x-4 sm:grid-cols-4">
            <Field label="Начало дня" htmlFor="st-ws" error={errors.workStart?.[0]}>
              <Input id="st-ws" type="time" value={s.workStart} onChange={(e) => set("workStart", e.target.value)} />
            </Field>
            <Field label="Конец дня" htmlFor="st-we" error={errors.workEnd?.[0]}>
              <Input id="st-we" type="time" value={s.workEnd} onChange={(e) => set("workEnd", e.target.value)} />
            </Field>
            <Field label="«Тихо» с" htmlFor="st-qs" hint="Telegram не беспокоит">
              <Input id="st-qs" type="time" value={s.quietStart} onChange={(e) => set("quietStart", e.target.value)} />
            </Field>
            <Field label="«Тихо» до" htmlFor="st-qe">
              <Input id="st-qe" type="time" value={s.quietEnd} onChange={(e) => set("quietEnd", e.target.value)} />
            </Field>
          </div>
          <div className="grid gap-x-4 sm:grid-cols-2">
            <Field
              label="Ждать опоздавших на смену, минут"
              htmlFor="st-grace"
              error={errors.shiftGraceMinutes?.[0]}
              hint="Ночные заявки раздаются после начала дня + столько минут — только тем, кто уже на смене"
            >
              <Input id="st-grace" type="number" min={0} max={180} value={s.shiftGraceMinutes} onChange={(e) => set("shiftGraceMinutes", Number(e.target.value))} />
            </Field>
            <Field
              label="Опоздавшему — доля заявок, %"
              htmlFor="st-late"
              error={errors.lateLeadShare?.[0]}
              hint="Начал смену позже начала дня — в этот день получает такую долю от того, что получил бы вовремя"
            >
              <Input id="st-late" type="number" min={10} max={100} value={s.lateLeadShare} onChange={(e) => set("lateLeadShare", Number(e.target.value))} />
            </Field>
          </div>
          <Field label="Кому сообщать в Telegram о новых заявках" htmlFor="st-newlead">
            <Select id="st-newlead" value={s.newLeadTg} onChange={(e) => set("newLeadTg", e.target.value as SettingsDTO["newLeadTg"])}>
              <option value="all_managers">Всем менеджерам</option>
              <option value="admins">Только руководителю</option>
              <option value="none">Никому (только в CRM)</option>
            </Select>
          </Field>
          <Toggle
            id="st-autoassign"
            label="Раздавать новые заявки по кругу"
            hint="Заявка из WhatsApp и с сайта сразу получает ответственного; звонок — тому, кто взял трубку. Кто в круге — галочка «Получает новые заявки» в «Команде»"
            checked={s.autoAssignLeads}
            onChange={(v) => set("autoAssignLeads", v)}
          />
          <Toggle
            id="st-claim"
            label="Ответил в WhatsApp — стал ответственным"
            hint="Неразобранная заявка закрепляется за менеджером, который первым ответил клиенту"
            checked={s.autoClaimOnReply}
            onChange={(v) => set("autoClaimOnReply", v)}
          />
          <Toggle
            id="st-tgdetails"
            label="Адрес и телефон клиента в Telegram замерщику"
            hint="По умолчанию выключено: в Telegram уходит только номер сделки и ссылка (это передача данных за рубеж)"
            checked={s.tgMeasurerDetails}
            onChange={(v) => set("tgMeasurerDetails", v)}
          />
        </div>
      </Card>

      <Button type="submit" loading={pending}>
        Сохранить настройки
      </Button>
    </form>
  );
}
