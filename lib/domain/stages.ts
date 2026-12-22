// Этапы воронки DEMO. Системные этапы (с кодом) нельзя удалить: на них завязана автоматика.
// Названия и цвета руководитель меняет в настройках; здесь — только коды и палитра.

export const STAGE_CODES = [
  "new",
  "consult",
  "commercial",
  "awaiting_prepayment",
  "prepaid",
  "measurement_scheduled",
  "measured",
  "production",
  "ready",
  "installation",
  "won",
  "lost",
] as const;
export type StageCode = (typeof STAGE_CODES)[number];

/** Этапы, на которые сделку двигает только автоматика (или защищённые условием). */
export const GUARDED_STAGES: Partial<Record<StageCode, string>> = {
  prepaid: "Сначала внесите предоплату",
  measurement_scheduled: "Сначала назначьте замер",
  measured: "Этап ставится, когда замерщик отметит «Замер выполнен»",
  commercial: "Укажите сумму коммерческого предложения",
};

/** «Коммерческое отправлено»: перенос сюда — только с суммой КП (окно спрашивает её, база проверяет). */
export const OFFER_STAGE_CODE = "commercial" satisfies StageCode;

export const COLOR_KEYS = ["slate", "blue", "sky", "teal", "green", "lime", "amber", "orange", "red", "violet"] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];

// Классы написаны целиком, чтобы Tailwind нашёл их при сборке (динамические имена он не видит).
export const STAGE_DOT_CLASS: Record<ColorKey, string> = {
  slate: "bg-stage-slate",
  blue: "bg-stage-blue",
  sky: "bg-stage-sky",
  teal: "bg-stage-teal",
  green: "bg-stage-green",
  lime: "bg-stage-lime",
  amber: "bg-stage-amber",
  orange: "bg-stage-orange",
  red: "bg-stage-red",
  violet: "bg-stage-violet",
};

export const STAGE_TEXT_CLASS: Record<ColorKey, string> = {
  slate: "text-stage-slate",
  blue: "text-stage-blue",
  sky: "text-stage-sky",
  teal: "text-stage-teal",
  green: "text-stage-green",
  lime: "text-stage-lime",
  amber: "text-stage-amber",
  orange: "text-stage-orange",
  red: "text-stage-red",
  violet: "text-stage-violet",
};

export function isColorKey(value: string): value is ColorKey {
  return (COLOR_KEYS as readonly string[]).includes(value);
}
