import { cn } from "@/lib/cn";

const TONE = { accent: "bg-accent", success: "bg-success", warning: "bg-warning", danger: "bg-danger" } as const;
export type ProgressTone = keyof typeof TONE;

/** Тонкая полоса прогресса (как полосы в отчётах): скруглённый конец, 0–100 %, цвет — по состоянию. */
export function ProgressBar({ percent, tone = "accent", className, label }: { percent: number; tone?: ProgressTone; className?: string; label: string }) {
  const p = Math.min(100, Math.max(0, percent));
  return (
    <div className={cn("h-2 overflow-hidden rounded-pill bg-sunken", !/(^|\s)w-/.test(className ?? "") && "w-full", className)} role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className={cn("h-full rounded-r-[4px]", TONE[tone])} style={{ width: `${p}%`, minWidth: p > 0 ? 4 : 0 }} />
    </div>
  );
}

const RING_STROKE: Record<ProgressTone, string> = { accent: "var(--accent)", success: "var(--success)", warning: "var(--warning)", danger: "var(--danger)" };

/** Кольцо прогресса для «Моего плана»: крупный процент в центре, одна дуга, цвет — по состоянию. */
export function ProgressRing({ percent, tone = "accent", size = 148, label, children }: { percent: number; tone?: ProgressTone; size?: number; label: string; children?: React.ReactNode }) {
  const p = Math.min(100, Math.max(0, percent));
  const stroke = 10;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} role="img" aria-label={`${label}: ${Math.round(percent)} %`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--bg-sunken)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={RING_STROKE[tone]}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - p / 100)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: "stroke-dashoffset 600ms ease-out" }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}

/** Тон по выполнению плана: ≥100 % — успех, по темпу — норма или отставание. */
export function planTone(percent: number, pacePercent: number): ProgressTone {
  if (percent >= 100) return "success";
  if (pacePercent <= 0) return "accent";
  return percent >= pacePercent * 0.8 ? "accent" : "warning";
}
