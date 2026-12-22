import { cn } from "@/lib/cn";
import { formatDateRu, plural } from "@/lib/domain/dates";
import { formatDealNumber } from "@/lib/domain/deal-number";
import {
  COATING_LABEL,
  EDGE_COLOR_LABEL,
  EDGE_LABEL,
  HARDWARE,
  HARDWARE_LABEL,
  OPENING_LABEL,
  casingLabel,
  extensionLabel,
  transomLabel,
  type Door,
} from "@/lib/domain/measurement-form";
import { formatPhone } from "@/lib/domain/phone";
import { OpeningIcon } from "./opening-icon";
import { PrintButton } from "./print-button";

export type MeasurementSheetData = {
  dealNumber: number | null;
  measurerName: string | null;
  doneAt: string | null; // дата по Алматы
  header: {
    customerName: string | null;
    customerPhone: string | null;
    city: string | null;
    address: string | null;
    formDate: string | null;
    doorsCount: number | null;
    productionTermDays: number | null;
    installationRequired: boolean | null;
    measurerNotes: string | null;
  };
  doors: Door[];
};

const dash = "—";
const mm = (v: number | null) => (v === null ? dash : String(v));
const hardware = (d: Door) => HARDWARE.filter((k) => d[k]).map((k) => HARDWARE_LABEL[k]).join(", ") || dash;
/** добор с высотой: «280, высота 2150» */
const extension = (d: Door) => {
  const e = extensionLabel(d);
  return e ? `${e}${d.extension_height_mm ? `, высота ${d.extension_height_mm}` : ""}` : null;
};
const edge = (d: Door) => (d.edge ? `${EDGE_LABEL[d.edge]}${d.edge_color ? `, ${EDGE_COLOR_LABEL[d.edge_color]}` : ""}` : dash);
const coatings = (d: Door) => d.coatings.map((c) => COATING_LABEL[c]).join(", ") || dash;

function Opening({ d, className }: { d: Door; className?: string }) {
  if (!d.opening) return <>{dash}</>;
  const l = OPENING_LABEL[d.opening];
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <OpeningIcon opening={d.opening} className="size-8 shrink-0" />
      <span className="leading-tight">
        {l.side} {l.way}
        <span className="block text-subtle">{l.kind}</span>
      </span>
    </span>
  );
}

function HeaderItem({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={cn("min-w-0", wide && "col-span-2")}>
      <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">{label}</dt>
      <dd className="mt-0.5 break-words font-semibold">{children}</dd>
    </div>
  );
}

