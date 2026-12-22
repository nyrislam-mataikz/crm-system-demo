"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { count, moneyShort } from "@/lib/reports/format";

export type LineSeries = { key: string; label: string; color: "chart-1" | "chart-2"; values: number[] };

const STROKE: Record<LineSeries["color"], string> = { "chart-1": "var(--chart-1)", "chart-2": "var(--chart-2)" };
// формат подписей задаётся именем: функцию из серверного компонента в клиентский не передать
const FORMAT = { count, money: moneyShort } as const;
const SWATCH: Record<LineSeries["color"], string> = { "chart-1": "bg-chart-1", "chart-2": "bg-chart-2" };

/** «Круглый» шаг шкалы: 1, 2, 5 × 10ⁿ (для количеств — не меньше 1), чтобы подписи были 0, 10, 20, 30, а не 6, 13, 19. */
function niceStep(raw: number, integer: boolean): number {
  if (raw <= 0) return 1;
  const base = 10 ** Math.floor(Math.log10(raw));
  let step = 10 * base;
  for (const m of [1, 2, 5, 10]) {
    if (m * base >= raw) {
      step = m * base;
      break;
    }
  }
  return integer ? Math.max(1, Math.round(step)) : step;
}

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/**
 * Линейный график: одна ось Y, линии 2px, сетка едва заметная, легенда и подписи у концов линий (текст — цветом текста,
 * цвет — только у линии и метки), при наведении — перекрестие и подсказка со всеми значениями. «Таблица» — те же данные.
 */
