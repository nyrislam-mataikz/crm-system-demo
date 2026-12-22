// Здоровье прямого подключения WhatsApp (чистые функции).

/** Подключён, но не читает: за час столько нерасшифрованных входящих и ни одного прочитанного. */
export const UNDECRYPTABLE_MIN = 5;

/** Мост подключён, но сообщения клиентов не расшифровываются (ключи сессии WhatsApp испорчены или несовместимы). */
export function isUndecryptable(d: { failed1h: number; ok1h: number } | null): boolean {
  return d !== null && d.failed1h >= UNDECRYPTABLE_MIN && d.ok1h === 0;
}
