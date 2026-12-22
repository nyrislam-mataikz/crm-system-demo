"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { completeMeasurementAction, saveMeasurementFormAction } from "@/app/measurement-actions";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Eyebrow, Field, Input, Textarea } from "@/components/ui/field";
import { PhoneInput } from "@/components/ui/phone-input";
import { Segmented } from "@/components/ui/segmented";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { plural } from "@/lib/domain/dates";
import { ROOM_SUGGESTIONS, TERM_PRESETS, copyDoor, doorMissing, doorsSchema, emptyDoor, type Door } from "@/lib/domain/measurement-form";
import type { DoorFileDTO } from "@/lib/server/deal-files";
import { DoorCard, type DoorErrors } from "./door-card";
import { DraftBanner, dropDraft, timeOf, writeDraft } from "./draft";

export type MeasurementFormData = {
  id: string;
  version: number;
  dealNumber: number | null;
  header: {
    customerName: string | null;
    customerPhone: string | null;
    city: string | null;
    address: string | null;
    formDate: string | null;
    productionTermDays: number | null;
    installationRequired: boolean | null;
    measurerNotes: string | null;
  };
  doors: Door[];
  /** фото и файлы дверей этого замера (в дверях — их id) */
  doorFiles: DoorFileDTO[];
  /** дата визита (по Алматы) — «Дата» бланка по умолчанию */
  visitDate: string | null;
};

type Header = {
  customerName: string;
  customerPhone: string;
  city: string;
  address: string;
  formDate: string;
  productionTermDays: string;
  installationRequired: boolean | null;
  measurerNotes: string;
};

// у дверей нет своего id — для React нужен стабильный ключ, иначе после удаления двери
// её состояние (например, «Удалить?») перешло бы к соседней
let rowSeq = 0;
type Row = { k: number; door: Door };
const toRow = (door: Door): Row => ({ k: ++rowSeq, door });

// время сохранения берём в обработчике сохранения, не при отрисовке
const nowMs = () => Date.now();

/** Ошибки проверки дверей → по номеру двери и полю. */
function doorErrorsOf(doors: Door[]): Record<number, DoorErrors> | null {
  const r = doorsSchema.safeParse(doors);
  if (r.success) return null;
  const out: Record<number, DoorErrors> = {};
  for (const issue of r.error.issues) {
    const [i, field] = issue.path;
    if (typeof i === "number" && typeof field === "string") (out[i] ??= {})[field as keyof Door] = issue.message;
  }
  return out;
}

/**
 * Цифровой бланк замера: шапка (как на бумаге) + двери. Сохраняется целиком; «Замер выполнен» замораживает бланк
 * и переносит количество дверей, срок, установку и адрес в сделку.
 */
