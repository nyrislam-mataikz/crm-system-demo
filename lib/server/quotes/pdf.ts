import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as pdfmakeModule from "pdfmake";
import type { Content, TDocumentDefinitions, TableCell } from "pdfmake/interfaces";
import { formatDateRu } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { QUOTE_COMPANY, QUOTE_CONTACT_TEXT, QUOTE_TECH_SPEC, QUOTE_UNIT_LABEL, lineView, percentLabel, quoteConditions, type QuoteLine, type QuoteTotals } from "@/lib/domain/quotes";

// PDF коммерческого предложения по фирменному макету DEMO (Canva «Ком-Предложение»):
// альбомный A4, обложка с фото и логотипом, затем страницы с таблицей позиций в стиле макета.
// Шрифт Montserrat (SIL OFL) и графика макета лежат рядом — PDF не зависит от сервера, чужих файлов и ссылок не читает.

export type QuotePdfInput = {
  /** «1037-1» */
  number: string;
  /** дата составления, ISO (Алматы) */
  date: string;
  validUntil: string | null;
  client: { name: string; phone: string | null; address: string | null };
  manager: { name: string };
  lines: QuoteLine[];
  discountPercent: string;
  totals: QuoteTotals;
  notes: string | null;
  /** «70.00» — из настроек компании */
  prepaymentPercent: string;
  productionTermDays: number | null;
  /** обложка с фото (по умолчанию есть); без неё номер, клиент и объект — заголовком над таблицей */
  cover?: boolean;
  /** «Техническое описание конструкции» под таблицей (по умолчанию есть) */
  techSpec?: boolean;
};

const DIR = path.join(process.cwd(), "lib", "server", "quotes");
const FONT_DIR = path.join(DIR, "fonts");
const ASSET_DIR = path.join(DIR, "assets");

// цвета макета
const PAGE_BG = "#e9ecf0";
const HEAD_BG = "#c3d7fb";
const NAVY = "#000b5e";
const INK = "#000000";
const WHITE = "#ffffff";

// альбомный A4 в пунктах
const PAGE_W = 841.89;
const PAGE_H = 595.28;
const MARGIN_X = 40;

// pdfmake — один экземпляр на процесс (CommonJS): методы должны вызываться на нём, а не на обёртке модуля
const pdfmake: typeof pdfmakeModule = (pdfmakeModule as { default?: typeof pdfmakeModule }).default ?? pdfmakeModule;

let fontsReady = false;
function ensureFonts(): void {
  if (fontsReady) return;
  const read = (f: string) => readFileSync(path.join(FONT_DIR, f));
  pdfmake.addFonts({
    Montserrat: {
      normal: read("Montserrat-Regular.ttf"),
      bold: read("Montserrat-SemiBold.ttf"),
      italics: read("Montserrat-Medium.ttf"),
      bolditalics: read("Montserrat-Bold.ttf"),
    },
  });
  // PDF собирается только из переданных данных: ни файлов с диска, ни картинок по ссылкам
  pdfmake.setLocalAccessPolicy(() => false);
  pdfmake.setUrlAccessPolicy(() => false);
  fontsReady = true;
}

const ASSET_FILES = {
  cover: "cover-bg.jpg",
  logoWhite: "logo-white.png",
  logoHeader: "logo-header.png",
  pin: "icon-pin.png",
  site: "icon-site.png",
  instagram: "icon-instagram.png",
  phone: "icon-phone.png",
  whatsapp: "icon-whatsapp.png",
} as const;
type AssetKey = keyof typeof ASSET_FILES;

let assetsCache: Record<AssetKey, string> | null = null;
/** Графика макета как data-URL (читается один раз на процесс). */
function assets(): Record<AssetKey, string> {
  if (assetsCache) return assetsCache;
  const out = {} as Record<AssetKey, string>;
  for (const [key, file] of Object.entries(ASSET_FILES) as [AssetKey, string][]) {
    const mime = file.endsWith(".jpg") ? "image/jpeg" : "image/png";
    out[key] = `data:${mime};base64,${readFileSync(path.join(ASSET_DIR, file)).toString("base64")}`;
  }
  assetsCache = out;
  return out;
}

const money = (v: string) => formatMoney(v, false);

const HEAD = ["№", "НАИМЕНОВАНИЕ", "РАЗМЕР, ММ", "КОЛ-ВО", "ЕД. ИЗМ", "ЦЕНА, ТГ", "СУММА, ТГ."];
// ширины колонок как в макете (сумма = ширина таблицы)
const WIDTHS = [36, "*", 92, 77, 98, 74, 88];

