"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { createQuoteAction, sendQuoteAction } from "@/app/(crm)/deals/quote-actions";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Eyebrow, Input, Select, Textarea } from "@/components/ui/field";
import { Chip, Segmented } from "@/components/ui/segmented";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatMoney, normalizeMoney } from "@/lib/domain/money";
import {
  QUOTE_CLIENT_MAX,
  QUOTE_COATING_LABEL,
  QUOTE_LINES_MAX,
  QUOTE_NOTES_MAX,
  QUOTE_OBJECT_MAX,
  QUOTE_UNIT_LABEL,
  doorLineView,
  doorsCountLabel,
  emptyDoorSpec,
  lineView,
  priceDoor,
  quoteTotals,
  serviceLines,
  type PriceRule,
  type QuoteLine,
} from "@/lib/domain/quotes";
import { DoorForm, ItemForm, doorPriceHint, newKey, type DoorDraft, type ItemDraft } from "./quote-forms";
import { QuotePreview, type PreviewPage } from "./quote-preview";
import type { QuoteThread } from "./quote-view";

export type { DoorDraft, ItemDraft } from "./quote-forms";

export type BuilderInitial = {
  doors: DoorDraft[];
  items: ItemDraft[];
  hardware: boolean;
  install: boolean;
  discountPercent: string;
  notes: string;
  validUntil: string;
  /** имя клиента и объект в КП — из сделки, менеджер может поправить */
  clientName: string;
  object: string;
  /** откуда взяты двери — подпись для менеджера («На основе КП № …») */
  source: string | null;
  /** двери, известные по сделке (бланк замера или пожелания) — подставляются кнопкой, сами в КП не попадают */
  suggested: { label: string; install: boolean; doors: DoorDraft[] } | null;
};

export type BuilderDeal = {
  id: string;
  number: number;
  /** ожидаемый номер нового КП («1033-2») — для предпросмотра */
  nextNumber: string;
  today: string;
  managerName: string;
  prepaymentPercent: string;
  productionTermDays: number | null;
};

const DISCOUNT_RE = /^\d{1,3}(\.\d{1,2})?$/;

function nextDoorForm(doors: readonly DoorDraft[]): DoorDraft {
  const last = doors[doors.length - 1];
  return { key: newKey(), spec: last ? { ...last.spec, room: null, note: null } : emptyDoorSpec(), qty: 1, price: null };
}
const emptyItem = (): ItemDraft => ({ key: newKey(), name: "", details: [], size: null, qty: 1, unit: "pcs", price: "0", code: null });

/** Раздел панели генератора — как fieldset с подписью. */
function Section({ title, actions, children, id }: { title: ReactNode; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <Card id={id} className="scroll-mt-4 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-eyebrow text-accent">{title}</h2>
        {actions}
      </div>
      {children}
    </Card>
  );
}

function RowActions({ onEdit, onCopy, onRemove, label }: { onEdit: () => void; onCopy?: () => void; onRemove: () => void; label: string }) {
  const btn = "inline-flex size-8 items-center justify-center rounded-pill text-muted hover:bg-raised hover:text-ink";
  return (
    <span className="flex shrink-0 items-center">
      <button type="button" className={btn} onClick={onEdit} aria-label={`Изменить: ${label}`} title="Изменить">
        ✎
      </button>
      {onCopy ? (
        <button type="button" className={btn} onClick={onCopy} aria-label={`Ещё такую же: ${label}`} title="Ещё такую же">
          ⧉
        </button>
      ) : null}
      <button type="button" className={cn(btn, "hover:text-danger")} onClick={onRemove} aria-label={`Убрать: ${label}`} title="Убрать">
        ✕
      </button>
    </span>
  );
}

/**
 * Генератор КП (по образцу генератора DEMO): слева — данные клиента, форма двери, список позиций, фурнитура и вид КП;
 * справа — КП так, как его увидит клиент, и составление в один клик (PDF в файлы сделки, по желанию — сразу в WhatsApp).
 * Цены — из прайса, итог считается тем же кодом, что на сервере.
 */
