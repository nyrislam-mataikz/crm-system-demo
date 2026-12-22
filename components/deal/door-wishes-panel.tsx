"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type KeyboardEvent } from "react";
import { addDoorWishAction, deleteDoorWishAction, updateDoorWishAction } from "@/app/(crm)/deals/actions";
import { OpeningIcon } from "@/components/measurements/opening-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Eyebrow, Input, Textarea } from "@/components/ui/field";
import { Chip, Segmented } from "@/components/ui/segmented";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  WISH_HEIGHT_PRESETS,
  WISH_MM_MIN,
  WISH_QTY_MAX,
  WISH_WIDTH_PRESETS,
  cmToMm,
  doorsWord,
  emptyWish,
  normalizeWishSizes,
  wishExtrasFilled,
  wishSummary,
  wishesTotalQty,
  type DoorWishDTO,
} from "@/lib/domain/door-wishes";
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
  HARDWARE,
  HARDWARE_LABEL,
  LEAVES,
  LEAVES_LABEL,
  OPENINGS,
  OPENING_LABEL,
  ROOM_SUGGESTIONS,
  TRANSOMS,
  TRANSOM_LABEL,
  doorSchema,
  type Door,
} from "@/lib/domain/measurement-form";

type Draft = { qty: number; door: Door };
type Errors = Partial<Record<keyof Door, string>>;

const toNum = (raw: string): number | null => {
  const digits = raw.replace(/\D/g, "").slice(0, 5);
  return digits === "" ? null : Number(digits);
};

/** Ошибки по полям — та же проверка, что на сервере и в базе (размеры в допустимых пределах). */
function validate(door: Door): Errors {
  const r = doorSchema.safeParse(door);
  if (r.success) return {};
  const out: Errors = {};
  for (const issue of r.error.issues) {
    const k = issue.path[0] as keyof Door | undefined;
    if (k && !out[k]) out[k] = issue.message;
  }
  return out;
}

/** Поле размера в мм: можно ввести в сантиметрах — при выходе из поля переведём («80» → 800). Под полем — частые размеры. */
function SizeField({
  id,
  label,
  value,
  onChange,
  min,
  presets,
  error,
  autoFocus,
}: {
  id: string;
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  min: number;
  presets?: readonly number[];
  error?: string;
  autoFocus?: boolean;
}) {
  return (
    <div className="min-w-0">
      <Eyebrow htmlFor={id}>{label}</Eyebrow>
      <div className="relative max-w-[11rem]">
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          autoFocus={autoFocus}
          value={value ?? ""}
          onChange={(e) => onChange(toNum(e.target.value))}
          onBlur={() => {
            const mm = cmToMm(value, min);
            if (mm !== value) onChange(mm);
          }}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
          className="pr-10 tabular-nums"
        />
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-subtle">мм</span>
      </div>
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-xs text-danger" role="alert">
          {error}
        </p>
      ) : null}
      {presets ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => onChange(value === p ? null : p)}
              className={cn(
                "min-h-8 rounded-pill border px-2.5 py-1 text-xs font-semibold tabular-nums",
                value === p ? "border-accent bg-accent-soft text-accent" : "border-rule text-muted hover:bg-sunken hover:text-ink",
              )}
            >
              {p}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Количество одинаковых дверей: − 3 + (можно и напечатать). */
function QtyStepper({ id, value, onChange }: { id: string; value: number; onChange: (v: number) => void }) {
  const clamp = (n: number) => Math.min(WISH_QTY_MAX, Math.max(1, n));
  const btn = "inline-flex size-10 items-center justify-center rounded-sm border border-rule text-lg font-semibold text-muted hover:bg-sunken hover:text-ink disabled:opacity-40";
  return (
    <div>
      <Eyebrow htmlFor={id}>Сколько дверей</Eyebrow>
      <div className="flex items-center gap-1.5">
        <button type="button" className={btn} onClick={() => onChange(clamp(value - 1))} disabled={value <= 1} aria-label="Меньше">
          −
        </button>
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          value={String(value)}
          onChange={(e) => onChange(clamp(toNum(e.target.value) ?? 1))}
          className="w-14 text-center tabular-nums"
        />
        <button type="button" className={btn} onClick={() => onChange(clamp(value + 1))} disabled={value >= WISH_QTY_MAX} aria-label="Больше">
          +
        </button>
      </div>
    </div>
  );
}

