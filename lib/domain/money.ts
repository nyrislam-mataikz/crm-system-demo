// Деньги без float: в коде — строки «1250000.50» и целые тиыны (bigint), в БД — numeric(14,2).
// Валюта одна — тенге (KZT), но всегда хранится рядом с суммой.

export const CURRENCY = "KZT" as const;
export type Currency = typeof CURRENCY;

const MONEY_RE = /^-?\d{1,12}(\.\d{1,2})?$/;

/** Строка суммы в каноническом виде «1250000.50» или null, если ввод некорректен. */
export function normalizeMoney(value: string): string | null {
  const t = value.trim();
  if (!MONEY_RE.test(t)) return null;
  return fromTiyn(toTiyn(t));
}

export function toTiyn(value: string): bigint {
  const t = value.trim();
  if (!MONEY_RE.test(t)) throw new Error("invalid_money");
  const negative = t.startsWith("-");
  const [int = "0", frac = ""] = (negative ? t.slice(1) : t).split(".");
  const tiyn = BigInt(int) * 100n + BigInt((frac + "00").slice(0, 2));
  return negative ? -tiyn : tiyn;
}

export function fromTiyn(tiyn: bigint): string {
  const negative = tiyn < 0n;
  const abs = negative ? -tiyn : tiyn;
  const int = abs / 100n;
  const frac = abs % 100n;
  return `${negative ? "-" : ""}${int}.${frac.toString().padStart(2, "0")}`;
}

/** Процент от суммы с округлением «половина вверх» до тиына. Процент — строка/число с ≤2 знаками. */
export function percentOf(amount: string, percent: string | number): string {
  const amt = toTiyn(amount);
  const pctHundredths = toTiyn(String(percent)); // 70 → 7000 (сотые доли процента)
  if (pctHundredths < 0n || pctHundredths > 10000n) throw new Error("invalid_percent");
  const numerator = amt * pctHundredths; // тиыны × сотые доли процента
  const denominator = 10000n;
  const sign = numerator < 0n ? -1n : 1n;
  const absNum = numerator < 0n ? -numerator : numerator;
  const rounded = (absNum + denominator / 2n) / denominator;
  return fromTiyn(sign * rounded);
}

/** «1 250 000 ₸», дробная часть показывается только если она есть. */
export function formatMoney(value: string | null | undefined, withCurrency = true): string {
  if (value == null || value === "") return "";
  let tiyn: bigint;
  try {
    tiyn = toTiyn(value);
  } catch {
    return "";
  }
  const canonical = fromTiyn(tiyn);
  const negative = canonical.startsWith("-");
  const [int = "0", frac = "00"] = (negative ? canonical.slice(1) : canonical).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const body = frac === "00" ? grouped : `${grouped},${frac}`;
  return `${negative ? "−" : ""}${body}${withCurrency ? " ₸" : ""}`;
}

// ── Поле ввода суммы: пробелы по тысячам прямо при вводе (из шаблона crm/components/ui.tsx) ──
// В состоянии хранится «сырое» число строкой («1250000» или «1250000.5»), на экране — «1 250 000».
export const groupThousands = (raw: string): string => {
  if (!raw) return "";
  const [int = "", dec] = raw.split(".");
  const g = int.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return dec !== undefined ? `${g},${dec}` : g;
};

export const parseMoneyInput = (text: string): string => {
  const t = text.replace(/[\s ]/g, "").replace(",", ".").replace(/[^\d.]/g, "");
  const [int = "", ...rest] = t.split(".");
  return rest.length ? `${int.slice(0, 12)}.${rest.join("").slice(0, 2)}` : int.slice(0, 12);
};
