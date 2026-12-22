"use client";

import Image from "next/image";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { formatDateRu } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import {
  QUOTE_COMPANY,
  QUOTE_CONTACT_TEXT,
  QUOTE_TECH_SPEC,
  QUOTE_UNIT_LABEL,
  lineView,
  percentLabel,
  quoteConditions,
  type QuoteLayout,
  type QuoteLine,
  type QuoteTotals,
} from "@/lib/domain/quotes";
import coverBg from "@/lib/server/quotes/assets/cover-bg.jpg";
import iconInstagram from "@/lib/server/quotes/assets/icon-instagram.png";
import iconPhone from "@/lib/server/quotes/assets/icon-phone.png";
import iconPin from "@/lib/server/quotes/assets/icon-pin.png";
import iconSite from "@/lib/server/quotes/assets/icon-site.png";
import iconWhatsapp from "@/lib/server/quotes/assets/icon-whatsapp.png";
import logoHeader from "@/lib/server/quotes/assets/logo-header.png";
import logoWhite from "@/lib/server/quotes/assets/logo-white.png";

// Предпросмотр КП в браузере — по тем же размерам, что PDF (lib/server/quotes/pdf.ts): альбомный A4 в пунктах,
// 1 пункт = 1 пиксель макета, затем масштаб под ширину колонки. Цвета и шрифт (Montserrat) — как в PDF.

const PAGE_W = 841.89;
const PAGE_H = 595.28;
const NAVY = "#000b5e";
const PAGE_BG = "#e9ecf0";
const HEAD_BG = "#c3d7fb";
const MUTED = "#4b4f58";
const WIDTHS = [36, null, 92, 77, 98, 74, 88] as const;
const HEAD = ["№", "НАИМЕНОВАНИЕ", "РАЗМЕР, ММ", "КОЛ-ВО", "ЕД. ИЗМ", "ЦЕНА, ТГ", "СУММА, ТГ."];

export type QuotePreviewData = {
  /** ожидаемый номер «1033-2» (окончательный выдаётся при составлении) */
  number: string;
  date: string;
  validUntil: string | null;
  clientName: string;
  object: string | null;
  managerName: string;
  lines: QuoteLine[];
  /** номера строк (с 0) без цены — в предпросмотре помечены */
  unpriced: ReadonlySet<number>;
  discountPercent: string;
  totals: QuoteTotals;
  notes: string | null;
  prepaymentPercent: string;
  productionTermDays: number | null;
  layout: QuoteLayout;
};

const money = (v: string) => formatMoney(v, false);

/** Лист макета шириной PAGE_W, уменьшенный под ширину колонки. */
function Scaled({ children, label }: { children: ReactNode; label: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ scale: 0, height: 0 });
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const update = () => {
      const scale = o.clientWidth / PAGE_W;
      setBox({ scale, height: i.offsetHeight * scale });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(o);
    ro.observe(i);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={outer} role="img" aria-label={label} className="relative w-full overflow-hidden rounded-sm shadow-lg ring-1 ring-black/10" style={{ height: box.height || undefined }}>
      <div ref={inner} className="absolute left-0 top-0 origin-top-left font-display text-black" style={{ width: PAGE_W, transform: `scale(${box.scale})`, visibility: box.scale ? "visible" : "hidden" }}>
        {children}
      </div>
    </div>
  );
}