export function MeasurementForm({ data, canComplete, layout = "crm" }: { data: MeasurementFormData; canComplete: boolean; layout?: "crm" | "field" }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [version, setVersion] = useState(data.version);
  const [header, setHeader] = useState<Header>(() => ({
    customerName: data.header.customerName ?? "",
    customerPhone: data.header.customerPhone ?? "",
    city: data.header.city ?? "",
    address: data.header.address ?? "",
    formDate: data.header.formDate ?? data.visitDate ?? "",
    productionTermDays: data.header.productionTermDays ? String(data.header.productionTermDays) : "",
    installationRequired: data.header.installationRequired,
    measurerNotes: data.header.measurerNotes ?? "",
  }));
  const [rows, setRows] = useState<Row[]>(() => (data.doors.length ? data.doors : [emptyDoor()]).map(toRow));
  // фото и файлы дверей (по id): что уже было у замера и что загрузили сейчас
  const [doorFiles, setDoorFiles] = useState(() => new Map(data.doorFiles.map((f) => [f.id, f])));
  const doors = rows.map((r) => r.door);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [draftOpen, setDraftOpen] = useState(true);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [doorErrors, setDoorErrors] = useState<Record<number, DoorErrors>>({});
  const [showMissing, setShowMissing] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const scrollTo = useRef<string | null>(null);

  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => writeDraft(data.id, rows.map((r) => r.door)), 600);
    return () => clearTimeout(t);
  }, [dirty, rows, data.id]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    if (!scrollTo.current) return;
    document.getElementById(scrollTo.current)?.scrollIntoView({ behavior: "smooth", block: "start" });
    scrollTo.current = null;
  });

  const setH = <K extends keyof Header>(k: K, v: Header[K]) => {
    setHeader((h) => ({ ...h, [k]: v }));
    setDirty(true);
  };
  const updateRows = (next: Row[]) => {
    setRows(next);
    setDirty(true);
    if (Object.keys(doorErrors).length) setDoorErrors(doorErrorsOf(next.map((r) => r.door)) ?? {});
  };
  const addDoor = (after: number, door: Door) => {
    updateRows([...rows.slice(0, after + 1), toRow(door), ...rows.slice(after + 1)]);
    scrollTo.current = `door-${after + 1}-card`;
  };

  const headerMissing = [
    !header.customerName.trim() && "имя",
    !header.customerPhone.trim() && "телефон",
    !header.formDate && "дата",
    !header.address.trim() && "адрес",
    !header.productionTermDays && "срок изготовления",
    header.installationRequired === null && "установка",
  ].filter(Boolean) as string[];
  const incompleteDoors = doors.map((d, i) => ({ i, missing: doorMissing(d) })).filter((x) => x.missing.length);

  async function save(): Promise<number | null> {
    const errs = doorErrorsOf(doors);
    if (errs) {
      setDoorErrors(errs);
      const first = Number(Object.keys(errs)[0]);
      document.getElementById(`door-${first}-card`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      toast.show(`Проверьте дверь ${first + 1}: ${Object.values(errs[first] ?? {})[0] ?? "ошибка в данных"}`, "error");
      return null;
    }
    setDoorErrors({});
    setFieldErrors({});
    const r = await saveMeasurementFormAction({
      measurementId: data.id,
      version,
      header: {
        customerName: header.customerName,
        customerPhone: header.customerPhone,
        city: header.city || null,
        address: header.address || null,
        formDate: header.formDate || null,
        productionTermDays: header.productionTermDays ? Number(header.productionTermDays) : null,
        installationRequired: header.installationRequired,
        measurerNotes: header.measurerNotes || null,
      },
      doors,
    });
    if (!r.ok) {
      const fe: Record<string, string> = {};
      for (const [k, v] of Object.entries(r.fieldErrors ?? {})) fe[k.replace(/^header\./, "")] = v[0] ?? "";
      setFieldErrors(fe);
      toast.show(r.error === "conflict" ? "Бланк только что изменил другой сотрудник. Обновите страницу — ваши двери сохранены в черновике." : r.message, "error");
      return null;
    }
    setVersion(r.data.version);
    setDirty(false);
    setSavedAt(nowMs());
    setDraftOpen(false);
    dropDraft(data.id);
    return r.data.version;
  }

  function onSave() {
    startTransition(async () => {
      if ((await save()) !== null) {
        toast.show("Бланк сохранён", "success");
        router.refresh();
      }
    });
  }

  function onComplete() {
    setShowMissing(true);
    if (!doors.length) {
      toast.show("Добавьте в бланк хотя бы одну дверь", "error");
      return;
    }
    if (headerMissing.length) {
      document.getElementById("mf-header")?.scrollIntoView({ behavior: "smooth", block: "start" });
      toast.show(`Заполните в шапке: ${headerMissing.join(", ")}`, "error");
      return;
    }
    const firstIncomplete = incompleteDoors[0];
    if (firstIncomplete) {
      document.getElementById(`door-${firstIncomplete.i}-card`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      toast.show(`Дверь ${firstIncomplete.i + 1}: укажите ${firstIncomplete.missing.join(", ")}`, "error");
      return;
    }
    setConfirmOpen(true);
  }

  function confirmComplete() {
    startTransition(async () => {
      // сохраняем всегда: на сервере должно быть ровно то, что видит замерщик (в т. ч. дата по умолчанию)
      const v = await save();
      if (v === null) {
        setConfirmOpen(false);
        return;
      }
      const r = await completeMeasurementAction({ measurementId: data.id, version: v });
      setConfirmOpen(false);
      if (!r.ok) {
        toast.show(r.message, "error");
        return;
      }
      dropDraft(data.id);
      toast.show("Замер выполнен — бланк передан менеджеру", "success");
      router.refresh();
    });
  }

  const err = (k: string) => fieldErrors[k];
  const miss = (cond: boolean) => (showMissing && cond ? true : undefined);

  return (
    <div className="space-y-4">
      {draftOpen ? (
        <DraftBanner
          id={data.id}
          serverDoors={data.doors}
          onRestore={(d) => {
            setRows((d.length ? d : [emptyDoor()]).map(toRow));
            setDirty(true);
            setDraftOpen(false);
          }}
          onDismiss={() => setDraftOpen(false)}
        />
      ) : null}

      <Card id="mf-header" className="scroll-mt-20">
        <CardHeader
          eyebrow="Бланк замера"
          title="Шапка"
          actions={showMissing && headerMissing.length ? <span className="text-xs font-semibold text-danger">Не заполнено: {headerMissing.join(", ")}</span> : null}
        />
        <div className="p-5">
          <dl className="mb-4 grid grid-cols-2 gap-3">
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Номер CRM</dt>
              <dd className="mt-1 font-semibold">{data.dealNumber ? formatDealNumber(data.dealNumber) : "—"}</dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Кол-во дверей</dt>
              <dd className="mt-1 font-semibold">{doors.length} — по бланку</dd>
            </div>
          </dl>
          <div className={cn("grid gap-x-4", layout === "crm" && "sm:grid-cols-2")}>
            <Field label="Дата" htmlFor="mf-date" error={err("formDate")}>
              <Input id="mf-date" type="date" value={header.formDate} onChange={(e) => setH("formDate", e.target.value)} aria-invalid={miss(!header.formDate)} />
            </Field>
            <Field label="Имя клиента" htmlFor="mf-name" error={err("customerName")}>
              <Input id="mf-name" maxLength={120} value={header.customerName} onChange={(e) => setH("customerName", e.target.value)} aria-invalid={miss(!header.customerName.trim())} />
            </Field>
            <Field label="Телефон" htmlFor="mf-phone" error={err("customerPhone")}>
              <PhoneInput id="mf-phone" value={header.customerPhone} onChange={(v) => setH("customerPhone", v)} invalid={Boolean(err("customerPhone")) || miss(!header.customerPhone.trim())} />
            </Field>
            <Field label="Город" htmlFor="mf-city" error={err("city")}>
              <Input id="mf-city" maxLength={80} value={header.city} onChange={(e) => setH("city", e.target.value)} />
            </Field>
            <Field label="Адрес" htmlFor="mf-address" error={err("address")} className={layout === "crm" ? "sm:col-span-2" : undefined}>
              <Input
                id="mf-address"
                maxLength={500}
                value={header.address}
                onChange={(e) => setH("address", e.target.value)}
                placeholder="Улица, дом, квартира"
                aria-invalid={miss(!header.address.trim())}
              />
            </Field>
            <Field label="Срок изготовления, дней" htmlFor="mf-term" error={err("productionTermDays")}>
              <Input
                id="mf-term"
                inputMode="numeric"
                autoComplete="off"
                value={header.productionTermDays}
                onChange={(e) => setH("productionTermDays", e.target.value.replace(/\D/g, "").slice(0, 3))}
                aria-invalid={miss(!header.productionTermDays)}
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {TERM_PRESETS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setH("productionTermDays", String(d))}
                    className={cn(
                      "min-h-8 rounded-pill border px-3 py-1 text-xs font-semibold",
                      header.productionTermDays === String(d) ? "border-accent bg-accent-soft text-accent" : "border-rule text-muted hover:bg-sunken",
                    )}
                  >
                    {d} дн.
                  </button>
                ))}
              </div>
            </Field>
            <div className="mb-4">
              <Eyebrow>Установка</Eyebrow>
              <Segmented
                label="Установка"
                value={header.installationRequired}
                options={[
                  { value: true, label: "Есть" },
                  { value: false, label: "Нет" },
                ]}
                onChange={(v) => setH("installationRequired", v)}
                className={cn(showMissing && header.installationRequired === null && "border-danger")}
              />
            </div>
            <Field label="Примечание замерщика" htmlFor="mf-notes" error={err("measurerNotes")} className={layout === "crm" ? "sm:col-span-2" : undefined}>
              <Textarea id="mf-notes" maxLength={2000} rows={3} value={header.measurerNotes} onChange={(e) => setH("measurerNotes", e.target.value)} />
            </Field>
          </div>
        </div>
      </Card>

      <div className="flex items-end justify-between gap-3 px-1 pt-2">
        <h2 className="font-display text-lg font-semibold tracking-display">
          Двери <span className="text-muted">· {doors.length}</span>
        </h2>
        {showMissing && incompleteDoors.length ? (
          <span className="text-xs font-semibold text-danger">
            Не заполнены: {incompleteDoors.map((x) => x.i + 1).join(", ")}
          </span>
        ) : null}
      </div>

      <datalist id="mf-rooms">
        {ROOM_SUGGESTIONS.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>

      {rows.map((r, i) => (
        <DoorCard
          key={r.k}
          index={i}
          door={r.door}
          errors={doorErrors[i]}
          showMissing={showMissing}
          onChange={(nd) => updateRows(rows.map((x) => (x.k === r.k ? { k: r.k, door: nd } : x)))}
          onRemove={() => updateRows(rows.filter((x) => x.k !== r.k))}
          onCopy={() => addDoor(i, copyDoor(r.door))}
          measurementId={data.id}
          files={doorFiles}
          onFileUploaded={(f) => setDoorFiles((m) => new Map(m).set(f.id, f))}
          onFilesChange={(update) => {
            setRows((prev) => prev.map((x) => (x.k === r.k ? { k: x.k, door: { ...x.door, files: update(x.door.files) } } : x)));
            setDirty(true);
          }}
        />
      ))}

      <button
        type="button"
        onClick={() => {
          const last = doors.at(-1);
          addDoor(doors.length - 1, last ? copyDoor(last) : emptyDoor());
        }}
        disabled={doors.length >= 200}
        className="flex min-h-14 w-full items-center justify-center gap-2 rounded-lg border border-dashed border-rule-strong text-sm font-semibold text-muted hover:bg-raised hover:text-ink disabled:opacity-50"
      >
        <span aria-hidden="true" className="text-lg leading-none">
          +
        </span>
        Добавить дверь
      </button>
      <p className="px-1 text-xs text-subtle">Новая дверь берёт настройки предыдущей (открывание, фурнитура, кромка, покрытие) — останется ввести помещение и размеры.</p>

      <div
        className={cn(
          "sticky z-20 -mx-4 flex items-center justify-between gap-3 border-t border-rule bg-canvas/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-lg sm:border",
          layout === "crm" ? "bottom-[57px] lg:bottom-0" : "bottom-0",
        )}
      >
        <span className="min-w-0 text-xs text-muted" aria-live="polite">
          {dirty ? "Не сохранено" : savedAt ? `Сохранено в ${timeOf(savedAt)}` : "Сохранено"}
        </span>
        <span className="flex shrink-0 gap-2">
          <Button variant="secondary" onClick={onSave} loading={pending && !confirmOpen} disabled={pending || !dirty}>
            Сохранить
          </Button>
          {canComplete ? (
            <Button onClick={onComplete} disabled={pending}>
              Замер выполнен
            </Button>
          ) : null}
        </span>
      </div>

      <Dialog open={confirmOpen} onClose={() => setConfirmOpen(false)} title="Замер выполнен?">
        <p className="text-sm">
          В бланке {doors.length} {plural(doors.length, "дверь", "двери", "дверей")}. После отметки бланк нельзя изменить: количество дверей, срок и установка перейдут в
          сделку, а сделка — в этап «Замер выполнен».
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirmOpen(false)} disabled={pending}>
            Вернуться
          </Button>
          <Button onClick={confirmComplete} loading={pending}>
            Да, замер выполнен
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
