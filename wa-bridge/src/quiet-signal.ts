// Библиотека шифрования WhatsApp (libsignal) пишет в консоль сессии целиком — с закрытыми ключами
// («Closing session: SessionEntry { … privKey … }»), и они оседали в журнале сервера. Здесь консоль подменяется:
// у таких строк остаётся только текст, объекты с ключами отбрасываются. Подключается первым в index.ts —
// до загрузки Baileys и libsignal.

/** Начала строк libsignal, после которых идёт сессия или ключи. */
export const SIGNAL_PREFIXES = [
  "Closing session",
  "Opening session",
  "Removing old closed session",
  "Session already closed",
  "Session already open",
  "Migrating session",
  "Closing open session",
  "Closing stale open session",
  "Unhandled bucket type",
  "Decrypted message with closed session",
] as const;

type ConsoleFn = (...args: unknown[]) => void;

/** Аргументы для печати: у строки libsignal — только сам текст; остальное — как есть. */
export function scrubConsoleArgs(args: readonly unknown[]): unknown[] {
  const first = args[0];
  if (typeof first !== "string" || !SIGNAL_PREFIXES.some((p) => first.startsWith(p))) return [...args];
  return [`libsignal: ${first.replace(/[:\s]+$/, "")}`];
}

let installed = false;

/** Подменить console.log/info/warn/error/debug (один раз на процесс). */
export function installSignalLogFilter(target: Pick<Console, "log" | "info" | "warn" | "error" | "debug"> = console): void {
  if (installed && target === console) return;
  for (const name of ["log", "info", "warn", "error", "debug"] as const) {
    const original: ConsoleFn = target[name].bind(target);
    target[name] = (...args: unknown[]) => original(...scrubConsoleArgs(args));
  }
  if (target === console) installed = true;
}

installSignalLogFilter();