/** Обложка: фон макета, синий блок с логотипом, заголовок, номер КП, контакты внизу. */
function coverPage(q: QuotePdfInput, img: Record<AssetKey, string>): Content[] {
  const footerY = PAGE_H - 52;
  const client = q.client.name.trim();
  return [
    { image: img.cover, width: PAGE_W, height: PAGE_H, absolutePosition: { x: 0, y: 0 } },
    { canvas: [{ type: "rect", x: 0, y: 0, w: 179, h: 178.5, color: NAVY }], absolutePosition: { x: 59, y: 0 } },
    { image: img.logoWhite, width: 100.4, absolutePosition: { x: 98.7, y: 54.8 } },
    {
      text: ["КОММЕРЧЕСКОЕ\n", "ПРЕДЛОЖЕНИЕ"],
      font: "Montserrat",
      bold: true,
      italics: true, // Montserrat Bold (см. ensureFonts)
      fontSize: 36,
      color: WHITE,
      lineHeight: 1.08,
      absolutePosition: { x: 59, y: 208 },
    },
    {
      text: [`№ ${q.number} от ${formatDateRu(q.date)}`, client ? `   ·   для: ${client}` : ""],
      fontSize: 10,
      color: WHITE,
      absolutePosition: { x: 61, y: 322 },
    },
    // объект (адрес) — как в образце генератора КП
    ...(q.client.address
      ? [{ text: `Объект: ${q.client.address}`, fontSize: 9, color: WHITE, absolutePosition: { x: 61, y: 338 }, width: PAGE_W - 122 } as Content]
      : []),
    // контакты: иконки + текст, разделители
    { image: img.phone, width: 11.2, absolutePosition: { x: 62.8, y: footerY } },
    { image: img.whatsapp, width: 11.2, absolutePosition: { x: 78, y: footerY + 0.4 } },
    { text: QUOTE_COMPANY.phone, fontSize: 8.5, color: WHITE, absolutePosition: { x: 93, y: footerY + 1.2 } },
    { canvas: [{ type: "line", x1: 0, y1: 0, x2: 0, y2: 10.4, lineWidth: 0.75, lineColor: WHITE }], absolutePosition: { x: 188.6, y: footerY + 0.6 } },
    { image: img.instagram, width: 11.2, absolutePosition: { x: 207.2, y: footerY } },
    { text: QUOTE_COMPANY.instagram, fontSize: 8.5, color: WHITE, absolutePosition: { x: 222, y: footerY + 1.2 } },
    { canvas: [{ type: "line", x1: 0, y1: 0, x2: 0, y2: 10.4, lineWidth: 0.75, lineColor: WHITE }], absolutePosition: { x: 293.2, y: footerY + 0.6 } },
    { image: img.site, width: 11.2, absolutePosition: { x: 311.4, y: footerY } },
    { text: QUOTE_COMPANY.site, fontSize: 8.5, color: WHITE, absolutePosition: { x: 326, y: footerY + 1.2 } },
    { image: img.pin, width: 16.5, absolutePosition: { x: 490.8, y: footerY - 2.5 } },
    { text: `Адрес: ${QUOTE_COMPANY.address}`, fontSize: 8.5, color: WHITE, absolutePosition: { x: 508, y: footerY + 1.2 } },
    { text: "", pageBreak: "after" },
  ];
}

/** Без обложки: заголовок над таблицей — номер и дата, клиент, объект (как в образце генератора КП). */
function titleBlock(q: QuotePdfInput): Content[] {
  const meta: string[] = [`№ ${q.number} от ${formatDateRu(q.date)}`];
  if (q.client.name.trim()) meta.push(`Клиент: ${q.client.name.trim()}`);
  if (q.client.address) meta.push(`Объект: ${q.client.address}`);
  return [
    { text: "КОММЕРЧЕСКОЕ ПРЕДЛОЖЕНИЕ", bold: true, italics: true, fontSize: 14, color: NAVY, alignment: "center", characterSpacing: 1.5 },
    { text: meta.join("   ·   "), fontSize: 8.5, alignment: "center", margin: [0, 4, 0, 10] },
  ];
}

/** Шапка страниц с таблицей: логотип, условия сотрудничества, контакты. */
function pageHeader(q: QuotePdfInput, img: Record<AssetKey, string>): Content {
  const conditions = quoteConditions(q);
  return {
    columns: [
      { width: 300, image: img.logoHeader, fit: [130, 34] },
      {
        width: 240,
        stack: [{ text: "Условия сотрудничества:", bold: true, fontSize: 7.5 }, { ul: conditions, fontSize: 7.5, margin: [4, 1, 0, 0] }],
      },
      { width: "*", text: "" },
      {
        width: 210,
        columns: [
          { width: 9, image: img.phone, margin: [0, 1, 0, 0] },
          { width: "*", text: QUOTE_CONTACT_TEXT, fontSize: 7.5, alignment: "justify", margin: [3, 0, 0, 0] },
        ],
      },
    ],
    margin: [MARGIN_X, 22, MARGIN_X, 0],
  };
}

/** «Техническое описание конструкции» под таблицей — одним блоком, не разрывается между страницами. */
function techSpec(): Content {
  return {
    unbreakable: true,
    margin: [0, 14, 0, 0],
    table: {
      widths: ["*"],
      body: [
        [
          {
            fillColor: WHITE,
            margin: [10, 8, 10, 8],
            stack: [
              { text: "ТЕХНИЧЕСКОЕ ОПИСАНИЕ КОНСТРУКЦИИ", bold: true, fontSize: 8, color: NAVY, margin: [0, 0, 0, 4] },
              { ul: QUOTE_TECH_SPEC.map((t) => ({ text: [{ text: `${t.title}: `, bold: true }, t.text] })), fontSize: 7.5 },
            ],
          },
        ],
      ],
    },
    layout: { hLineWidth: () => 0.75, vLineWidth: () => 0.75, hLineColor: () => INK, vLineColor: () => INK },
  };
}

