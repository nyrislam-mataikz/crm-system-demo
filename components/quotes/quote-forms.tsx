"use client";

import { Button } from "@/components/ui/button";
import { Eyebrow, Input, Select } from "@/components/ui/field";
import { Chip, Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/cn";
import { formatMoney, groupThousands, parseMoneyInput } from "@/lib/domain/money";
import {
  DOOR_KIT_LABEL,
  DOOR_OPTION_LABEL,
  HINGES,
  KIT_LINKED_OPTIONS,
  OPTIONS_BY_COATING,
  QUOTE_COATING_LABEL,
  QUOTE_NAME_MAX,
  QUOTE_QTY_MAX,
  QUOTE_SIZE_MAX,
  QUOTE_UNITS,
  QUOTE_UNIT_LABEL,
  doorLineView,
  hingesForHeight,
  kitItemsFor,
  kitOption,
  legacyKit,
  optionRule,
  priceDoor,
  signedPrice,
  toggleKit,
  withKit,
  type DoorSpec,
  type PriceRule,
  type QuoteCoating,
  type QuoteLeaves,
  type QuoteUnit,
} from "@/lib/domain/quotes";

export type DoorDraft = { key: string; spec: DoorSpec; qty: number; /** своя цена вместо прайса (пусто — по прайсу) */ price: string | null };
export type ItemDraft = { key: string; name: string; details: string[]; size: string | null; qty: number; unit: QuoteUnit; price: string; code: string | null };

export const newKey = () => Math.random().toString(36).slice(2, 10);

export const toInt = (raw: string, max: number): number | null => {
  const digits = raw.replace(/\D/g, "").slice(0, 5);
  if (digits === "") return null;
  return Math.min(Number(digits), max);
};

// ── Тип двери и покрытие (как в генераторе КП: тип отдельно, покрытие — из подходящих к типу) ──

type DoorKind = "1" | "2" | "4" | "h1" | "h2";
const DOOR_KINDS: readonly { value: DoorKind; label: string }[] = [
  { value: "1", label: "Одинарная дверь" },
  { value: "2", label: "Двустворчатая дверь" },
  { value: "4", label: "Четырёхстворчатая дверь" },
  { value: "h1", label: "Скрытая дверь (одинарная)" },
  { value: "h2", label: "Скрытая дверь (двустворчатая)" },
];
const REGULAR: readonly QuoteCoating[] = ["eco", "veneer", "enamel"];
const HIDDEN: readonly QuoteCoating[] = ["hidden_primer", "hidden_enamel"];
const COATING_SELECT_LABEL: Record<QuoteCoating, string> = {
  ...QUOTE_COATING_LABEL,
  hidden_primer: "Грунт (под покраску)",
  hidden_enamel: "Итальянская эмаль",
};

const isHidden = (c: QuoteCoating) => c.startsWith("hidden");
const kindOf = (s: DoorSpec): DoorKind => (isHidden(s.coating) ? (s.leaves === 1 ? "h1" : "h2") : (String(s.leaves) as DoorKind));

/** Опции и комплектация, которых у покрытия нет, снимаются (цена двери иначе считалась бы с чужой опцией). */
function cleanSpec(spec: DoorSpec): DoorSpec {
  const s = { ...spec, options: spec.options.filter((o) => OPTIONS_BY_COATING[spec.coating].includes(o)) };
  return s.kit === undefined ? s : withKit(s, s.kit);
}

function withKind(spec: DoorSpec, kind: DoorKind): DoorSpec {
  const hidden = kind.startsWith("h");
  const leaves = Number(hidden ? kind.slice(1) : kind) as QuoteLeaves;
  const coating = hidden === isHidden(spec.coating) ? spec.coating : hidden ? "hidden_primer" : "eco";
  return cleanSpec({ ...spec, leaves, coating });
}

/** Подпись цены двери: по прайсу, своя или почему прайс не знает цену. */
export function doorPriceHint(rules: readonly PriceRule[], d: DoorDraft): { auto: string | null; text: string; missing: boolean } {
  const auto = priceDoor(rules, d.spec);
  if (d.price !== null) return { auto: auto.price, text: "своя цена", missing: false };
  if (auto.price) return { auto: auto.price, text: `по прайсу: ${auto.base!.label}`, missing: false };
  const text = d.spec.heightMm === null ? "укажите высоту — цена зависит от неё" : auto.base ? "опция без цены в прайсе — впишите цену" : "такой двери в прайсе нет — впишите цену";
  return { auto: null, text, missing: true };
}

/** Форма двери: добавить в КП или сохранить изменения выбранной. */
export function DoorForm({
  draft,
  rules,
  editingIndex,
  onChange,
  onSubmit,
  onCancel,
}: {
  draft: DoorDraft;
  rules: readonly PriceRule[];
  /** номер двери в списке, если правим её; null — новая */
  editingIndex: number | null;
  onChange: (d: DoorDraft) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const { spec } = draft;
  const kind = kindOf(spec);
  const coatings = isHidden(spec.coating) ? HIDDEN : REGULAR;
  // комплектация — галочками; у двери из старого КП (до 04.12) — та, что выводилась сама, её можно поправить
  const kit = spec.kit ?? legacyKit(spec);
  // стекло и ЧПУ — отдельными опциями; остальное с ценой (фрамуга, наличник, алюминиевый короб) — в комплектации
  const extraOptions = OPTIONS_BY_COATING[spec.coating].filter((o) => !KIT_LINKED_OPTIONS.includes(o));
  const hint = doorPriceHint(rules, draft);
  const view = doorLineView(spec);
  const id = "qd";

  const setSpec = (patch: Partial<DoorSpec>) => {
    const next = cleanSpec({ ...spec, ...patch });
    // петли следуют за высотой, пока менеджер не выбрал их сам
    if ("heightMm" in patch && spec.hinges === hingesForHeight(spec.heightMm)) next.hinges = hingesForHeight(next.heightMm);
    onChange({ ...draft, spec: next });
  };

  return (
    <div className="space-y-3">
      <div className="grid gap-3">
        <div>
          <Eyebrow htmlFor={`${id}-kind`}>Тип двери</Eyebrow>
          <Select id={`${id}-kind`} value={kind} onChange={(e) => onChange({ ...draft, spec: withKind(spec, e.target.value as DoorKind) })}>
            {DOOR_KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Eyebrow htmlFor={`${id}-coat`}>Покрытие</Eyebrow>
          <Select id={`${id}-coat`} value={spec.coating} onChange={(e) => setSpec({ coating: e.target.value as QuoteCoating })}>
            {coatings.map((c) => (
              <option key={c} value={c}>
                {COATING_SELECT_LABEL[c]}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div>
          <Eyebrow htmlFor={`${id}-h`}>Высота, мм</Eyebrow>
          <Input id={`${id}-h`} value={spec.heightMm ?? ""} onChange={(e) => setSpec({ heightMm: toInt(e.target.value, 6000) })} inputMode="numeric" placeholder="2100" />
        </div>
        <div>
          <Eyebrow htmlFor={`${id}-w`}>Ширина, мм</Eyebrow>
          <Input id={`${id}-w`} value={spec.widthMm ?? ""} onChange={(e) => setSpec({ widthMm: toInt(e.target.value, 6000) })} inputMode="numeric" placeholder="800" />
        </div>
        <div>
          <Eyebrow htmlFor={`${id}-q`}>Кол-во</Eyebrow>
          <Input id={`${id}-q`} value={draft.qty} onChange={(e) => onChange({ ...draft, qty: toInt(e.target.value, QUOTE_QTY_MAX) ?? 1 })} inputMode="numeric" />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Петли</span>
        <Segmented label="Петли" value={spec.hinges} options={HINGES.map((h) => ({ value: h, label: String(h) }))} onChange={(hinges) => setSpec({ hinges })} />
      </div>

      <div>
        <Eyebrow>Комплектация</Eyebrow>
        <div className="flex flex-wrap gap-2">
          {kitItemsFor(spec.coating).map((item) => {
            // пункт, который меняет цену (фрамуга двусторонняя, наличник с одной стороны, алюминиевый короб у эмали),
            // показывает надбавку; без строки в прайсе для этого числа полотен — цену двери менеджер впишет сам
            const linked = kitOption(item, spec.coating);
            const rule = linked ? optionRule(rules, spec, linked) : null;
            return (
              <Chip key={item} checked={kit.includes(item)} onChange={(v) => onChange({ ...draft, spec: withKit(spec, toggleKit(kit, item, v)) })}>
                {DOOR_KIT_LABEL[item]}
                {linked ? ` (${rule ? signedPrice(rule.price, (v) => formatMoney(v, false)) : "нет в прайсе"})` : ""}
              </Chip>
            );
          })}
        </div>
        {kit.length === 0 ? <p className="mt-1 text-xs text-subtle">Отметьте, что входит в комплект, — это будет в КП в строке «Комплектация».</p> : null}
      </div>

      {extraOptions.length ? (
        <div>
          <Eyebrow>Опции</Eyebrow>
          <div className="flex flex-wrap gap-2">
            {extraOptions.map((o) => {
              // цена опции зависит от числа полотен: без строки в прайсе опция требует ручной цены двери
              const rule = optionRule(rules, spec, o);
              return (
                <Chip key={o} checked={spec.options.includes(o)} onChange={(v) => setSpec({ options: v ? [...spec.options, o] : spec.options.filter((x) => x !== o) })}>
                  {DOOR_OPTION_LABEL[o]} ({rule ? signedPrice(rule.price, (v) => formatMoney(v, false)) : "нет в прайсе"})
                </Chip>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* что увидит клиент в строке КП */}
      <ul className="space-y-0.5 rounded-sm bg-sunken px-3 py-2 text-xs text-muted">
        {view.details.slice(1).map((d) => (
          <li key={d}>{d}</li>
        ))}
      </ul>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <Eyebrow htmlFor={`${id}-room`}>Помещение</Eyebrow>
          <Input id={`${id}-room`} value={spec.room ?? ""} onChange={(e) => setSpec({ room: e.target.value || null })} placeholder="Спальня" maxLength={60} />
        </div>
        <div>
          <Eyebrow htmlFor={`${id}-note`}>Пометка к размеру</Eyebrow>
          <Input id={`${id}-note`} value={spec.note ?? ""} onChange={(e) => setSpec({ note: e.target.value || null })} placeholder="доборка 40 см" maxLength={QUOTE_SIZE_MAX} />
        </div>
      </div>

      <div>
        <Eyebrow htmlFor={`${id}-price`}>Цена за комплект, ₸</Eyebrow>
        <Input
          id={`${id}-price`}
          value={draft.price !== null ? groupThousands(draft.price) : hint.auto ? groupThousands(hint.auto.replace(/\.00$/, "")) : ""}
          onChange={(e) => {
            const v = parseMoneyInput(e.target.value);
            onChange({ ...draft, price: v === "" ? null : v });
          }}
          inputMode="decimal"
          placeholder={hint.auto ? "" : "нет в прайсе"}
          className={cn("text-right font-semibold tabular-nums", draft.price !== null && "ring-2 ring-warning/40", hint.missing && "border-danger")}
        />
        <p className={cn("mt-1 text-xs", hint.missing ? "text-danger" : "text-subtle")}>
          {hint.text}
          {draft.price !== null ? (
            <>
              {" · "}
              <button type="button" className="text-accent hover:underline" onClick={() => onChange({ ...draft, price: null })}>
                по прайсу{hint.auto ? ` ${formatMoney(hint.auto, false)}` : ""}
              </button>
            </>
          ) : null}
        </p>
      </div>

      {editingIndex !== null ? (
        <div className="grid grid-cols-2 gap-2">
          <Button onClick={onSubmit}>Сохранить дверь {editingIndex}</Button>
          <Button variant="secondary" onClick={onCancel}>
            Отмена
          </Button>
        </div>
      ) : (
        <Button className="w-full" onClick={onSubmit}>
          ＋ Добавить дверь в КП
        </Button>
      )}
    </div>
  );
}

/** Другая позиция: из прайса (арки, перегородки, панели) или своя. */
export function ItemForm({
  draft,
  editing,
  onChange,
  onSubmit,
  onCancel,
}: {
  draft: ItemDraft;
  editing: boolean;
  onChange: (d: ItemDraft) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const id = "qi";
  const ok = draft.name.trim().length > 0;
  return (
    <div className="space-y-3">
      <div>
        <Eyebrow htmlFor={`${id}-name`}>Название</Eyebrow>
        <Input id={`${id}-name`} value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} placeholder="Например: Арка, экошпон" maxLength={QUOTE_NAME_MAX} />
      </div>
      <div>
        <Eyebrow htmlFor={`${id}-details`}>Подпункты через «;» (по желанию)</Eyebrow>
        <Input
          id={`${id}-details`}
          value={draft.details.join("; ")}
          onChange={(e) => onChange({ ...draft, details: e.target.value.split(";").map((s) => s.trim()).filter(Boolean).slice(0, 6) })}
          placeholder="Покрытие: экошпон; Ширина проёма до 1300 мм"
          maxLength={400}
        />
      </div>
      <div className="grid grid-cols-[1fr_70px_100px] gap-3">
        <div>
          <Eyebrow htmlFor={`${id}-size`}>Размер</Eyebrow>
          <Input id={`${id}-size`} value={draft.size ?? ""} onChange={(e) => onChange({ ...draft, size: e.target.value || null })} placeholder="2100*1300" maxLength={QUOTE_SIZE_MAX} />
        </div>
        <div>
          <Eyebrow htmlFor={`${id}-qty`}>Кол-во</Eyebrow>
          <Input id={`${id}-qty`} value={String(draft.qty)} onChange={(e) => onChange({ ...draft, qty: toInt(e.target.value, QUOTE_QTY_MAX) ?? 1 })} inputMode="numeric" />
        </div>
        <div>
          <Eyebrow htmlFor={`${id}-unit`}>Ед. изм</Eyebrow>
          <Select id={`${id}-unit`} value={draft.unit} onChange={(e) => onChange({ ...draft, unit: e.target.value as QuoteUnit })}>
            {QUOTE_UNITS.map((u) => (
              <option key={u} value={u}>
                {QUOTE_UNIT_LABEL[u]}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div>
        <Eyebrow htmlFor={`${id}-price`}>Цена за единицу, ₸</Eyebrow>
        <Input
          id={`${id}-price`}
          value={groupThousands(draft.price)}
          onChange={(e) => onChange({ ...draft, price: parseMoneyInput(e.target.value) })}
          inputMode="decimal"
          className="text-right font-semibold tabular-nums"
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Button disabled={!ok} onClick={onSubmit}>
          {editing ? "Сохранить позицию" : "＋ Добавить позицию"}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Отмена
        </Button>
      </div>
    </div>
  );
}
