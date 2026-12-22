import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import { bizToday } from "@/lib/domain/dates";
import { measurementBadge, type MeasurementLike } from "@/lib/domain/measurement";
import { fromTiyn, percentOf } from "@/lib/domain/money";
import { paymentState } from "@/lib/domain/payment-state";
import { STAGE_DOT_CLASS, type ColorKey } from "@/lib/domain/stages";
import { taskSignal } from "@/lib/domain/task-signal";

export function StageDot({ colorKey, className }: { colorKey: ColorKey; className?: string }) {
  return <span className={cn("inline-block size-2.5 shrink-0 rounded-pill", STAGE_DOT_CLASS[colorKey], className)} aria-hidden="true" />;
}

export function MeasurementBadgeView({ m, className }: { m: MeasurementLike | null; className?: string }) {
  const badge = measurementBadge(m, bizToday());
  if (!badge) return null;
  return (
    <Badge tone={badge.tone} className={className}>
      {badge.label}
    </Badge>
  );
}

/** Точка-метка вместо надписи: текст — во всплывающей подсказке при наведении (и для экранного диктора). */
function SignalDot({ dotClass, label, className }: { dotClass: string; label: string; className?: string }) {
  return (
    <span role="img" aria-label={label} className={cn("group/dot relative inline-flex h-5 items-center px-1", className)}>
      <span className={cn("size-2.5 shrink-0 rounded-pill", dotClass)} aria-hidden="true" />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-full left-0 z-20 mb-1 hidden whitespace-nowrap rounded-sm bg-inverse px-2 py-1 text-xs font-medium text-ink-inverse shadow-sm group-hover/dot:block"
      >
        {label}
      </span>
    </span>
  );
}

/** Пустой кружок — задача есть, но не сегодня. */
const RING = "border-[1.5px] border-task-ring";

/**
 * Метка задач открытой сделки — четыре состояния, чтобы карточки не пестрели:
 *  • просрочена — красная заливка «Просрочено»;
 *  • сегодня — зелёная «Задача сегодня ЧЧ:ММ»;
 *  • есть, но не сегодня (завтра и позже) — пустой кружок, срок в подсказке; галочка «Даты задач» показывает его текстом
 *    (атрибут data-dates="on" на обёртке страницы с классом group/dates — переключается без перезагрузки);
 *  • нет задач — оранжевая точка.
 */
export function TaskSignalBadge({ nextTaskAt, openTasks }: { nextTaskAt: string | null; openTasks: number }) {
  const s = taskSignal(nextTaskAt, openTasks);
  if (s.kind === "none") return <SignalDot dotClass="bg-task-none-dot" label={s.title} />;
  if (s.kind === "tomorrow" || s.kind === "later") {
    return (
      <>
        <SignalDot dotClass={RING} label={`${s.label}. ${s.title}`} className="group-data-[dates=on]/dates:hidden" />
        <span title={s.title} className="hidden items-center gap-1.5 whitespace-nowrap rounded-pill bg-sunken px-2.5 py-0.5 text-xs font-semibold text-muted group-data-[dates=on]/dates:inline-flex">
          <span className={cn("size-2 shrink-0 rounded-pill", RING)} aria-hidden="true" />
          {s.label}
        </span>
      </>
    );
  }
  if (s.kind === "overdue") {
    return (
      <Badge tone="overdue" title={s.title}>
        <span className="size-1.5 shrink-0 rounded-pill bg-current" aria-hidden="true" />
        {s.label}
      </Badge>
    );
  }
  return (
    <Badge tone="success" title={s.title}>
      <span className="size-1.5 shrink-0 rounded-pill bg-current" aria-hidden="true" />
      {s.label}
    </Badge>
  );
}

const PAYMENT_TITLE = {
  partial: "Внесено меньше нужной предоплаты",
  prepaid: "Предоплата внесена",
  full: "Оплачено полностью",
} as const;

/** Оплата: что-то внесено — фиолетовая; предоплата набрана — зелёная; 100% — сплошная зелёная заливка. */
export function PaymentBadge({ amount, netPaid, requiredPrepayment }: { amount: string | null; netPaid: string; requiredPrepayment: string | null }) {
  const p = paymentState(amount, netPaid, requiredPrepayment);
  if (p.state === "none") return null;
  const tone = p.state === "full" ? "payFull" : p.state === "prepaid" ? "success" : "payPartial";
  return (
    <Badge tone={tone} title={PAYMENT_TITLE[p.state]}>
      {p.share !== null ? `Оплачено ${Math.min(p.share, 100)}%` : "Есть оплата"}
    </Badge>
  );
}

export const SOURCE_LABEL: Record<string, string> = {
  whatsapp: "WhatsApp",
  whatsapp_ad: "WhatsApp · реклама",
  telegram: "Telegram",
  instagram: "Instagram",
  facebook: "Facebook",
  website: "Сайт",
  phone: "Звонок",
  walk_in: "Пришёл в офис",
  referral: "По рекомендации",
  amo_import: "Из amoCRM",
  manual: "Вручную",
  other: "Другое",
};

export function requiredPrepaymentFor(amount: string | null, percent: string): string | null {
  if (!amount) return null;
  return percentOf(amount, percent);
}

export { fromTiyn };