function CoverPage({ q }: { q: QuotePreviewData }) {
  const footerY = PAGE_H - 52;
  const client = q.clientName.trim();
  const at = (x: number, y: number) => ({ position: "absolute" as const, left: x, top: y });
  const small = { fontSize: 8.5, lineHeight: "11px", color: "#fff" };
  return (
    <div className="relative overflow-hidden" style={{ width: PAGE_W, height: PAGE_H }}>
      <Image src={coverBg} alt="" fill sizes="(min-width: 1024px) 60vw, 100vw" className="object-cover" priority />
      <div style={{ ...at(59, 0), width: 179, height: 178.5, background: NAVY }} />
      <Image src={logoWhite} alt="DEMO" style={{ ...at(98.7, 54.8), width: 100.4, height: "auto" }} />
      <div className="font-bold text-white" style={{ ...at(59, 208), fontSize: 36, lineHeight: 1.08 }}>
        КОММЕРЧЕСКОЕ
        <br />
        ПРЕДЛОЖЕНИЕ
      </div>
      <div className="text-white" style={{ ...at(61, 322), fontSize: 10 }}>
        № {q.number} от {formatDateRu(q.date)}
        {client ? `   ·   для: ${client}` : ""}
      </div>
      {q.object ? (
        <div className="text-white" style={{ ...at(61, 338), fontSize: 9, width: PAGE_W - 122 }}>
          Объект: {q.object}
        </div>
      ) : null}
      <Image src={iconPhone} alt="" style={{ ...at(62.8, footerY), width: 11.2, height: "auto" }} />
      <Image src={iconWhatsapp} alt="" style={{ ...at(78, footerY + 0.4), width: 11.2, height: "auto" }} />
      <div style={{ ...at(93, footerY + 1.2), ...small }}>{QUOTE_COMPANY.phone}</div>
      <div style={{ ...at(188.6, footerY + 0.6), width: 0.75, height: 10.4, background: "#fff" }} />
      <Image src={iconInstagram} alt="" style={{ ...at(207.2, footerY), width: 11.2, height: "auto" }} />
      <div style={{ ...at(222, footerY + 1.2), ...small }}>{QUOTE_COMPANY.instagram}</div>
      <div style={{ ...at(293.2, footerY + 0.6), width: 0.75, height: 10.4, background: "#fff" }} />
      <Image src={iconSite} alt="" style={{ ...at(311.4, footerY), width: 11.2, height: "auto" }} />
      <div style={{ ...at(326, footerY + 1.2), ...small }}>{QUOTE_COMPANY.site}</div>
      <Image src={iconPin} alt="" style={{ ...at(490.8, footerY - 2.5), width: 16.5, height: "auto" }} />
      <div style={{ ...at(508, footerY + 1.2), ...small }}>Адрес: {QUOTE_COMPANY.address}</div>
    </div>
  );
}

const cell = "border-[0.75px] border-black px-1 py-[9px] align-middle";