/** Форма одного пожелания: главное — сразу, остальное — под «Ещё параметры». Всё необязательно. */
function WishEditor({
  idPrefix,
  value,
  onChange,
  errors,
  autoFocus,
}: {
  idPrefix: string;
  value: Draft;
  onChange: (d: Draft) => void;
  errors: Errors;
  autoFocus: boolean;
}) {
  const door = value.door;
  const set = <K extends keyof Door>(k: K, v: Door[K]) => onChange({ ...value, door: { ...door, [k]: v } });
  const id = (k: string) => `${idPrefix}-${k}`;
  const extras = wishExtrasFilled(door);
  const [moreOpen, setMoreOpen] = useState(extras.length > 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div className="min-w-[12rem] flex-1">
          <Eyebrow htmlFor={id("room")}>Помещение</Eyebrow>
          <Input
            id={id("room")}
            list="dw-rooms"
            maxLength={80}
            autoFocus={autoFocus}
            value={door.room ?? ""}
            onChange={(e) => set("room", e.target.value || null)}
            placeholder="Спальня, ванная, все комнаты…"
          />
        </div>
        <QtyStepper id={id("qty")} value={value.qty} onChange={(qty) => onChange({ ...value, qty })} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <SizeField
          id={id("width")}
          label="Ширина"
          value={door.width_mm}
          onChange={(v) => set("width_mm", v)}
          min={WISH_MM_MIN.width_mm}
          presets={WISH_WIDTH_PRESETS}
          error={errors.width_mm}
        />
        <SizeField
          id={id("height")}
          label="Высота"
          value={door.height_mm}
          onChange={(v) => set("height_mm", v)}
          min={WISH_MM_MIN.height_mm}
          presets={WISH_HEIGHT_PRESETS}
          error={errors.height_mm}
        />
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
        <Eyebrow>Открывание</Eyebrow>
        <div role="radiogroup" aria-label="Открывание" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {OPENINGS.map((o) => {
            const checked = door.opening === o;
            return (
              <button
                key={o}
                type="button"
                role="radio"
                aria-checked={checked}
                // повторное нажатие снимает выбор: клиент мог ещё не решить
                onClick={() => set("opening", checked ? null : o)}
                className={cn(
                  "flex items-center gap-2 rounded-sm border px-2 py-1.5 text-left text-sm transition-colors",
                  checked ? "border-accent bg-accent-soft text-accent" : "border-rule text-ink hover:bg-sunken",
                )}
              >
                <OpeningIcon opening={o} className="size-8 shrink-0" />
                <span className="leading-tight">
                  {OPENING_LABEL[o].side}
                  <br />
                  {OPENING_LABEL[o].way}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-accent hover:underline"
        >
          {moreOpen ? "▾" : "▸"} Ещё параметры
          {!moreOpen && extras.length ? <span className="font-normal text-muted">· {extras.join(", ")}</span> : null}
          {!moreOpen && !extras.length ? <span className="font-normal text-subtle">· створки, фрамуга, наличник, кромка, фурнитура, петли</span> : null}
        </button>
        {moreOpen ? (
          <div className="mt-3 space-y-4 rounded-md border border-rule bg-raised p-4">
            <div className="flex flex-wrap gap-x-6 gap-y-4">
              <div>
                <Eyebrow>Створки</Eyebrow>
                <Segmented variant="chips" label="Створки" value={door.leaves} options={LEAVES.map((v) => ({ value: v, label: LEAVES_LABEL[v] }))} onChange={(v) => set("leaves", v)} />
              </div>
              <div>
                <Eyebrow>Петли</Eyebrow>
                <Segmented
                  variant="chips"
                  label="Петли"
                  value={door.hinges}
                  options={([2, 3, 4] as const).map((v) => ({ value: v, label: String(v) }))}
                  onChange={(v) => set("hinges", door.hinges === v ? null : v)}
                />
              </div>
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

            <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
              <div>
                <Eyebrow>Кромка</Eyebrow>
                <Segmented
                  variant="chips"
                  label="Кромка"
                  value={door.edge}
                  options={EDGES.map((v) => ({ value: v, label: EDGE_LABEL[v] }))}
                  onChange={(v) => {
                    const edge = door.edge === v ? null : v;
                    onChange({ ...value, door: { ...door, edge, edge_color: edge === "aluminum" ? door.edge_color : null } });
                  }}
                />
              </div>
              {door.edge === "aluminum" ? (
                <div>
                  <Eyebrow>Цвет кромки</Eyebrow>
                  <Segmented
                    variant="chips"
                    label="Цвет кромки"
                    value={door.edge_color}
                    options={EDGE_COLORS.map((v) => ({ value: v, label: EDGE_COLOR_LABEL[v] }))}
                    onChange={(v) => set("edge_color", door.edge_color === v ? null : v)}
                  />
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
              <div>
                <Eyebrow>Фрамуга</Eyebrow>
                <Segmented
                  variant="chips"
                  label="Фрамуга"
                  value={door.transom}
                  options={TRANSOMS.map((v) => ({ value: v, label: TRANSOM_LABEL[v] }))}
                  onChange={(v) => onChange({ ...value, door: { ...door, transom: v, transom_height_mm: v === "none" ? null : door.transom_height_mm } })}
                />
              </div>
              {door.transom !== "none" ? (
                <SizeField id={id("transom-h")} label="Высота фрамуги" value={door.transom_height_mm} onChange={(v) => set("transom_height_mm", v)} min={50} error={errors.transom_height_mm} />
              ) : null}
            </div>

            <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
              <div>
                <Eyebrow>Наличник</Eyebrow>
                <Segmented
                  variant="chips"
                  label="Наличник"
                  value={door.casing}
                  options={CASINGS.map((v) => ({ value: v, label: CASING_LABEL[v] }))}
                  onChange={(v) => onChange({ ...value, door: { ...door, casing: v, casing_width_mm: v === "none" ? null : door.casing_width_mm } })}
                />
              </div>
              {door.casing !== "none" ? (
                <SizeField
                  id={id("casing-w")}
                  label="Ширина наличника"
                  value={door.casing_width_mm}
                  onChange={(v) => set("casing_width_mm", v)}
                  min={30}
                  presets={CASING_WIDTH_PRESETS}
                  error={errors.casing_width_mm}
                />
              ) : null}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <SizeField id={id("ceiling")} label="Потолок" value={door.ceiling_mm} onChange={(v) => set("ceiling_mm", v)} min={WISH_MM_MIN.ceiling_mm} error={errors.ceiling_mm} />
              <div>
                <Eyebrow htmlFor={id("code")}>Цвет / код / артикул</Eyebrow>
                <Input id={id("code")} maxLength={80} value={door.code ?? ""} onChange={(e) => set("code", e.target.value || null)} placeholder="Например, RAL 9003 или «светлый дуб»" />
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div>
        <Eyebrow htmlFor={id("notes")}>Что ещё сказал клиент</Eyebrow>
        <Textarea
          id={id("notes")}
          maxLength={500}
          rows={2}
          className="min-h-16"
          value={door.notes ?? ""}
          onChange={(e) => set("notes", e.target.value || null)}
          placeholder="Например: хочет как на фото в Instagram, бюджет до 150 000 за дверь, срочно к Новому году"
        />
      </div>
    </div>
  );
}

/**
 * Пожелания клиента по дверям: менеджер записывает со слов клиента, что тот хочет (не замер — всё необязательно).
 * Каждая строка — группа одинаковых дверей. «+ Дверь» добавляет строку, «Копия» — такую же для другой комнаты.
 */
export function DoorWishesPanel({ dealId, wishes, canEdit }: { dealId: string; wishes: DoorWishDTO[]; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  // открыта одна форма: новая дверь (id = null) или правка существующей
  const [editing, setEditing] = useState<{ id: string | null; version: number; draft: Draft } | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const total = wishesTotalQty(wishes);

  function open(id: string | null, version: number, draft: Draft) {
    setErrors({});
    setConfirmDelete(null);
    setEditing({ id, version, draft });
  }

  function save() {
    if (!editing) return;
    const door = normalizeWishSizes(editing.draft.door);
    const errs = validate(door);
    setEditing({ ...editing, draft: { ...editing.draft, door } });
    setErrors(errs);
    if (Object.keys(errs).length) return;
    startTransition(async () => {
      const r = editing.id
        ? await updateDoorWishAction({ wishId: editing.id, version: editing.version, qty: editing.draft.qty, door })
        : await addDoorWishAction({ dealId, qty: editing.draft.qty, door });
      if (!r.ok) {
        toast.show(r.error === "conflict" ? "Эти пожелания только что изменил другой сотрудник — обновите страницу" : r.message, "error");
        return;
      }
      setEditing(null);
      router.refresh();
    });
  }

  function remove(id: string) {
    startTransition(async () => {
      const r = await deleteDoorWishAction({ wishId: id });
      setConfirmDelete(null);
      if (!r.ok) {
        toast.show(r.message, "error");
        return;
      }
      if (editing?.id === id) setEditing(null);
      router.refresh();
    });
  }

  // Ctrl/Cmd + Enter — сохранить, Esc — закрыть без сохранения
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      save();
    } else if (e.key === "Escape" && !pending) {
      setEditing(null);
    }
  }

  const editorBlock = (key: string) =>
    editing ? (
      <div key={key} className="space-y-4 bg-sunken/50 p-5" onKeyDown={onKeyDown}>
        <WishEditor
          idPrefix={`dw-${editing.id ?? "new"}`}
          value={editing.draft}
          onChange={(draft) => setEditing({ ...editing, draft })}
          errors={errors}
          autoFocus={editing.id === null}
        />
        <div className="flex flex-wrap gap-2">
          <Button loading={pending} onClick={save}>
            {editing.id ? "Сохранить" : "Добавить"}
          </Button>
          <Button variant="ghost" disabled={pending} onClick={() => setEditing(null)}>
            Отмена
          </Button>
        </div>
      </div>
    ) : null;

  return (
    <Card>
      <CardHeader
        eyebrow="Пожелания клиента"
        title={total ? `Двери · ${doorsWord(total)}` : "Двери"}
        actions={
          canEdit && !editing ? (
            <Button size="sm" variant="secondary" onClick={() => open(null, 0, emptyWish())}>
              + Дверь
            </Button>
          ) : null
        }
      />
      <datalist id="dw-rooms">
        {ROOM_SUGGESTIONS.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>

      {wishes.length ? (
        <ul className="divide-y divide-rule">
          {wishes.map((w, i) => {
            if (editing?.id === w.id) return <li key={w.id}>{editorBlock(w.id)}</li>;
            const summary = wishSummary(1, w.door);
            return (
              <li key={w.id} className="group flex items-start gap-3 px-5 py-3.5">
                <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-pill bg-sunken text-xs font-semibold text-muted">{i + 1}</span>
                <button
                  type="button"
                  disabled={!canEdit || editing !== null}
                  onClick={() => open(w.id, w.version, { qty: w.qty, door: w.door })}
                  className="min-w-0 flex-1 text-left disabled:cursor-default"
                  title={canEdit && !editing ? "Изменить" : undefined}
                >
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-semibold">{w.door.room || "Дверь"}</span>
                    {w.qty > 1 ? <Badge tone="accent">{w.qty} шт</Badge> : null}
                  </span>
                  {summary ? <span className="mt-0.5 block text-sm text-muted">{summary}</span> : null}
                  {w.door.notes ? <span className="mt-1 block whitespace-pre-wrap break-words text-sm italic text-muted">«{w.door.notes}»</span> : null}
                  {!summary && !w.door.notes ? <span className="mt-0.5 block text-sm text-subtle">подробности не записаны</span> : null}
                </button>
                {canEdit && !editing ? (
                  <div className="flex shrink-0 flex-wrap justify-end gap-x-3 text-sm">
                    <button
                      type="button"
                      className="text-muted hover:text-ink"
                      title="Такая же дверь для другой комнаты"
                      onClick={() => open(null, 0, { qty: w.qty, door: { ...w.door, room: null, notes: null } })}
                    >
                      Копия
                    </button>
                    {confirmDelete === w.id ? (
                      <>
                        <button type="button" className="font-semibold text-danger" disabled={pending} onClick={() => remove(w.id)}>
                          Точно убрать?
                        </button>
                        <button type="button" className="text-muted hover:text-ink" onClick={() => setConfirmDelete(null)}>
                          Нет
                        </button>
                      </>
                    ) : (
                      <button type="button" className="text-muted hover:text-danger" onClick={() => setConfirmDelete(w.id)}>
                        Убрать
                      </button>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
          {editing?.id === null ? <li>{editorBlock("new")}</li> : null}
        </ul>
      ) : editing?.id === null ? (
        editorBlock("new")
      ) : (
        <div className="p-5 text-sm text-muted">
          {canEdit ? (
            <button
              type="button"
              onClick={() => open(null, 0, emptyWish())}
              className="w-full rounded-md border border-dashed border-rule px-4 py-6 text-center hover:border-accent hover:text-ink"
            >
              Что хочет клиент? Запишите двери: комната, сколько, размеры, покрытие — всё необязательно.
            </button>
          ) : (
            "Пожеланий по дверям нет."
          )}
        </div>
      )}

      {wishes.length && canEdit && !editing ? (
        <div className="border-t border-rule px-5 py-3">
          <button type="button" onClick={() => open(null, 0, emptyWish())} className="text-sm font-semibold text-accent hover:underline">
            + Ещё дверь
          </button>
        </div>
      ) : null}
    </Card>
  );
}