export function QuoteBuilder({
  deal,
  rules,
  initial,
  threads,
  canSend,
  canEditPrices,
}: {
  deal: BuilderDeal;
  rules: PriceRule[];
  initial: BuilderInitial;
  threads: QuoteThread[];
  canSend: boolean;
  canEditPrices: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [doors, setDoors] = useState<DoorDraft[]>(initial.doors);
  const [items, setItems] = useState<ItemDraft[]>(initial.items);
  const [hardware, setHardware] = useState(initial.hardware);
  const [install, setInstall] = useState(initial.install);
  const [discount, setDiscount] = useState(initial.discountPercent);
  const [notes, setNotes] = useState(initial.notes);
  const [validUntil, setValidUntil] = useState(initial.validUntil);
  const [clientName, setClientName] = useState(initial.clientName);
  const [object, setObject] = useState(initial.object);
  const [cover, setCover] = useState(true);
  const [techSpec, setTechSpec] = useState(true);
  const [page, setPage] = useState<PreviewPage>("table");
  const [previewOpen, setPreviewOpen] = useState(false);
  /** номер строки расчёта, только что добавленной (подсвечивается) */
  const [flash, setFlash] = useState<number | null>(null);
  const [threadId, setThreadId] = useState(threads[0]?.id ?? "");
  const [busy, setBusy] = useState<null | "create" | "send">(null);

  const [doorForm, setDoorForm] = useState<DoorDraft>(() => nextDoorForm(initial.doors));
  const [editingDoor, setEditingDoor] = useState<string | null>(null);
  const [itemForm, setItemForm] = useState<ItemDraft | null>(null);
  const [editingItem, setEditingItem] = useState<string | null>(null);
  const [pick, setPick] = useState("");
  const [suggestionUsed, setSuggestionUsed] = useState(false);
  const doorSection = useRef<HTMLDivElement>(null);
  const itemSection = useRef<HTMLDivElement>(null);

  const otherRules = useMemo(() => rules.filter((r) => r.grp === "other" || r.code === "install.panel"), [rules]);
  const installRule = rules.find((r) => r.code === "install.door");

  // позиции в том виде, в каком уйдут в КП. Недопечатанная цена («150000.», пусто) — строка «без цены», а не ошибка страницы
  const built = useMemo(() => {
    const doorLines: Extract<QuoteLine, { kind: "door" }>[] = [];
    const unpriced = new Set<number>();
    doors.forEach((d, i) => {
      const price = d.price !== null ? normalizeMoney(d.price) : priceDoor(rules, d.spec).price;
      if (price === null) unpriced.add(i);
      doorLines.push({ kind: "door", spec: d.spec, qty: d.qty, price: price ?? "0.00", hardware });
    });
    const services = serviceLines(rules, doorLines, install);
    const itemLines: QuoteLine[] = [];
    items.forEach((it, i) => {
      const price = normalizeMoney(it.price === "" ? "0" : it.price);
      if (price === null) unpriced.add(doorLines.length + services.length + i);
      itemLines.push({ kind: "item", name: it.name, details: it.details, size: it.size, qty: it.qty, unit: it.unit, price: price ?? "0.00", code: it.code });
    });
    const lines: QuoteLine[] = [...doorLines, ...services, ...itemLines];
    const pct = DISCOUNT_RE.test(discount) && Number(discount) <= 100 ? discount : "0";
    return { lines, services, unpriced, pct, totals: quoteTotals(lines, pct), badDiscount: pct !== discount && discount !== "" };
  }, [doors, items, hardware, install, discount, rules]);

  const doorsTotal = doors.reduce((n, d) => n + d.qty, 0);
  const tooMany = built.lines.length > QUOTE_LINES_MAX;
  const canSubmit = built.lines.length > 0 && !tooMany && built.unpriced.size === 0 && !built.badDiscount && items.every((i) => i.name.trim()) && busy === null;

  // ── двери ──
  function submitDoor() {
    const d = { ...doorForm, qty: Math.max(1, doorForm.qty) };
    if (editingDoor) {
      setDoors((l) => l.map((x) => (x.key === editingDoor ? { ...d, key: editingDoor } : x)));
      setEditingDoor(null);
      setDoorForm(nextDoorForm(doors));
    } else {
      const next = [...doors, { ...d, key: newKey() }];
      setDoors(next);
      // следующая дверь — с тем же покрытием и размером: несколько похожих дверей вносятся быстро
      setDoorForm({ ...nextDoorForm(next), spec: { ...d.spec, room: null, note: null } });
      highlight(doors.length);
      const total = next.reduce((n, x) => n + x.qty, 0);
      toast.show(`Дверь добавлена в КП — всего ${doorsCountLabel(total)}`, "success");
    }
  }
  /** Подсветить строку расчёта на пару секунд — видно, что добавилось. */
  function highlight(index: number) {
    setFlash(index);
    window.setTimeout(() => setFlash((f) => (f === index ? null : f)), 2000);
  }
  function editDoor(d: DoorDraft) {
    setEditingDoor(d.key);
    setDoorForm({ ...d });
    doorSection.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function copyDoor(d: DoorDraft) {
    setDoors((l) => {
      const i = l.findIndex((x) => x.key === d.key);
      return [...l.slice(0, i + 1), { ...d, key: newKey() }, ...l.slice(i + 1)];
    });
  }
  function removeDoor(k: string) {
    setDoors((l) => l.filter((x) => x.key !== k));
    if (editingDoor === k) {
      setEditingDoor(null);
      setDoorForm(nextDoorForm(doors.filter((x) => x.key !== k)));
    }
  }

  // ── другие позиции ──
  function addFromPrice(code: string) {
    const r = rules.find((x) => x.code === code);
    setPick("");
    if (!r) return;
    setItems((l) => [...l, { key: newKey(), name: r.label, details: [], size: null, qty: 1, unit: r.unit, price: r.price, code: r.code }]);
  }
  function submitItem() {
    if (!itemForm) return;
    if (editingItem) setItems((l) => l.map((x) => (x.key === editingItem ? { ...itemForm, key: editingItem } : x)));
    else setItems((l) => [...l, { ...itemForm, key: newKey() }]);
    setItemForm(null);
    setEditingItem(null);
  }
  function editItem(it: ItemDraft) {
    setEditingItem(it.key);
    setItemForm({ ...it });
    itemSection.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /** Подставить двери из бланка замера или пожеланий клиента (к уже добавленным); установка — как в сделке. */
  function applySuggestion() {
    const sug = initial.suggested;
    if (!sug) return;
    const next = [...doors, ...sug.doors.map((d) => ({ ...d, key: newKey() }))];
    setDoors(next);
    if (sug.install) setInstall(true);
    setSuggestionUsed(true);
    setDoorForm(nextDoorForm(next));
  }

  function clearAll() {
    if (!window.confirm("Убрать все позиции из КП?")) return;
    setDoors([]);
    setItems([]);
    setEditingDoor(null);
    setEditingItem(null);
    setItemForm(null);
  }

  // ── составить (и отправить) ──
  async function submit(send: boolean) {
    setBusy(send ? "send" : "create");
    const r = await createQuoteAction({
      dealId: deal.id,
      lines: built.lines,
      discountPercent: DISCOUNT_RE.test(discount) ? discount : "0",
      notes: notes.trim() || null,
      validUntil: validUntil || null,
      clientName: clientName.trim(),
      object: object.trim(),
      cover,
      techSpec,
    });
    if (!r.ok) {
      setBusy(null);
      toast.show(r.fieldErrors ? (Object.values(r.fieldErrors).flat()[0] ?? r.message) : r.message, "error");
      return;
    }
    if (send && threadId) {
      const s = await sendQuoteAction({ quoteId: r.data.quoteId, threadId, clientMsgId: crypto.randomUUID() });
      if (!s.ok) toast.show(`КП № ${r.data.number} составлено, но не отправлено: ${s.message}`, "error");
      else if (s.data.status === "failed" || s.data.error) toast.show(`КП № ${r.data.number} составлено. ${s.data.error ?? "Не удалось отправить."}`, "error");
      else toast.show(`КП № ${r.data.number} отправлено клиенту`, "success");
    } else {
      toast.show(`КП № ${r.data.number} готово`, "success");
    }
    router.push(`/deals/${deal.number}/kp/${r.data.quoteId}`);
  }

  const previewData = {
    number: deal.nextNumber,
    date: deal.today,
    validUntil: validUntil || null,
    clientName,
    object: object.trim() || null,
    managerName: deal.managerName,
    lines: built.lines,
    unpriced: built.unpriced,
    discountPercent: built.pct,
    totals: built.totals,
    notes: notes.trim() || null,
    prepaymentPercent: deal.prepaymentPercent,
    productionTermDays: deal.productionTermDays,
    layout: { cover, techSpec },
  };
  const editingDoorIndex = editingDoor ? doors.findIndex((d) => d.key === editingDoor) + 1 : null;

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(340px,400px)_minmax(0,1fr)]">
      {/* ── Панель генератора ── */}
      <div className="space-y-4">
        {initial.suggested && !suggestionUsed ? (
          <div className="rounded-lg border border-accent/40 bg-accent-soft p-4">
            <p className="text-sm">
              По сделке уже известны двери {initial.suggested.label}: <span className="font-semibold">{doorsCountLabel(initial.suggested.doors.reduce((n, d) => n + d.qty, 0))}</span>. Подставить их в КП с ценами по прайсу?
            </p>
            <Button size="sm" className="mt-3 w-full" onClick={applySuggestion}>
              Подставить двери {initial.suggested.label}
            </Button>
          </div>
        ) : null}
        <Section title="Данные клиента">
          <div className="space-y-3">
            <div>
              <Eyebrow htmlFor="q-client">Клиент</Eyebrow>
              <Input id="q-client" value={clientName} onChange={(e) => setClientName(e.target.value)} maxLength={QUOTE_CLIENT_MAX} placeholder="Например: Алиев А. / ЖК «Аркада»" />
            </div>
            <div>
              <Eyebrow htmlFor="q-object">Объект</Eyebrow>
              <Input id="q-object" value={object} onChange={(e) => setObject(e.target.value)} maxLength={QUOTE_OBJECT_MAX} placeholder="Например: кв. 42, 2 этаж" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Eyebrow htmlFor="q-valid">Действует до</Eyebrow>
                <Input id="q-valid" type="date" value={validUntil} min={deal.today} onChange={(e) => setValidUntil(e.target.value)} />
              </div>
              <div>
                <Eyebrow htmlFor="q-discount">Скидка, %</Eyebrow>
                <Input
                  id="q-discount"
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value.replace(",", ".").replace(/[^\d.]/g, "").slice(0, 6))}
                  inputMode="decimal"
                  placeholder="0"
                  aria-invalid={built.badDiscount}
                />
                {built.badDiscount ? <p className="mt-1 text-xs text-danger">Процент от 0 до 100</p> : null}
              </div>
            </div>
          </div>
        </Section>

        <div ref={doorSection} className="scroll-mt-4">
          <Section title={editingDoorIndex ? `Изменить дверь ${editingDoorIndex}` : "Добавить дверь"}>
            <DoorForm
              draft={doorForm}
              rules={rules}
              editingIndex={editingDoorIndex}
              onChange={setDoorForm}
              onSubmit={submitDoor}
              onCancel={() => {
                setEditingDoor(null);
                setDoorForm(nextDoorForm(doors));
              }}
            />
          </Section>
        </div>

        <Section
          title={`Позиции · ${doorsTotal ? doorsCountLabel(doorsTotal) : "дверей нет"}`}
          actions={
            doors.length || items.length ? (
              <button type="button" className="text-xs font-semibold text-muted hover:text-danger" onClick={clearAll}>
                Очистить всё
              </button>
            ) : null
          }
        >
          {initial.source && doors.length ? <p className="-mt-1 mb-2 text-xs text-subtle">{initial.source}</p> : null}
          {doors.length === 0 && items.length === 0 ? (
            <p className="text-sm text-muted">Добавьте дверь выше — или позицию из прайса ниже (арки, перегородки, панели).</p>
          ) : (
            <ul className="space-y-1.5">
              {doors.map((d, i) => {
                const v = doorLineView(d.spec);
                const hint = doorPriceHint(rules, d);
                const price = d.price ?? hint.auto;
                const label = `${i + 1}. ${v.name}`;
                return (
                  <li key={d.key} className={cn("flex items-center gap-2 rounded-sm bg-sunken py-2 pl-3 pr-1", editingDoor === d.key && "ring-2 ring-accent")}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold">
                        {label} · {QUOTE_COATING_LABEL[d.spec.coating]}
                      </div>
                      <div className="text-xs text-muted">
                        {v.size} мм · {d.qty} к-т · {hint.missing ? <span className="font-semibold text-danger">нет цены</span> : `${formatMoney(price, false)} ₸`}
                        {d.spec.room ? ` · ${d.spec.room}` : ""}
                        {d.spec.kit && d.spec.kit.length === 0 ? <span className="text-warning"> · комплектация не отмечена</span> : null}
                      </div>
                    </div>
                    <RowActions label={label} onEdit={() => editDoor(d)} onCopy={() => copyDoor(d)} onRemove={() => removeDoor(d.key)} />
                  </li>
                );
              })}
              {built.services.map((l, i) => {
                const v = lineView(l);
                return (
                  <li key={`s${i}`} className="flex items-center gap-2 rounded-sm border border-dashed border-rule px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm">{v.name === "Фурнитура" ? `Фурнитура · ${v.details[1] ?? ""}` : v.name}</div>
                      <div className="text-xs text-muted">
                        {v.qty} {QUOTE_UNIT_LABEL[v.unit]} × {formatMoney(v.price, false)} ₸ · по числу дверей
                      </div>
                    </div>
                  </li>
                );
              })}
              {items.map((it) => {
                const label = it.name || "Позиция без названия";
                return (
                  <li key={it.key} className={cn("flex items-center gap-2 rounded-sm bg-sunken py-2 pl-3 pr-1", editingItem === it.key && "ring-2 ring-accent")}>
                    <div className="min-w-0 flex-1">
                      <div className={cn("truncate text-sm font-semibold", !it.name.trim() && "text-danger")}>{label}</div>
                      <div className="text-xs text-muted">
                        {it.size ? `${it.size} · ` : ""}
                        {it.qty} {QUOTE_UNIT_LABEL[it.unit]} × {formatMoney(normalizeMoney(it.price || "0") ?? "0", false)} ₸
                      </div>
                    </div>
                    <RowActions label={label} onEdit={() => editItem(it)} onRemove={() => setItems((l) => l.filter((x) => x.key !== it.key))} />
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title="Фурнитура и установка">
          <div className="flex flex-wrap gap-2">
            <Chip checked={hardware} onChange={setHardware}>
              Фурнитура — строкой, по числу петель
            </Chip>
            {installRule ? (
              <Chip checked={install} onChange={setInstall}>
                Установка — {formatMoney(installRule.price)} за дверь
              </Chip>
            ) : null}
          </div>
        </Section>

        <div ref={itemSection} className="scroll-mt-4">
          <Section
            title={editingItem ? "Изменить позицию" : "Другие позиции"}
          >
            {itemForm ? (
              <ItemForm
                draft={itemForm}
                editing={editingItem !== null}
                onChange={setItemForm}
                onSubmit={submitItem}
                onCancel={() => {
                  setItemForm(null);
                  setEditingItem(null);
                }}
              />
            ) : (
              <div className="space-y-2">
                <Select value={pick} onChange={(e) => addFromPrice(e.target.value)} aria-label="Из прайса">
                  <option value="">+ Из прайса: арки, перегородки, лестницы, панели…</option>
                  {otherRules.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.label} — {formatMoney(r.price, false)} ₸/{QUOTE_UNIT_LABEL[r.unit]}
                    </option>
                  ))}
                </Select>
                <Button size="sm" variant="secondary" className="w-full" onClick={() => setItemForm(emptyItem())}>
                  + Своя позиция (любое название и цена)
                </Button>
              </div>
            )}
          </Section>
        </div>

        <Section title="Вид КП">
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Chip
                checked={cover}
                onChange={(v) => {
                  setCover(v);
                  if (!v) setPage("table");
                }}
              >
                Обложка с фото
              </Chip>
              <Chip checked={techSpec} onChange={setTechSpec}>
                Техническое описание
              </Chip>
            </div>
            <div>
              <Eyebrow htmlFor="q-notes">Примечание в КП</Eyebrow>
              <Textarea id="q-notes" value={notes} onChange={(e) => setNotes(e.target.value.slice(0, QUOTE_NOTES_MAX))} rows={2} placeholder="Например: цвет и фурнитура согласовываются после замера" />
            </div>
            {canEditPrices ? (
              <Link href="/admin/pricing" className="inline-block text-sm text-accent hover:underline">
                Настроить прайс →
              </Link>
            ) : null}
          </div>
        </Section>
      </div>

      {/* ── Расчёт, итог и составление ── */}
      <div className="space-y-3 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:self-start lg:overflow-y-auto lg:pb-2">
        <Card id="quote-summary" className="scroll-mt-4">
          <div className="flex items-baseline justify-between gap-3 border-b border-rule px-5 py-4">
            <h2 className="font-display text-lg font-semibold tracking-display">Расчёт · КП № {deal.nextNumber}</h2>
            {built.lines.length ? <span className="text-sm text-muted">позиций: {built.lines.length}</span> : null}
          </div>
          {built.lines.length === 0 ? (
            <p className="px-5 py-6 text-sm text-muted">Пока пусто. Добавьте дверь — здесь сразу появятся позиции, цены и итог.</p>
          ) : (
            <ul className="max-h-[45dvh] divide-y divide-rule overflow-y-auto">
              {built.lines.map((l, i) => {
                const v = lineView(l);
                const noPrice = built.unpriced.has(i);
                return (
                  <li key={i} className={cn("flex items-start gap-3 px-5 py-2.5 transition-colors", flash === i && "bg-accent-soft")}>
                    <span className="w-5 shrink-0 pt-0.5 text-xs text-subtle tabular-nums">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold">
                        {v.name}
                        {v.size ? <span className="font-normal text-muted"> · {v.size}</span> : null}
                      </div>
                      <div className="truncate text-xs text-muted">
                        {l.kind === "door" ? (v.details[0] ?? "").replace(/^Покрытие: /, "") : v.details.join(", ")}
                        {v.sizeNote ? ` · ${v.sizeNote}` : ""}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className={cn("text-sm font-semibold tabular-nums", noPrice && "text-danger")}>{noPrice ? "нет цены" : formatMoney(v.total)}</div>
                      <div className="text-xs text-muted tabular-nums">
                        {v.qty} {QUOTE_UNIT_LABEL[v.unit]} × {noPrice ? "—" : formatMoney(v.price, false)}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="space-y-1 border-t border-rule px-5 py-4 text-sm">
            {built.totals.discountAmount !== "0.00" ? (
              <>
                <div className="flex justify-between text-muted">
                  <span>Общая сумма</span>
                  <span className="tabular-nums">{formatMoney(built.totals.subtotal)}</span>
                </div>
                <div className="flex justify-between text-muted">
                  <span>Скидка {built.pct.replace(".", ",")}%</span>
                  <span className="tabular-nums">− {formatMoney(built.totals.discountAmount)}</span>
                </div>
              </>
            ) : null}
            <div className="flex items-baseline justify-between font-display text-xl font-semibold">
              <span className="text-base">К оплате</span>
              <span className="tabular-nums">{formatMoney(built.totals.total)}</span>
            </div>
          </div>
          <div className="space-y-2 px-5 pb-5">
            {built.unpriced.size ? (
              <p className="text-sm text-danger">{built.unpriced.size === 1 ? "У одной позиции" : `У ${built.unpriced.size} позиций`} нет цены — нажмите ✎ у позиции и впишите цену.</p>
            ) : null}
            {tooMany ? <p className="text-sm text-danger">Не больше {QUOTE_LINES_MAX} позиций в одном КП.</p> : null}
            {submitButtons(false)}
            {canSend && threads.length > 1 ? (
              <Select value={threadId} onChange={(e) => setThreadId(e.target.value)} aria-label="Чат для отправки">
                {threads.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </Select>
            ) : null}
            <p className="text-xs text-subtle">
              {canSend && threads.length
                ? `Зелёная кнопка: PDF сохранится в файлах сделки и сразу уйдёт клиенту в WhatsApp${threads.length === 1 ? ` (${threads[0]!.label})` : ""}, сделка перейдёт в «Коммерческое отправлено».`
                : "PDF сохранится в файлах сделки. У клиента пока нет переписки в WhatsApp — отправить КП можно будет из чата сделки."}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button type="button" className="text-sm font-semibold text-accent hover:underline" onClick={() => setPreviewOpen(true)}>
                Посмотреть КП так, как увидит клиент
              </button>
              <Link href={`/deals/${deal.number}`} className="text-sm text-muted hover:text-ink">
                Отмена
              </Link>
            </div>
          </div>
        </Card>
        {/* миниатюра документа — на компьютере; нажатие открывает крупно */}
        <button type="button" onClick={() => setPreviewOpen(true)} className="group relative hidden w-full text-left lg:block" aria-label="Открыть КП крупно">
          <div className="pointer-events-none">
            <QuotePreview data={previewData} page="table" />
          </div>
          <span className="absolute right-3 top-3 rounded-pill bg-inverse/80 px-3 py-1 text-xs font-semibold text-ink-inverse opacity-90 group-hover:opacity-100">Открыть крупно</span>
        </button>
      </div>

      {/* телефон: итог и кнопки всегда под рукой — над нижним меню */}
      <div className="sticky bottom-[61px] z-20 min-w-0 rounded-lg border border-rule bg-raised/95 px-4 pb-3 pt-2.5 shadow-lg backdrop-blur lg:hidden">
        <div className="mb-2 flex items-baseline justify-between gap-3">
          <button type="button" className="text-sm text-accent" onClick={() => document.getElementById("quote-summary")?.scrollIntoView({ behavior: "smooth", block: "start" })}>
            Расчёт{built.lines.length ? ` · ${built.lines.length} поз.` : ""} ↓
          </button>
          <span className="font-display text-lg font-semibold tabular-nums">{formatMoney(built.totals.total)}</span>
        </div>
        {submitButtons(true)}
      </div>

      <Dialog open={previewOpen} onClose={() => setPreviewOpen(false)} title={`КП № ${deal.nextNumber} — как увидит клиент`} wide>
        <div className="space-y-3">
          {cover ? (
            <Segmented
              label="Лист КП"
              value={page}
              options={[
                { value: "table" as const, label: "Расчёт" },
                { value: "cover" as const, label: "Обложка" },
              ]}
              onChange={setPage}
            />
          ) : null}
          <QuotePreview data={previewData} page={cover ? page : "table"} />
          <p className="text-xs text-subtle">Номер {deal.nextNumber} — ожидаемый, окончательный присвоится при составлении. Длинная таблица в PDF переносится на следующие листы.</p>
        </div>
      </Dialog>
    </div>
  );

  /** Кнопки «Составить» — в расчёте и в нижней панели телефона (обычная функция, не компонент: без перемонтирования). */
  function submitButtons(compact: boolean) {
    const both = canSend && threads.length > 0;
    return (
      <div className={cn("grid gap-2", both && (compact ? "grid-cols-[auto_1fr]" : "sm:grid-cols-2"))}>
        <Button variant={both ? "secondary" : "primary"} size={compact ? "sm" : "md"} loading={busy === "create"} disabled={!canSubmit} onClick={() => submit(false)}>
          {compact && both ? "Только PDF" : "Составить КП (PDF)"}
        </Button>
        {both ? (
          <Button variant="wa" size={compact ? "sm" : "md"} loading={busy === "send"} disabled={!canSubmit || !threadId} onClick={() => submit(true)}>
            {compact ? "Составить и отправить" : "Составить и отправить в WhatsApp"}
          </Button>
        ) : null}
      </div>
    );
  }
}