function TablePage({ q }: { q: QuotePreviewData }) {
  const conditions = quoteConditions(q);
  const hasDiscount = q.totals.discountAmount !== "0.00";
  const meta = [`№ ${q.number} от ${formatDateRu(q.date)}`];
  if (q.clientName.trim()) meta.push(`Клиент: ${q.clientName.trim()}`);
  if (q.object) meta.push(`Объект: ${q.object}`);
  return (
    <div className="flex flex-col" style={{ width: PAGE_W, minHeight: PAGE_H, background: PAGE_BG, fontSize: 7.5, lineHeight: 1.25 }}>
      {/* шапка страницы: логотип, условия, контакты */}
      <div className="flex" style={{ padding: "22px 40px 0", minHeight: 90 }}>
        <div style={{ width: 300 }}>
          <Image src={logoHeader} alt="DEMO CRM" style={{ width: "auto", height: "auto", maxWidth: 130, maxHeight: 34 }} />
        </div>
        <div style={{ width: 240 }}>
          <div className="font-semibold">Условия сотрудничества:</div>
          <ul className="list-disc" style={{ paddingLeft: 14, marginTop: 1 }}>
            {conditions.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
        <div className="flex-1" />
        <div className="flex" style={{ width: 210 }}>
          <Image src={iconPhone} alt="" style={{ width: 9, height: 9, marginTop: 1 }} />
          <p className="text-justify" style={{ marginLeft: 3 }}>
            {QUOTE_CONTACT_TEXT}
          </p>
        </div>
      </div>

      <div style={{ padding: "0 40px" }}>
        {q.layout.cover ? null : (
          <div className="text-center" style={{ marginBottom: 10 }}>
            <div className="font-bold" style={{ fontSize: 14, color: NAVY, letterSpacing: 1.5 }}>
              КОММЕРЧЕСКОЕ ПРЕДЛОЖЕНИЕ
            </div>
            <div style={{ fontSize: 8.5, marginTop: 4 }}>{meta.join("   ·   ")}</div>
          </div>
        )}
        <table className="w-full border-collapse" style={{ tableLayout: "fixed" }}>
          <colgroup>
            {WIDTHS.map((w, i) => (
              <col key={i} style={w ? { width: w } : undefined} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {HEAD.map((h) => (
                <th key={h} className={cn(cell, "py-1 text-center font-semibold")} style={{ background: HEAD_BG }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {q.lines.length === 0 ? (
              <tr>
                <td colSpan={7} className={cn(cell, "text-center")} style={{ color: MUTED, fontSize: 9, padding: 22 }}>
                  Добавьте позиции слева — они появятся здесь
                </td>
              </tr>
            ) : (
              q.lines.map((line, i) => {
                const v = lineView(line);
                const noPrice = q.unpriced.has(i);
                return (
                  <tr key={i}>
                    <td className={cn(cell, "text-center")}>{i + 1}</td>
                    <td className={cell} style={{ paddingLeft: 12, paddingRight: 12 }}>
                      <div>{v.name}</div>
                      {v.details.map((d) => (
                        <div key={d}>• {d}</div>
                      ))}
                    </td>
                    <td className={cn(cell, "text-center")}>
                      {v.size ?? ""}
                      {v.sizeNote ? <div style={{ fontSize: 7, color: MUTED, marginTop: 2 }}>{v.sizeNote}</div> : null}
                    </td>
                    <td className={cn(cell, "text-center")}>{v.qty}</td>
                    <td className={cn(cell, "text-center")}>{QUOTE_UNIT_LABEL[v.unit]}</td>
                    <td className={cn(cell, "text-center")} style={noPrice ? { color: "#c0262d", fontWeight: 600 } : undefined}>
                      {noPrice ? "нет цены" : money(v.price)}
                    </td>
                    <td className={cn(cell, "text-center")}>{noPrice ? "—" : money(v.total)}</td>
                  </tr>
                );
              })
            )}
            <tr>
              <td colSpan={7} className={cn(cell, "text-right font-semibold")} style={{ padding: "8px 12px" }}>
                <div style={{ fontSize: hasDiscount ? 9 : 10.5 }}>ОБЩАЯ СУММА: {money(q.totals.subtotal)} тг</div>
                {hasDiscount ? (
                  <div style={{ fontSize: 10.5, marginTop: 4 }}>
                    ОБЩАЯ СУММА СО СКИДКОЙ {percentLabel(q.discountPercent)}%: {money(q.totals.total)} тг
                  </div>
                ) : null}
              </td>
            </tr>
            {q.notes ? (
              <tr>
                <td colSpan={7} className={cell} style={{ padding: "4px 12px" }}>
                  <span className="font-semibold">Примечание: </span>
                  {q.notes}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>

        {q.layout.techSpec ? (
          <div className="border-[0.75px] border-black bg-white" style={{ marginTop: 14, padding: "8px 10px" }}>
            <div className="font-semibold" style={{ fontSize: 8, color: NAVY, marginBottom: 4 }}>
              ТЕХНИЧЕСКОЕ ОПИСАНИЕ КОНСТРУКЦИИ
            </div>
            <ul className="list-disc" style={{ paddingLeft: 14 }}>
              {QUOTE_TECH_SPEC.map((t) => (
                <li key={t.title}>
                  <span className="font-semibold">{t.title}: </span>
                  {t.text}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      <div className="mt-auto flex justify-between" style={{ padding: "14px 40px 16px", fontSize: 7, color: MUTED }}>
        <span>
          КП № {q.number} от {formatDateRu(q.date)} · менеджер {q.managerName}
        </span>
        <span>1 / 1</span>
      </div>
    </div>
  );
}

export type PreviewPage = "table" | "cover";

/** Как КП увидит клиент: лист расчёта и обложка — по выбору. */
export function QuotePreview({ data, page }: { data: QuotePreviewData; page: PreviewPage }) {
  if (page === "cover" && data.layout.cover) {
    return (
      <Scaled label="Обложка КП">
        <CoverPage q={data} />
      </Scaled>
    );
  }
  return (
    <Scaled label="Страница расчёта КП">
      <TablePage q={data} />
    </Scaled>
  );
}
