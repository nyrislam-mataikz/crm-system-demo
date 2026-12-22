"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Eyebrow, Input, Textarea } from "@/components/ui/field";
import { Chip, Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/cn";
import {
  CASINGS,
  CASING_LABEL,
  CASING_WIDTH_PRESETS,
  COATINGS,
  COATING_LABEL,
  EDGES,
  EDGE_COLORS,
  EDGE_COLOR_LABEL,
  EDGE_LABEL,
  DOOR_FILES_MAX,
  HARDWARE,
  HINGE_PRESETS,
  HINGES_MAX,
  HARDWARE_LABEL,
  LEAVES,
  LEAVES_LABEL,
  OPENINGS,
  OPENING_LABEL,
  TRANSOMS,
  TRANSOM_LABEL,
  type Door,
} from "@/lib/domain/measurement-form";
import { useToast } from "@/components/ui/toast";
import { ImageLightbox } from "@/components/ui/zoom-image";
import type { DoorFileDTO } from "@/lib/server/deal-files";
import { DoorPreview, type SceneField } from "./door-preview";
import { OpeningIcon } from "./opening-icon";

export type DoorErrors = Partial<Record<keyof Door, string>>;

const toMm = (raw: string): number | null => {
  const digits = raw.replace(/\D/g, "").slice(0, 5);
  return digits === "" ? null : Number(digits);
};

function MmInput({
  id,
  label,
  value,
  onChange,
  range,
  error,
  invalid,
  warn,
  disabled,
  autoFocus,
}: {
  id: string;
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  range: string;
  error?: string;
  invalid?: boolean;
  /** подсказка под полем — предупреждение (например, фрамуга выше потолка) */
  warn?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <div className="min-w-0">
      <Eyebrow htmlFor={id}>{label}</Eyebrow>
      <div className="relative">
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          enterKeyHint="next"
          autoFocus={autoFocus}
          value={value ?? ""}
          onChange={(e) => onChange(toMm(e.target.value))}
          aria-invalid={Boolean(error) || invalid}
          aria-describedby={error ? `${id}-error` : `${id}-range`}
          disabled={disabled}
          className="pr-10 tabular-nums placeholder:text-sm"
        />
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-subtle">мм</span>
      </div>
      {/* допустимые значения — под полем: внутри поля (placeholder) они обрезались на узком экране телефона */}
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-xs text-danger" role="alert">
          {error}
        </p>
      ) : (
        <p id={`${id}-range`} className={cn("mt-1 text-xs", warn ? "font-semibold text-danger" : "text-subtle")}>
          {range}
        </p>
      )}
    </div>
  );
}

/** Какое поле открывает нажатие на подпись в 3D-эскизе. */
const FIELD_ID: Record<SceneField, string> = {
  width: "width",
  height: "height",
  ceiling: "ceiling",
  wall: "wall",
  transom: "transom-h",
  extension: "ext",
  casing: "casing-w",
  opening: "opening",
};

const fileUrl = (id: string) => `/api/deals/files/${id}`;

/**
 * Фото и файлы двери: снимок проёма, стены, эскиз. Загружаются сразу (к замеру), в двери — их список; «✕» убирает файл
 * из этой двери (сам файл остаётся в сделке). Копия двери получает те же файлы.
 */
