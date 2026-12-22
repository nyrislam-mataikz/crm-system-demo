"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { dateRu } from "@/components/erp/format";
import { ProgressBar, type ProgressTone } from "@/components/erp/progress";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { bizToday, plural } from "@/lib/domain/dates";
import { PART_STATE_LABEL, partState } from "@/lib/domain/erp";
import type { MachineDTO, PartDTO } from "@/lib/server/dal/erp";
import { archiveMachineAction, archivePartAction, machineNoteAction, saveMachineAction, savePartAction, servicePartAction, setDoneStageAction } from "./actions";

const EVENT_LABEL = { installed: "Установлена", serviced: "Обслужена", replaced: "Заменена", note: "Примечание" } as const;

function unit(kind: "doors" | "days", n: number): string {
  return kind === "doors" ? `${n} ${plural(n, "дверь", "двери", "дверей")}` : `${n} ${plural(n, "день", "дня", "дней")}`;
}

export function MachineDialogButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>+ Станок</Button>
      {open ? <MachineDialog open onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Карточка станка: детали с полосой ресурса и состоянием, последние события, действия. */
export function MachineCard({ machine, isAdmin }: { machine: MachineDTO; isAdmin: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [edit, setEdit] = useState(false);
  const [addPart, setAddPart] = useState(false);
  const [note, setNote] = useState(false);
  const states = machine.parts.map((p) => partState(p.used, p.resource_total).state);
  const worst = states.includes("due") ? "due" : states.includes("soon") ? "soon" : "ok";
  return (
    <Card>
      <CardHeader
        eyebrow={machine.parts.length ? PART_STATE_LABEL[worst] : "Без деталей"}
        title={machine.name}
        actions={
          <>
            {worst === "due" ? <Badge tone="danger">Пора обслужить</Badge> : worst === "soon" ? <Badge tone="warning">Скоро</Badge> : machine.parts.length ? <Badge tone="success">В норме</Badge> : null}
            <Button size="sm" variant="secondary" onClick={() => setNote(true)}>
              Примечание
            </Button>
            {isAdmin ? (
              <>
                <Button size="sm" variant="secondary" onClick={() => setAddPart(true)}>
                  + Деталь
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEdit(true)}>
                  Изменить
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  loading={pending}
                  onClick={() => {
                    if (!window.confirm(`Убрать станок «${machine.name}» в архив?`)) return;
                    start(async () => {
                      const r = await archiveMachineAction({ id: machine.id, version: machine.version });
                      if (!r.ok) return toast.show(r.message, "error");
                      toast.show("Станок в архиве", "success");
                      router.refresh();
                    });
                  }}
                >
                  В архив
                </Button>
              </>
            ) : null}
          </>
        }
      />
      <div className="p-5">
        {machine.note ? <p className="mb-4 text-sm text-muted">{machine.note}</p> : null}
        {machine.parts.length === 0 ? <p className="text-sm text-subtle">Деталей с ресурсом пока нет.</p> : null}
        <ul className="space-y-4">
          {machine.parts.map((p) => (
            <PartRow key={p.id} part={p} machineId={machine.id} isAdmin={isAdmin} />
          ))}
        </ul>
        {machine.events.length ? (
          <div className="mt-5 border-t border-rule pt-3">
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Журнал</div>
            <ul className="space-y-1 text-sm">
              {machine.events.map((e) => (
                <li key={e.id} className="flex gap-3">
                  <span className="w-20 shrink-0 tabular-nums text-muted">{dateRu(e.occurred_on)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{EVENT_LABEL[e.kind]}</span>
                    {e.note ? <span className="text-muted"> — {e.note}</span> : null}
                    {e.actor ? <span className="text-subtle"> · {e.actor}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      {edit ? <MachineDialog open onClose={() => setEdit(false)} machine={machine} /> : null}
      {addPart ? <PartDialog open onClose={() => setAddPart(false)} machineId={machine.id} /> : null}
      {note ? <NoteDialog open onClose={() => setNote(false)} machineId={machine.id} name={machine.name} /> : null}
    </Card>
  );
}

function PartRow({ part, machineId, isAdmin }: { part: PartDTO; machineId: string; isAdmin: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [service, setService] = useState(false);
  const [edit, setEdit] = useState(false);
  const st = partState(part.used, part.resource_total);
  const tone: ProgressTone = st.state === "due" ? "danger" : st.state === "soon" ? "warning" : "success";
  return (
    <li>
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0">
          <span className="font-semibold">{part.name}</span>
          <span className="ml-2 text-sm text-muted">ресурс {unit(part.resource_kind, part.resource_total)}</span>
        </span>
        <span className={cn("shrink-0 text-sm font-semibold tabular-nums", tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-ink")}>
          {st.remaining <= 0 ? "ресурс исчерпан" : `осталось ${unit(part.resource_kind, st.remaining)}`}
        </span>
      </div>
      <ProgressBar percent={st.percent} tone={tone} className="mt-1.5" label={`Износ: ${part.name}`} />
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-subtle">
        <span>
          использовано {unit(part.resource_kind, part.used)} с {dateRu(part.installed_on)}
          {part.due_on ? ` · менять ${dateRu(part.due_on)}` : ""}
        </span>
        {part.note ? <span>· {part.note}</span> : null}
        <span className="ml-auto flex gap-2">
          <button type="button" className="font-medium text-accent hover:underline" onClick={() => setService(true)}>
            обслужено / заменено
          </button>
          {isAdmin ? (
            <>
              <button type="button" className="text-muted hover:text-ink" onClick={() => setEdit(true)}>
                изменить
              </button>
              <button
                type="button"
                className="text-muted hover:text-danger"
                disabled={pending}
                onClick={() => {
                  if (!window.confirm(`Убрать деталь «${part.name}»?`)) return;
                  start(async () => {
                    const r = await archivePartAction({ id: part.id, version: part.version });
                    if (!r.ok) return toast.show(r.message, "error");
                    toast.show("Деталь убрана", "success");
                    router.refresh();
                  });
                }}
              >
                убрать
              </button>
            </>
          ) : null}
        </span>
      </div>
      {service ? <ServiceDialog open onClose={() => setService(false)} part={part} /> : null}
      {isAdmin && edit ? <PartDialog open onClose={() => setEdit(false)} machineId={machineId} part={part} /> : null}
    </li>
  );
}

function MachineDialog({ open, onClose, machine }: { open: boolean; onClose: () => void; machine?: MachineDTO }) {
  const uid = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [name, setName] = useState(machine?.name ?? "");
  const [note, setNote] = useState(machine?.note ?? "");
  return (
    <Dialog open={open} onClose={onClose} title={machine ? "Изменить станок" : "Новый станок"}>
      <form
        noValidate
        className="p-5"
        onSubmit={(e) => {
          e.preventDefault();
          setErrors({});
          start(async () => {
            const r = await saveMachineAction({ id: machine?.id ?? null, version: machine?.version ?? null, name, note: note || null });
            if (!r.ok) {
              setErrors(r.fieldErrors ?? {});
              return toast.show(r.message, "error");
            }
            toast.show("Сохранено", "success");
            if (!machine) {
              setName("");
              setNote("");
            }
            onClose();
            router.refresh();
          });
        }}
      >
        <Field label="Название" htmlFor={`${uid}-name`} error={errors.name?.[0]}>
          <Input id={`${uid}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Станок № 1 (форматно-раскроечный)" />
        </Field>
        <Field label="Примечание" htmlFor={`${uid}-note`} error={errors.note?.[0]}>
          <Textarea id={`${uid}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className="min-h-20" />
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

function PartDialog({ open, onClose, machineId, part }: { open: boolean; onClose: () => void; machineId: string; part?: PartDTO }) {
  const uid = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [name, setName] = useState(part?.name ?? "");
  const [note, setNote] = useState(part?.note ?? "");
  const [kind, setKind] = useState<"doors" | "days">(part?.resource_kind ?? "doors");
  const [total, setTotal] = useState(part ? String(part.resource_total) : "");
  const [installed, setInstalled] = useState(part?.installed_on ?? bizToday());
  return (
    <Dialog open={open} onClose={onClose} title={part ? "Изменить деталь" : "Новая деталь"}>
      <form
        noValidate
        className="p-5"
        onSubmit={(e) => {
          e.preventDefault();
          setErrors({});
          start(async () => {
            const r = await savePartAction({
              id: part?.id ?? null,
              version: part?.version ?? null,
              machineId,
              name,
              note: note || null,
              resourceKind: kind,
              resourceTotal: Number(total),
              installedOn: installed,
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
        <Field label="Деталь" htmlFor={`${uid}-name`} error={errors.name?.[0]}>
          <Input id={`${uid}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Пильный диск" />
        </Field>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <Field label="Ресурс считать в" htmlFor={`${uid}-kind`}>
            <Select id={`${uid}-kind`} value={kind} onChange={(e) => setKind(e.target.value as "doors" | "days")}>
              <option value="doors">дверях (изготовленных)</option>
              <option value="days">днях</option>
            </Select>
          </Field>
          <Field label={kind === "doors" ? "Ресурс, дверей" : "Ресурс, дней"} htmlFor={`${uid}-total`} error={errors.resourceTotal?.[0]}>
            <Input id={`${uid}-total`} inputMode="numeric" value={total} onChange={(e) => setTotal(e.target.value.replace(/[^\d]/g, "").slice(0, 7))} placeholder={kind === "doors" ? "15" : "365"} />
          </Field>
        </div>
        <Field label="Установлена (ресурс считается с этой даты)" htmlFor={`${uid}-date`} error={errors.installedOn?.[0]}>
          <Input id={`${uid}-date`} type="date" value={installed} max={bizToday()} onChange={(e) => setInstalled(e.target.value)} />
        </Field>
        <Field label="Примечание" htmlFor={`${uid}-note`} error={errors.note?.[0]}>
          <Input id={`${uid}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Артикул, поставщик…" />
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

function ServiceDialog({ open, onClose, part }: { open: boolean; onClose: () => void; part: PartDTO }) {
  const uid = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [kind, setKind] = useState<"serviced" | "replaced">("serviced");
  const [date, setDate] = useState(bizToday());
  const [note, setNote] = useState("");
  const [newTotal, setNewTotal] = useState(String(part.resource_total));
  return (
    <Dialog open={open} onClose={onClose} title={`${part.name}: обслуживание`}>
      <form
        noValidate
        className="p-5"
        onSubmit={(e) => {
          e.preventDefault();
          setErrors({});
          start(async () => {
            const r = await servicePartAction({ id: part.id, version: part.version, kind, occurredOn: date, note: note || null, newTotal: kind === "replaced" ? Number(newTotal) : null });
            if (!r.ok) {
              setErrors(r.fieldErrors ?? {});
              return toast.show(r.message, "error");
            }
            toast.show("Записано: ресурс считается заново", "success");
            setNote("");
            onClose();
            router.refresh();
          });
        }}
      >
        <Field label="Что сделали" htmlFor={`${uid}-kind`}>
          <Select id={`${uid}-kind`} value={kind} onChange={(e) => setKind(e.target.value as "serviced" | "replaced")}>
            <option value="serviced">Обслужили (ТО)</option>
            <option value="replaced">Заменили деталь</option>
          </Select>
        </Field>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <Field label="Дата" htmlFor={`${uid}-date`} error={errors.occurredOn?.[0]}>
            <Input id={`${uid}-date`} type="date" value={date} max={bizToday()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          {kind === "replaced" ? (
            <Field label={part.resource_kind === "doors" ? "Ресурс новой, дверей" : "Ресурс новой, дней"} htmlFor={`${uid}-total`} error={errors.newTotal?.[0]}>
              <Input id={`${uid}-total`} inputMode="numeric" value={newTotal} onChange={(e) => setNewTotal(e.target.value.replace(/[^\d]/g, "").slice(0, 7))} />
            </Field>
          ) : null}
        </div>
        <Field label="Примечание" htmlFor={`${uid}-note`} error={errors.note?.[0]}>
          <Textarea id={`${uid}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className="min-h-16" placeholder="Кто делал, что заметили" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={pending}>
            Записать
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function NoteDialog({ open, onClose, machineId, name }: { open: boolean; onClose: () => void; machineId: string; name: string }) {
  const uid = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | undefined>();
  return (
    <Dialog open={open} onClose={onClose} title={`Примечание: ${name}`}>
      <form
        noValidate
        className="p-5"
        onSubmit={(e) => {
          e.preventDefault();
          setError(undefined);
          start(async () => {
            const r = await machineNoteAction({ machineId, note });
            if (!r.ok) {
              setError(r.fieldErrors?.note?.[0]);
              return toast.show(r.message, "error");
            }
            toast.show("Записано в журнал станка", "success");
            setNote("");
            onClose();
            router.refresh();
          });
        }}
      >
        <Field label="Что заметили" htmlFor={`${uid}-note`} error={error}>
          <Textarea id={`${uid}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className="min-h-24" placeholder="Например: стук в приводе, нужен осмотр" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={pending}>
            Записать
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Выбор этапа «двери изготовлены» (руководитель). */
export function DoneStageForm({ stages, current, version }: { stages: { code: string; label: string }[]; current: string; version: number }) {
  const uid = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [code, setCode] = useState(current);
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await setDoneStageAction({ version, stageCode: code });
          if (!r.ok) return toast.show(r.message, "error");
          toast.show("Этап сохранён", "success");
          router.refresh();
        });
      }}
    >
      <Field label="Этап" htmlFor={`${uid}-stage`} className="mb-0 min-w-64" hint="Сделка попала на этот этап → её двери считаются изготовленными (план цеха, ресурс деталей)">
        <Select id={`${uid}-stage`} value={code} onChange={(e) => setCode(e.target.value)}>
          {stages.map((s) => (
            <option key={s.code} value={s.code}>
              {s.label}
            </option>
          ))}
        </Select>
      </Field>
      <Button type="submit" size="sm" loading={pending} disabled={code === current}>
        Сохранить
      </Button>
    </form>
  );
}