export function quoteDocDefinition(q: QuotePdfInput): TDocumentDefinitions {
  const img = assets();
  const rows: TableCell[][] = q.lines.map((line, i) => {
    const v = lineView(line);
    const nameStack: Content[] = [{ text: v.name }];
    for (const d of v.details) nameStack.push({ text: `• ${d}` });
    const sizeStack: Content[] = [{ text: v.size ?? "" }];
    if (v.sizeNote) sizeStack.push({ text: v.sizeNote, fontSize: 7, color: "#4b4f58", margin: [0, 2, 0, 0] });
    const mid = { verticalAlignment: "middle" as const, alignment: "center" as const };
    return [
      { text: String(i + 1), ...mid },
      { stack: nameStack, verticalAlignment: "middle", margin: [8, 0, 8, 0] },
      { stack: sizeStack, ...mid },
      { text: String(v.qty), ...mid },
      { text: QUOTE_UNIT_LABEL[v.unit], ...mid },
      { text: money(v.price), ...mid },
      { text: money(v.total), ...mid },
    ];
  });

  const hasDiscount = q.totals.discountAmount !== "0.00";
  // итоги — одна строка таблицы (со скидкой — две подписи), чтобы не разъезжались по страницам
  const totalLines: Content[] = [{ text: `ОБЩАЯ СУММА: ${money(q.totals.subtotal)} тг`, bold: true, fontSize: hasDiscount ? 9 : 10.5 }];
  if (hasDiscount) totalLines.push({ text: `ОБЩАЯ СУММА СО СКИДКОЙ ${percentLabel(q.discountPercent)}%: ${money(q.totals.total)} тг`, bold: true, fontSize: 10.5, margin: [0, 4, 0, 0] });
  const totalsRows: TableCell[][] = [[{ stack: totalLines, colSpan: 7, alignment: "right", margin: [0, 4, 8, 4] }, {}, {}, {}, {}, {}, {}]];
  if (q.notes) totalsRows.push([{ text: [{ text: "Примечание: ", bold: true }, q.notes], colSpan: 7, margin: [8, 2, 8, 2] }, {}, {}, {}, {}, {}, {}]);

  const body: TableCell[][] = [
    HEAD.map((t): TableCell => ({ text: t, bold: true, fontSize: 7.5, alignment: "center", fillColor: HEAD_BG, verticalAlignment: "middle", margin: [2, 4, 2, 4] })),
    ...rows,
    ...totalsRows,
  ];

  const withCover = q.cover !== false;
  // страницы до таблицы: обложка — первая; без неё нумерация и шапка начинаются с первой страницы
  const skip = withCover ? 1 : 0;
  const content: Content[] = [
    ...(withCover ? coverPage(q, img) : titleBlock(q)),
    {
      table: { headerRows: 1, widths: WIDTHS, body, dontBreakRows: true },
      layout: {
        hLineWidth: () => 0.75,
        vLineWidth: () => 0.75,
        hLineColor: () => INK,
        vLineColor: () => INK,
        paddingTop: () => 9,
        paddingBottom: () => 9,
        paddingLeft: () => 4,
        paddingRight: () => 4,
      },
    },
    ...(q.techSpec === false ? [] : [techSpec()]),
  ];

  return {
    pageSize: "A4",
    pageOrientation: "landscape",
    pageMargins: [MARGIN_X, 90, MARGIN_X, 36],
    info: { title: `DEMO — КП № ${q.number}`, author: QUOTE_COMPANY.name, creator: "DEMO CRM", producer: "DEMO CRM" },
    defaultStyle: { font: "Montserrat", fontSize: 7.5, color: INK, lineHeight: 1.25 },
    background: (page) => (page <= skip ? null : { canvas: [{ type: "rect", x: 0, y: 0, w: PAGE_W, h: PAGE_H, color: PAGE_BG }] }),
    header: (page) => (page <= skip ? null : pageHeader(q, img)),
    footer: (page, pages) =>
      page <= skip
        ? null
        : {
            columns: [
              { text: `КП № ${q.number} от ${formatDateRu(q.date)} · менеджер ${q.manager.name}`, fontSize: 7, color: "#4b4f58" },
              { text: `${page - skip} / ${pages - skip}`, alignment: "right", fontSize: 7, color: "#4b4f58" },
            ],
            margin: [MARGIN_X, 12, MARGIN_X, 0],
          },
    content,
  };
}

/** Байты PDF. */
export async function renderQuotePdf(q: QuotePdfInput): Promise<Uint8Array> {
  ensureFonts();
  const buf = await pdfmake.createPdf(quoteDocDefinition(q)).getBuffer();
  return new Uint8Array(buf);
}
