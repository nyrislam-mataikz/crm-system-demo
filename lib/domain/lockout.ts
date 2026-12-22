// Ступенчатая блокировка входа: после каждых `step` неудач подряд — пауза 1, 3, 5, 15, 30 минут,
// дальше +30 минут за каждые следующие `step` неудач (60, 90, …). Успешный вход обнуляет счётчик.
// То же правило считает база (app.lock_minutes) — держать в соответствии.

const LADDER = [1, 3, 5, 15, 30];

/** Сколько минут блокировки даёт неудача с номером `failures`; 0 — без блокировки. */
export function lockMinutes(failures: number, step = 5): number {
  if (!Number.isInteger(failures) || failures < step || failures % step !== 0) return 0;
  const tier = failures / step;
  return tier <= LADDER.length ? LADDER[tier - 1]! : 30 + (tier - LADDER.length) * 30;
}

/** «Попробуйте через N мин.» — округление вверх, не меньше минуты. */
export function lockMessage(lockedUntil: Date, now: Date = new Date()): string {
  const min = Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 60_000));
  return `Слишком много неудачных попыток. Попробуйте через ${min} мин.`;
}