/** Выполненный бланк — только чтение; на печати — лист A4 как бумажный бланк (шапка + таблица дверей). */
export function MeasurementSheet({ data }: { data: MeasurementSheetData }) {
  const h = data.header;
  const n = data.doors.length;
  return (
    <article className="rounded-lg border border-rule bg-raised print:rounded-none print:border-0">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-rule px-5 py-4 print:px-0">
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">DEMO · Бланк замера</div>
          <h2 className="font-display text-lg font-semibold tracking-display">
            {data.dealNumber ? `Сделка ${formatDealNumber(data.dealNumber)}` : "Бланк замера"}
            <span className="font-sans text-base font-normal text-muted">
              {" "}
              · {n} {plural(n, "дверь", "двери", "дверей")}
            </span>
          </h2>
        </div>
        <PrintButton />
      </header>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 px-5 py-4 sm:grid-cols-4 print:grid-cols-4 print:px-0">
        <HeaderItem label="Номер CRM">{data.dealNumber ? formatDealNumber(data.dealNumber) : dash}</HeaderItem>
        <HeaderItem label="Дата">{h.formDate ? formatDateRu(h.formDate) : dash}</HeaderItem>
        <HeaderItem label="Имя">{h.customerName ?? dash}</HeaderItem>
        <HeaderItem label="Телефон">{h.customerPhone ? formatPhone(h.customerPhone) : dash}</HeaderItem>
        <HeaderItem label="Адрес" wide>
          {[h.city, h.address].filter(Boolean).join(", ") || dash}
        </HeaderItem>
        <HeaderItem label="Кол-во дверей">{h.doorsCount ?? n}</HeaderItem>
        <HeaderItem label="Срок изготовления">{h.productionTermDays ? `${h.productionTermDays} дн.` : dash}</HeaderItem>
        <HeaderItem label="Установка">{h.installationRequired === null ? dash : h.installationRequired ? "Есть" : "Нет"}</HeaderItem>
        <HeaderItem label="Замерщик">{data.measurerName ?? dash}</HeaderItem>
        <HeaderItem label="Выполнен">{data.doneAt ? formatDateRu(data.doneAt) : dash}</HeaderItem>
      </dl>

      {/* ПК и печать — таблица, как на бумажном бланке */}
      <div className="hidden overflow-x-auto border-t border-rule lg:block print:block print:overflow-visible">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="bg-sunken text-[11px] uppercase tracking-wide text-subtle print:bg-transparent">
            <tr>
              {["№", "Помещение", "Ш × В, мм", "Потолок / стена", "Открывание", "Фрамуга", "Доборка", "Наличник", "Петли", "Фурнитура", "Кромка", "Покрытие", "Код", "Примечание"].map((t) => (
                <th key={t} scope="col" className="whitespace-nowrap border-b border-rule px-1.5 py-2 font-semibold first:pl-5 last:pr-5 print:first:pl-1">
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="align-top">
            {data.doors.map((d, i) => (
              <tr key={i} className="border-b border-rule last:border-b-0 print:break-inside-avoid">
                <td className="px-1.5 py-2.5 pl-5 font-semibold tabular-nums print:pl-1">{i + 1}</td>
                <td className="px-1.5 py-2.5">{d.room ?? dash}</td>
                <td className="whitespace-nowrap px-1.5 py-2.5 font-semibold tabular-nums">
                  {mm(d.width_mm)} × {mm(d.height_mm)}
                  {d.leaves === 2 ? <span className="block font-normal text-subtle">2 створки</span> : null}
                </td>
                <td className="px-1.5 py-2.5 tabular-nums">
                  {mm(d.ceiling_mm)}
                  {d.wall_width_mm ? <span className="block text-subtle">стена {d.wall_width_mm}</span> : null}
                </td>
                <td className="px-1.5 py-2.5">
                  <Opening d={d} />
                </td>
                <td className="px-1.5 py-2.5">{transomLabel(d)}</td>
                <td className="whitespace-nowrap px-1.5 py-2.5 tabular-nums">{extension(d) ?? dash}</td>
                <td className="px-1.5 py-2.5">{casingLabel(d)}</td>
                <td className="px-1.5 py-2.5 tabular-nums">{d.hinges ?? dash}</td>
                <td className="px-1.5 py-2.5">{hardware(d)}</td>
                <td className="px-1.5 py-2.5">{edge(d)}</td>
                <td className="px-1.5 py-2.5">{coatings(d)}</td>
                <td className="px-1.5 py-2.5">{d.code ?? dash}</td>
                <td className="px-1.5 py-2.5 pr-5 print:pr-1">
                  {d.notes ?? dash}
                  {d.files.length ? <span className="block text-subtle">фото и файлов: {d.files.length}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* телефон — карточки дверей */}
      <ol className="divide-y divide-rule border-t border-rule lg:hidden print:hidden">
        {data.doors.map((d, i) => (
          <li key={i} className="px-5 py-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-semibold">
                  Дверь {i + 1}
                  {d.room ? <span className="font-normal text-muted"> · {d.room}</span> : null}
                </div>
                <div className="mt-0.5 font-display text-lg font-semibold tabular-nums">
                  {mm(d.width_mm)} × {mm(d.height_mm)} <span className="font-sans text-sm font-normal text-muted">мм</span>
                </div>
              </div>
              <Opening d={d} className="shrink-0 text-sm" />
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              {(
                [
                  ["Потолок", d.ceiling_mm === null ? dash : `${d.ceiling_mm} мм`],
                  ["Ширина стены", d.wall_width_mm === null ? dash : `${d.wall_width_mm} мм`],
                  ["Створки", d.leaves === 2 ? "Две" : "Одна"],
                  ["Фрамуга", transomLabel(d)],
                  ["Доборка", extension(d) ?? dash],
                  ["Наличник", casingLabel(d)],
                  ["Петли", d.hinges ?? dash],
                  ["Фурнитура", hardware(d)],
                  ["Кромка", edge(d)],
                  ["Покрытие", coatings(d)],
                  ["Код", d.code ?? dash],
                  ["Фото и файлы", d.files.length ? `${d.files.length} — в файлах сделки` : dash],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-xs text-subtle">{k}</dt>
                  <dd className="break-words">{v}</dd>
                </div>
              ))}
            </dl>
            {d.notes ? <p className="mt-2 rounded-sm bg-sunken px-3 py-2 text-sm">{d.notes}</p> : null}
          </li>
        ))}
      </ol>

      {h.measurerNotes ? (
        <div className="border-t border-rule px-5 py-4 text-sm print:px-0">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Примечание замерщика</div>
          <p className="whitespace-pre-line">{h.measurerNotes}</p>
        </div>
      ) : null}
    </article>
  );
}