function DoorFiles({
  measurementId,
  doorLabel,
  ids,
  files,
  onChange,
  onUploaded,
  disabled,
}: {
  measurementId: string;
  doorLabel: string;
  ids: string[];
  files: ReadonlyMap<string, DoorFileDTO>;
  /** изменить список от актуального состояния бланка (загрузка идёт, пока замерщик правит другие поля) */
  onChange: (update: (ids: string[]) => string[]) => void;
  onUploaded: (f: DoorFileDTO) => void;
  disabled?: boolean;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(0);
  const [view, setView] = useState<DoorFileDTO | null>(null);

  async function upload(list: FileList | null) {
    const picked = Array.from(list ?? []).slice(0, Math.max(0, DOOR_FILES_MAX - ids.length));
    if (!picked.length) return;
    setBusy(picked.length);
    for (const raw of picked) {
      try {
        const { prepareImage } = await import("@/components/inbox/compress");
        const f = await prepareImage(raw);
        const form = new FormData();
        form.set("file", f);
        const res = await fetch(`/api/measurements/${measurementId}/files`, { method: "POST", body: form });
        const body = (await res.json().catch(() => ({}))) as DoorFileDTO & { message?: string };
        if (!res.ok) throw new Error(body.message ?? "Не удалось загрузить файл.");
        onUploaded(body);
        onChange((cur) => (cur.includes(body.id) || cur.length >= DOOR_FILES_MAX ? cur : [...cur, body.id]));
      } catch (e) {
        toast.show(`«${raw.name}»: ${e instanceof Error ? e.message : "не удалось загрузить"}`, "error");
      }
      setBusy((n) => n - 1);
    }
    if (input.current) input.current.value = "";
  }

  return (
    <div>
      <Eyebrow>Фото и файлы двери</Eyebrow>
      <div className="flex flex-wrap gap-2">
        {ids.map((id) => {
          const f = files.get(id);
          const image = f ? /^image\/(jpeg|png|gif|webp)$/.test(f.mime) : false;
          return (
            <div key={id} className="relative">
              <button
                type="button"
                onClick={() => (image && f ? setView(f) : window.open(fileUrl(id), "_blank", "noopener"))}
                className="flex size-20 items-center justify-center overflow-hidden rounded-md border border-rule bg-sunken text-xs font-semibold text-muted hover:ring-2 hover:ring-accent"
                aria-label={`Открыть: ${f?.filename ?? "файл"}`}
              >
                {image ? (
                  // eslint-disable-next-line @next/next/no-img-element -- файл по временной ссылке хранилища
                  <img src={fileUrl(id)} alt="" loading="lazy" className="size-full object-cover" />
                ) : (
                  <span className="px-1 text-center">{f?.filename?.split(".").pop()?.toUpperCase() ?? "ФАЙЛ"}</span>
                )}
              </button>
              {disabled ? null : (
                <button
                  type="button"
                  onClick={() => onChange((cur) => cur.filter((x) => x !== id))}
                  className="absolute -right-1.5 -top-1.5 inline-flex size-6 items-center justify-center rounded-pill border border-rule bg-raised text-xs text-muted shadow-xs hover:text-danger"
                  aria-label={`Убрать файл из двери ${doorLabel}`}
                >
                  ✕
                </button>
              )}
            </div>
          );
        })}
        {disabled || ids.length >= DOOR_FILES_MAX ? null : (
          <>
            <input
              ref={input}
              type="file"
              multiple
              accept="image/*,application/pdf"
              className="sr-only"
              aria-label={`Добавить фото к двери ${doorLabel}`}
              onChange={(e) => void upload(e.target.files)}
            />
            <button
              type="button"
              onClick={() => input.current?.click()}
              disabled={busy > 0}
              className="flex size-20 flex-col items-center justify-center gap-0.5 rounded-md border border-dashed border-rule-strong text-xs font-semibold text-accent hover:bg-accent-soft disabled:opacity-60"
            >
              <span className="text-xl leading-none">{busy > 0 ? "…" : "+"}</span>
              {busy > 0 ? `Загрузка (${busy})` : "Фото"}
            </button>
          </>
        )}
      </div>
      {view ? <ImageLightbox src={fileUrl(view.id)} alt={view.filename ?? "Фото двери"} onClose={() => setView(null)} /> : null}
    </div>
  );
}

const EXT_KEYS = ["extension_left_mm", "extension_top_mm", "extension_right_mm"] as const;

/** Одна дверь бланка замерщика: те же пункты, что на бумажном бланке, — крупно, под палец, с живым 3D-эскизом. */
export function DoorCard({
  index,
  door,
  onChange,
  onRemove,
  onCopy,
  errors,
  showMissing,
  disabled,
  measurementId,
  files,
  onFileUploaded,
  onFilesChange,
}: {
  index: number;
  door: Door;
  onChange: (d: Door) => void;
  onRemove: () => void;
  onCopy: () => void;
  errors?: DoorErrors;
  showMissing: boolean;
  disabled?: boolean;
  measurementId: string;
  /** фото и файлы дверей замера (по id) */
  files: ReadonlyMap<string, DoorFileDTO>;
  onFileUploaded: (f: DoorFileDTO) => void;
  onFilesChange: (update: (ids: string[]) => string[]) => void;
}) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  useEffect(() => {
    if (!confirmRemove) return;
    const t = setTimeout(() => setConfirmRemove(false), 3000);
    return () => clearTimeout(t);
  }, [confirmRemove]);

  const set = <K extends keyof Door>(k: K, v: Door[K]) => onChange({ ...door, [k]: v });
  const id = (k: string) => `door-${index}-${k}`;
  const n = index + 1;

  // добор: обычно одинаковый со всех сторон, при кривых стенах — по сторонам
  const ext = EXT_KEYS.map((k) => door[k]);
  const anyExt = ext.some((v) => v !== null);
  const [extOnLocal, setExtOnLocal] = useState(anyExt);
  const [perSideLocal, setPerSideLocal] = useState(false);
  const extOn = anyExt || extOnLocal;
  const perSide = perSideLocal || (anyExt && !ext.every((v) => v === ext[0]));
  const setExtAll = (v: number | null) =>
    onChange({ ...door, extension_left_mm: v, extension_top_mm: v, extension_right_mm: v, extension_height_mm: v === null ? null : door.extension_height_mm });
  // петли: 2, 3, 4 кнопками, иначе — своё число
  const [hingesOwn, setHingesOwn] = useState(door.hinges !== null && !(HINGE_PRESETS as readonly number[]).includes(door.hinges));

  const rest =
    door.ceiling_mm !== null && door.height_mm !== null && door.transom_height_mm !== null ? door.ceiling_mm - door.height_mm - door.transom_height_mm : null;
  const transomHint = rest === null ? "50–3000" : rest < 0 ? `выше потолка на ${-rest} мм` : `до потолка останется ${rest} мм`;

  function focusField(f: SceneField) {
    const el = document.getElementById(id(FIELD_ID[f]));
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    if (el instanceof HTMLInputElement) el.focus({ preventScroll: true });
  }

  return (
    <section id={id("card")} aria-labelledby={id("title")} className="scroll-mt-20 rounded-lg border border-rule bg-raised">
      <header className="flex items-center justify-between gap-2 border-b border-rule py-2.5 pl-4 pr-2">
        <h3 id={id("title")} className="min-w-0 truncate font-display text-base font-semibold tracking-display">
          Дверь {n}
          {door.room ? <span className="font-sans font-normal text-muted"> · {door.room}</span> : null}
        </h3>
        {disabled ? null : (
          <div className="flex shrink-0 gap-1">
            <Button variant="ghost" size="sm" onClick={onCopy} title="Добавить следующую дверь — точную копию этой, с размерами и фото">
              Копия
            </Button>
            <Button
              variant={confirmRemove ? "danger" : "ghost"}
              size="sm"
              onClick={() => (confirmRemove ? onRemove() : setConfirmRemove(true))}
              aria-label={confirmRemove ? `Точно удалить дверь ${n}?` : `Удалить дверь ${n}`}
            >
              {confirmRemove ? "Удалить?" : "Удалить"}
            </Button>
          </div>
        )}
      </header>

      <fieldset disabled={disabled} className="space-y-5 p-4">
        <DoorPreview door={door} title={`Дверь ${n}${door.room ? ` · ${door.room}` : ""}`} onFocus={focusField} />

        <div>
          <Eyebrow htmlFor={id("room")}>Помещение</Eyebrow>
          <Input
            id={id("room")}
            list="mf-rooms"
            maxLength={80}
            value={door.room ?? ""}
            onChange={(e) => set("room", e.target.value || null)}
            placeholder="Спальня, ванная…"
            aria-invalid={Boolean(errors?.room)}
          />
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <MmInput
            id={id("width")}
            label="Ширина"
            value={door.width_mm}
            onChange={(v) => set("width_mm", v)}
            range="200–4000"
            error={errors?.width_mm}
            invalid={showMissing && door.width_mm === null}
          />
          <MmInput
            id={id("height")}
            label="Высота"
            value={door.height_mm}
            onChange={(v) => set("height_mm", v)}
            range="500–5000"
            error={errors?.height_mm}
            invalid={showMissing && door.height_mm === null}
          />
          <MmInput id={id("ceiling")} label="Потолок" value={door.ceiling_mm} onChange={(v) => set("ceiling_mm", v)} range="до 10000" error={errors?.ceiling_mm} />
          <MmInput id={id("wall")} label="Ширина стены" value={door.wall_width_mm} onChange={(v) => set("wall_width_mm", v)} range="толщина, 50–1000" error={errors?.wall_width_mm} />
        </div>

        <div>
          <Eyebrow>Створки</Eyebrow>
          <Segmented variant="chips" label={`Створки, дверь ${n}`} value={door.leaves} options={LEAVES.map((v) => ({ value: v, label: LEAVES_LABEL[v] }))} onChange={(v) => set("leaves", v)} />
        </div>

        <div id={id("opening")} className="scroll-mt-24">
          <Eyebrow>Открывание</Eyebrow>
          <div role="radiogroup" aria-label={`Открывание, дверь ${n}`} className="grid grid-cols-2 gap-2">
            {OPENINGS.map((o) => {
              const checked = door.opening === o;
              return (
                <button
                  key={o}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  onClick={() => set("opening", o)}
                  className={cn(
                    "flex min-h-16 items-center gap-3 rounded-sm border p-2.5 text-left transition-colors disabled:opacity-60",
                    checked ? "border-accent bg-accent-soft text-accent" : "border-rule text-ink hover:bg-sunken",
                    showMissing && door.opening === null && "border-danger",
                  )}
                >
                  <OpeningIcon opening={o} className="size-11 shrink-0" />
                  <span className="min-w-0 text-sm leading-tight">
                    <span className="block font-semibold">{OPENING_LABEL[o].side}</span>
                    <span className="block">{OPENING_LABEL[o].way}</span>
                    <span className={cn("block text-xs", checked ? "text-accent" : "text-subtle")}>{OPENING_LABEL[o].kind}</span>
                  </span>
                </button>
              );
            })}
          </div>
          {showMissing && door.opening === null ? <p className="mt-1 text-xs text-danger">Выберите открывание</p> : null}
        </div>

        <div className="space-y-3">
          <div>
            <Eyebrow>Фрамуга</Eyebrow>
            <Segmented
              variant="chips"
              label={`Фрамуга, дверь ${n}`}
              value={door.transom}
              options={TRANSOMS.map((v) => ({ value: v, label: TRANSOM_LABEL[v] }))}
              onChange={(v) =>
                onChange({
                  ...door,
                  transom: v,
                  transom_height_mm: v === "none" ? null : door.transom_height_mm,
                  transom_width_mm: v === "none" ? null : door.transom_width_mm,
                })
              }
            />
          </div>
          {door.transom !== "none" ? (
            <div className="grid max-w-[23rem] grid-cols-2 gap-2">
              <MmInput
                id={id("transom-h")}
                label="Высота фрамуги"
                value={door.transom_height_mm}
                onChange={(v) => set("transom_height_mm", v)}
                range={transomHint}
                warn={rest !== null && rest < 0}
                error={errors?.transom_height_mm}
              />
              <MmInput
                id={id("transom-w")}
                label="Ширина фрамуги"
                value={door.transom_width_mm}
                onChange={(v) => set("transom_width_mm", v)}
                range="пусто — как проём"
                error={errors?.transom_width_mm}
              />
            </div>
          ) : null}
        </div>

        <div>
          <Eyebrow>Доборка</Eyebrow>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              variant="chips"
              label={`Доборка, дверь ${n}`}
              value={extOn}
              options={[
                { value: false, label: "Нет" },
                { value: true, label: "Есть" },
              ]}
              onChange={(v) => {
                setExtOnLocal(v);
                if (!v) {
                  setPerSideLocal(false);
                  setExtAll(null);
                }
              }}
            />
            {extOn ? (
              <Chip
                checked={perSide}
                onChange={(v) => {
                  setPerSideLocal(v);
                  // обратно к одному числу: берём то, что уже введено слева
                  if (!v) setExtAll(door.extension_left_mm ?? door.extension_top_mm ?? door.extension_right_mm);
                }}
              >
                Разная по сторонам
              </Chip>
            ) : null}
          </div>
          {extOn ? (
            perSide ? (
              <div className="mt-3 grid grid-cols-3 gap-2">
                <MmInput id={id("ext")} label="Слева" value={door.extension_left_mm} onChange={(v) => set("extension_left_mm", v)} range="1–1000" error={errors?.extension_left_mm} />
                <MmInput id={id("ext-top")} label="Сверху" value={door.extension_top_mm} onChange={(v) => set("extension_top_mm", v)} range="1–1000" error={errors?.extension_top_mm} />
                <MmInput id={id("ext-right")} label="Справа" value={door.extension_right_mm} onChange={(v) => set("extension_right_mm", v)} range="1–1000" error={errors?.extension_right_mm} />
              </div>
            ) : (
              <div className="mt-3 max-w-[11rem]">
                <MmInput
                  id={id("ext")}
                  label="Ширина добора"
                  value={door.extension_left_mm}
                  onChange={setExtAll}
                  range="1–1000, со всех сторон"
                  error={errors?.extension_left_mm ?? errors?.extension_top_mm ?? errors?.extension_right_mm}
                  autoFocus={!anyExt}
                />
              </div>
            )
          ) : null}
          {extOn && anyExt ? (
            <div className="mt-2 max-w-[11rem]">
              <MmInput
                id={id("ext-h")}
                label="Высота добора"
                value={door.extension_height_mm}
                onChange={(v) => set("extension_height_mm", v)}
                range="100–5000"
                error={errors?.extension_height_mm}
              />
            </div>
          ) : null}
        </div>

        <div className="grid gap-x-4 gap-y-3 sm:grid-cols-[auto_minmax(0,11rem)]">
          <div>
            <Eyebrow>Наличник</Eyebrow>
            <Segmented
              variant="chips"
              label={`Наличник, дверь ${n}`}
              value={door.casing}
              options={CASINGS.map((v) => ({ value: v, label: CASING_LABEL[v] }))}
              onChange={(v) =>
                onChange({
                  ...door,
                  casing: v,
                  casing_width_mm: v === "none" ? null : door.casing_width_mm,
                  casing_height_mm: v === "none" ? null : door.casing_height_mm,
                })
              }
            />
          </div>
          {door.casing !== "none" ? (
            <div>
              <MmInput id={id("casing-w")} label="Ширина наличника" value={door.casing_width_mm} onChange={(v) => set("casing_width_mm", v)} range="30–300" error={errors?.casing_width_mm} />
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {CASING_WIDTH_PRESETS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => set("casing_width_mm", w)}
                    className={cn(
                      "min-h-8 rounded-pill border px-3 py-1 text-xs font-semibold",
                      door.casing_width_mm === w ? "border-accent bg-accent-soft text-accent" : "border-rule text-muted hover:bg-sunken",
                    )}
                  >
                    {w}
                  </button>
                ))}
              </div>
              <div className="mt-2">
                <MmInput
                  id={id("casing-h")}
                  label="Высота наличника"
                  value={door.casing_height_mm}
                  onChange={(v) => set("casing_height_mm", v)}
                  range="100–5000"
                  error={errors?.casing_height_mm}
                />
              </div>
            </div>
          ) : null}
        </div>

        <div>
          <Eyebrow>Петли</Eyebrow>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              variant="chips"
              label={`Петли, дверь ${n}`}
              value={hingesOwn ? null : door.hinges}
              options={HINGE_PRESETS.map((v) => ({ value: v as number, label: String(v) }))}
              // повторное нажатие снимает выбор: пункт необязательный
              onChange={(v) => {
                setHingesOwn(false);
                set("hinges", door.hinges === v && !hingesOwn ? null : v);
              }}
            />
            <Chip
              checked={hingesOwn}
              onChange={(v) => {
                setHingesOwn(v);
                if (!v && door.hinges !== null && !(HINGE_PRESETS as readonly number[]).includes(door.hinges)) set("hinges", null);
              }}
            >
              Другое
            </Chip>
            {hingesOwn ? (
              <Input
                id={id("hinges")}
                inputMode="numeric"
                aria-label={`Сколько петель, дверь ${n}`}
                placeholder={`до ${HINGES_MAX}`}
                className="w-24 tabular-nums"
                value={door.hinges ?? ""}
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, "").slice(0, 2);
                  set("hinges", digits === "" ? null : Math.min(Number(digits), HINGES_MAX) || null);
                }}
                autoFocus
              />
            ) : null}
          </div>
          {errors?.hinges ? <p className="mt-1 text-xs text-danger">{errors.hinges}</p> : null}
        </div>

        <div>
          <Eyebrow>Фурнитура</Eyebrow>
          <div className="flex flex-wrap gap-2">
            {HARDWARE.map((k) => (
              <Chip key={k} checked={door[k]} onChange={(v) => set(k, v)}>
                {HARDWARE_LABEL[k]}
              </Chip>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap gap-x-5 gap-y-4">
          <div>
            <Eyebrow>Кромка</Eyebrow>
            <Segmented
              variant="chips"
              label={`Кромка, дверь ${n}`}
              value={door.edge}
              options={EDGES.map((v) => ({ value: v, label: EDGE_LABEL[v] }))}
              onChange={(v) => {
                const edge = door.edge === v ? null : v;
                onChange({ ...door, edge, edge_color: edge === "aluminum" ? door.edge_color : null });
              }}
            />
          </div>
          {door.edge === "aluminum" ? (
            <div>
              <Eyebrow>Цвет кромки</Eyebrow>
              <Segmented
                variant="chips"
                label={`Цвет кромки, дверь ${n}`}
                value={door.edge_color}
                options={EDGE_COLORS.map((v) => ({ value: v, label: EDGE_COLOR_LABEL[v] }))}
                onChange={(v) => set("edge_color", door.edge_color === v ? null : v)}
              />
            </div>
          ) : null}
        </div>

        <div>
          <Eyebrow>Покрытие</Eyebrow>
          <div className="flex flex-wrap gap-2">
            {COATINGS.map((c) => (
              <Chip
                key={c}
                checked={door.coatings.includes(c)}
                onChange={(v) => set("coatings", v ? COATINGS.filter((x) => x === c || door.coatings.includes(x)) : door.coatings.filter((x) => x !== c))}
              >
                {COATING_LABEL[c]}
              </Chip>
            ))}
          </div>
        </div>

        <div>
          <Eyebrow htmlFor={id("code")}>Код цвета / артикул</Eyebrow>
          <Input id={id("code")} maxLength={80} value={door.code ?? ""} onChange={(e) => set("code", e.target.value || null)} placeholder="Например, RAL 9003 или «орех»" />
        </div>

        <DoorFiles
          measurementId={measurementId}
          doorLabel={String(n)}
          ids={door.files}
          files={files}
          onChange={onFilesChange}
          onUploaded={onFileUploaded}
          disabled={disabled}
        />

        <div>
          <Eyebrow htmlFor={id("notes")}>Примечание</Eyebrow>
          <Textarea id={id("notes")} maxLength={500} rows={2} className="min-h-16" value={door.notes ?? ""} onChange={(e) => set("notes", e.target.value || null)} />
        </div>
      </fieldset>
    </section>
  );
}