export function LineChart({
  labels,
  series,
  format: formatKey,
  title,
  height = 240,
}: {
  labels: string[];
  series: LineSeries[];
  format: keyof typeof FORMAT;
  title: string;
  height?: number;
}) {
  const format = FORMAT[formatKey];
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);

  const n = labels.length;
  const multi = series.length > 1;
  const peak = Math.max(0, ...series.flatMap((s) => s.values));
  const step = niceStep(peak / 4, formatKey === "count");
  const max = Math.max(step, Math.ceil(peak / step) * step);
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
  // поля под подписи: слева — по самой длинной подписи шкалы, справа — по подписям у концов линий
  const tickChars = Math.max(...ticks.map((t) => format(t).length));
  const endChars = multi ? Math.max(...series.map((s) => s.label.length)) : 0;
  const pad = { left: Math.min(96, Math.max(32, tickChars * 6.5 + 12)), right: multi ? Math.min(110, endChars * 7 + 18) : 16, top: 12, bottom: 28 };
  const plotW = Math.max(0, width - pad.left - pad.right);
  const plotH = height - pad.top - pad.bottom;
  const x = (i: number) => pad.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v: number) => pad.top + plotH - (v / max) * plotH;
  // подписи по оси X — без наложений
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotW / 64))));
  const empty = series.every((s) => s.values.every((v) => v === 0));
  // подписи у концов линий: не налезают друг на друга
  const ends = series
    .map((s) => ({ s, y: y(s.values[n - 1] ?? 0) }))
    .sort((a, b) => a.y - b.y)
    .reduce<{ s: LineSeries; y: number }[]>((acc, cur) => {
      const prev = acc[acc.length - 1];
      acc.push({ s: cur.s, y: prev && cur.y - prev.y < 14 ? prev.y + 14 : cur.y });
      return acc;
    }, []);

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const i = n <= 1 ? 0 : Math.round((px / rect.width) * (n - 1));
    setHover(Math.min(n - 1, Math.max(0, i)));
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        {/* легенда — когда линий больше одной (одну называет заголовок) */}
        {multi
          ? series.map((s) => (
              <span key={s.key} className="inline-flex items-center gap-2 text-sm text-muted">
                <span className={cn("h-0.5 w-4 rounded-pill", SWATCH[s.color])} aria-hidden="true" />
                {s.label}
              </span>
            ))
          : null}
        <button
          type="button"
          onClick={() => setTable((t) => !t)}
          className="ml-auto rounded-pill px-3 py-1 text-sm font-medium text-accent hover:bg-accent-soft"
          aria-pressed={table}
        >
          {table ? "График" : "Таблица"}
        </button>
      </div>

      {table ? (
        <div className="max-h-80 overflow-auto rounded-md border border-rule">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-sunken text-left text-[11px] uppercase tracking-eyebrow text-subtle">
              <tr>
                <th className="px-3 py-2 font-semibold">Период</th>
                {series.map((s) => (
                  <th key={s.key} className="px-3 py-2 text-right font-semibold">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {labels.map((l, i) => (
                <tr key={l}>
                  <td className="px-3 py-1.5">{l}</td>
                  {series.map((s) => (
                    <td key={s.key} className="px-3 py-1.5 text-right tabular-nums">
                      {format(s.values[i] ?? 0)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={ref} className="relative" style={{ height }}>
          {width > 0 ? (
            <svg width={width} height={height} role="img" aria-label={`${title}. Подробные значения — в виде «Таблица».`}>
              {ticks.map((t) => (
                <g key={t}>
                  <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} stroke="var(--rule)" strokeWidth={1} />
                  <text x={pad.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-subtle text-[11px] tabular-nums">
                    {format(t)}
                  </text>
                </g>
              ))}
              {labels.map((l, i) =>
                i % every === 0 || i === n - 1 ? (
                  <text key={l} x={x(i)} y={height - 8} textAnchor={n <= 1 ? "middle" : i === 0 ? "start" : i === n - 1 ? "end" : "middle"} className="fill-subtle text-[11px]">
                    {l}
                  </text>
                ) : null,
              )}
              {series.map((s) => (
                <path
                  key={s.key}
                  d={s.values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")}
                  fill="none"
                  stroke={STROKE[s.color]}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ))}
              {n > 0 && !empty && multi
                ? ends.map(({ s, y: ly }) => (
                    <text key={s.key} x={x(n - 1) + 10} y={ly} dy="0.32em" className="fill-muted text-[12px]">
                      {s.label}
                    </text>
                  ))
                : null}
              {n === 1
                ? series.map((s) => <circle key={s.key} cx={x(0)} cy={y(s.values[0] ?? 0)} r={4} fill={STROKE[s.color]} stroke="var(--bg-raised)" strokeWidth={2} />)
                : null}
              {hover !== null ? (
                <g>
                  <line x1={x(hover)} x2={x(hover)} y1={pad.top} y2={pad.top + plotH} stroke="var(--rule-strong)" strokeWidth={1} />
                  {series.map((s) => (
                    <circle key={s.key} cx={x(hover)} cy={y(s.values[hover] ?? 0)} r={4} fill={STROKE[s.color]} stroke="var(--bg-raised)" strokeWidth={2} />
                  ))}
                </g>
              ) : null}
              <rect
                x={pad.left}
                y={pad.top}
                width={plotW}
                height={plotH}
                fill="transparent"
                onPointerMove={onMove}
                onPointerLeave={() => setHover(null)}
              />
            </svg>
          ) : null}
          {hover !== null && width > 0 ? (
            <div
              className="pointer-events-none absolute top-1 z-10 min-w-36 rounded-md border border-rule bg-raised px-3 py-2 text-sm shadow-lg"
              style={{ left: Math.min(Math.max(x(hover) - 72, 0), Math.max(0, width - 160)) }}
              role="status"
            >
              <div className="mb-1 text-xs font-semibold text-subtle">{labels[hover]}</div>
              {series.map((s) => (
                <div key={s.key} className="flex items-center justify-between gap-4">
                  <span className="inline-flex items-center gap-1.5 text-muted">
                    <span className={cn("size-2 rounded-pill", SWATCH[s.color])} aria-hidden="true" />
                    {s.label}
                  </span>
                  <span className="font-semibold tabular-nums">{format(s.values[hover] ?? 0)}</span>
                </div>
              ))}
            </div>
          ) : null}
          {empty ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="rounded-pill bg-sunken px-3 py-1 text-sm text-muted">За этот период данных нет</span>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
