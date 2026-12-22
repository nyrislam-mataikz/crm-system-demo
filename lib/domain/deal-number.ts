// Номер сделки («Номер CRM» на бумажном бланке). Новые сделки — с 1001,
// перенесённые из amoCRM — с номером сделки amoCRM (обычно 7–9 цифр).

/** Распознаёт «№ 1043», «#28734211», «1043». Телефоны (10+ цифр, с +7/8) не считаются номером сделки. */
export function parseDealNumber(input: string): number | null {
  const t = input.trim();
  const m = /^(?:№|#|N\s?)?\s*(\d{1,10})$/i.exec(t);
  if (!m) return null;
  const digits = m[1] ?? "";
  const hasPrefix = /^(?:№|#|N)/i.test(t);
  // 11 цифр, начинающиеся на 7 или 8, — это телефон КЗ, а не номер сделки
  if (!hasPrefix && digits.length === 11 && /^[78]/.test(digits)) return null;
  const n = Number(digits);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  return n;
}

export function formatDealNumber(n: number | string): string {
  return `№ ${n}`;
}
