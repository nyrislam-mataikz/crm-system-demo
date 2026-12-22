"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { cancelMeasurementAction, createMeasurementAction, scheduleMeasurementAction } from "@/app/measurement-actions";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { addDays, dueLabel, formatDateRu, plural, toBizParts } from "@/lib/domain/dates";
import type { MeasurementBadge } from "@/lib/domain/measurement";

export type DealMeasurement = {
  id: string;
  status: "pending" | "scheduled" | "done" | "cancelled";
  version: number;
  dueOn: string | null;
  scheduledStart: string | null;
  durationMin: number;
  measurerId: string | null;
  measurerName: string | null;
  instructions: string | null;
  isLateScheduled: boolean;
  lateReason: string | null;
  doneAt: string | null;
  doorsCount: number | null;
  cancelReason: string | null;
};

const DURATIONS = [30, 45, 60, 90, 120, 180];

function when(iso: string, durationMin: number) {
  const { date, time } = toBizParts(new Date(iso));
  return `${formatDateRu(date)}, ${time} · ${durationMin} мин`;
}

/** Замер в карточке сделки: создать, назначить замерщика (перенести), отменить; ссылка на бланк. */
export function MeasurementPanel({
  dealId,
  measurement: m,
  badge,
  measurers,
  canManage,
  today,
}: {
  dealId: string;
  measurement: DealMeasurement | null;
  badge: MeasurementBadge;
  measurers: { id: string; name: string }[];
  canManage: boolean;
  today: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [dialog, setDialog] = useState<"schedule" | "cancel" | null>(null);
  const active = m?.status === "pending" || m?.status === "scheduled";

  function create() {
    startTransition(async () => {
      const r = await createMeasurementAction({ dealId });
      if (!r.ok) return toast.show(r.message, "error");
      toast.show("Замер создан — назначьте замерщика", "success");
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader eyebrow="Выезд" title="Замер" actions={badge ? <Badge tone={badge.tone}>{badge.label}</Badge> : null} />
      <div className="space-y-3 p-5 text-sm">
        {!m ? (
          <p className="text-muted">Замер создаётся сам после первой предоплаты — со сроком «+3 дня». Если нужно раньше, создайте его вручную.</p>
        ) : m.status === "pending" ? (
          <p>
            Ждёт назначения замерщика
            {m.dueOn ? (
              <>
                {" "}
                — <span className="font-semibold">{dueLabel(m.dueOn, today)}</span>
              </>
            ) : null}
            .
          </p>
        ) : m.status === "scheduled" ? (
          <div className="space-y-1.5">
            <p>
              <span className="font-semibold">{m.measurerName ?? "Замерщик"}</span>
              {m.scheduledStart ? <span className="text-muted"> · {when(m.scheduledStart, m.durationMin)}</span> : null}
            </p>
            {m.instructions ? <p className="text-muted">{m.instructions}</p> : null}
            {m.isLateScheduled && m.lateReason ? <p className="text-danger">Позже срока: {m.lateReason}</p> : null}
            {m.doorsCount ? (
              <p className="text-muted">
                В бланке {m.doorsCount} {plural(m.doorsCount, "дверь", "двери", "дверей")} — замерщик ещё не отметил «Выполнен».
              </p>
            ) : null}
          </div>
        ) : m.status === "done" ? (
          <p>
            Выполнен{m.doneAt ? ` ${formatDateRu(toBizParts(new Date(m.doneAt)).date)}` : ""}
            {m.measurerName ? `, ${m.measurerName}` : ""}
            {m.doorsCount ? ` · ${m.doorsCount} ${plural(m.doorsCount, "дверь", "двери", "дверей")}` : ""}.
          </p>
        ) : (
          <p className="text-muted">Отменён{m.cancelReason ? `: ${m.cancelReason}` : ""}.</p>
        )}

        <div className="flex flex-wrap gap-2 pt-1">
          {m && (m.status === "scheduled" || m.status === "done") ? (
            <Link href={`/measurements/${m.id}`} className={buttonClass(m.status === "done" ? "primary" : "secondary", "sm")}>
              {m.status === "done" ? "Бланк замера" : "Открыть бланк"}
            </Link>
          ) : null}
          {canManage && m?.status === "pending" ? (
            <Button size="sm" onClick={() => setDialog("schedule")} disabled={!measurers.length}>
              Назначить замерщика
            </Button>
          ) : null}
          {canManage && m?.status === "scheduled" ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog("schedule")}>
              Перенести
            </Button>
          ) : null}
          {canManage && active ? (
            <Button size="sm" variant="ghost" onClick={() => setDialog("cancel")}>
              Отменить замер
            </Button>
          ) : null}
          {canManage && !active ? (
            <Button size="sm" variant={m ? "ghost" : "primary"} onClick={create} loading={pending}>
              {m?.status === "done" ? "Повторный замер" : "Создать замер"}
            </Button>
          ) : null}
        </div>
        {canManage && m?.status === "pending" && !measurers.length ? (
          <p className="text-xs text-warning">В команде нет активных замерщиков — руководитель добавляет их в разделе «Команда».</p>
        ) : null}
      </div>

      {m && dialog === "schedule" ? (
        <ScheduleDialog m={m} measurers={measurers} today={today} onClose={() => setDialog(null)} onDone={() => router.refresh()} />
      ) : null}
      {m && dialog === "cancel" ? <CancelDialog m={m} onClose={() => setDialog(null)} onDone={() => router.refresh()} /> : null}
    </Card>
  );
}

function ScheduleDialog({
  m,
  measurers,
  today,
  onClose,
  onDone,
}: {
  m: DealMeasurement;
  measurers: { id: string; name: string }[];
  today: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const current = m.scheduledStart ? toBizParts(new Date(m.scheduledStart)) : null;
  const [measurerId, setMeasurerId] = useState(m.measurerId ?? (measurers.length === 1 ? (measurers[0]?.id ?? "") : ""));
  const [date, setDate] = useState(current?.date ?? (m.dueOn === today ? today : addDays(today, 1)));
  const [time, setTime] = useState(current?.time ?? "10:00");
  const [duration, setDuration] = useState(m.durationMin || 60);
  const [instructions, setInstructions] = useState(m.instructions ?? "");
  const [lateReason, setLateReason] = useState(m.lateReason ?? "");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const late = Boolean(m.dueOn && date && date > m.dueOn);

  return (
    <Dialog open onClose={onClose} title={m.status === "scheduled" ? "Перенести замер" : "Назначить замерщика"}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setErrors({});
          startTransition(async () => {
            const r = await scheduleMeasurementAction({
              measurementId: m.id,
              version: m.version,
              measurerId,
              date,
              time,
              durationMin: duration,
              instructions: instructions || null,
              lateReason: late ? lateReason : null,
            });
            if (!r.ok) {
              setErrors(r.fieldErrors ?? {});
              toast.show(r.error === "invalid" && !measurerId ? "Выберите замерщика." : r.message, "error");
              return;
            }
            toast.show(m.status === "scheduled" ? "Замер перенесён" : "Замер назначен", "success");
            onClose();
            onDone();
          });
        }}
      >
        <Field label="Замерщик" htmlFor="ms-measurer" error={errors.measurerId?.[0] ? "Выберите замерщика" : undefined}>
          <Select id="ms-measurer" value={measurerId} onChange={(e) => setMeasurerId(e.target.value)} required>
            <option value="">— выберите —</option>
            {measurers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-x-3">
          <Field label="Дата" htmlFor="ms-date" error={errors.date?.[0]}>
            <Input id="ms-date" type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} required />
          </Field>
          <Field label="Время" htmlFor="ms-time" error={errors.time?.[0]}>
            <Input id="ms-time" type="time" step={900} value={time} onChange={(e) => setTime(e.target.value)} required />
          </Field>
        </div>
        {m.dueOn ? (
          <p className={late ? "-mt-2 mb-4 text-sm font-semibold text-danger" : "-mt-2 mb-4 text-sm text-muted"}>
            Срок замера — {dueLabel(m.dueOn, today)}
            {late ? ": дата позже срока" : ""}
          </p>
        ) : null}
        {late ? (
          <Field label="Причина: почему позже срока" htmlFor="ms-late" error={errors.lateReason?.[0]} hint="Руководитель увидит эту причину.">
            <Textarea id="ms-late" rows={2} className="min-h-16" maxLength={500} value={lateReason} onChange={(e) => setLateReason(e.target.value)} />
          </Field>
        ) : null}
        <Field label="Длительность" htmlFor="ms-duration">
          <Select id="ms-duration" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
            {DURATIONS.map((d) => (
              <option key={d} value={d}>
                {d < 60 ? `${d} мин` : `${d / 60} ч`.replace(".5", ",5")}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Для замерщика" htmlFor="ms-instructions" error={errors.instructions?.[0]} hint="Домофон, подъезд, этаж, как проехать.">
          <Textarea id="ms-instructions" rows={2} className="min-h-16" maxLength={1000} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            Отмена
          </Button>
          <Button type="submit" loading={pending}>
            {m.status === "scheduled" ? "Перенести" : "Назначить"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function CancelDialog({ m, onClose, onDone }: { m: DealMeasurement; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [reason, setReason] = useState("");
  return (
    <Dialog open onClose={onClose} title="Отменить замер">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            const r = await cancelMeasurementAction({ measurementId: m.id, version: m.version, reason });
            if (!r.ok) return toast.show(r.fieldErrors?.reason?.[0] ?? r.message, "error");
            toast.show("Замер отменён", "success");
            onClose();
            onDone();
          });
        }}
      >
        <Field label="Причина" htmlFor="mc-reason" hint={m.status === "scheduled" ? "Замерщик увидит, что выезд отменён." : undefined}>
          <Textarea id="mc-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Клиент перенёс ремонт, передумал…" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            Назад
          </Button>
          <Button type="submit" variant="danger" loading={pending} disabled={reason.trim().length < 3}>
            Отменить замер
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
