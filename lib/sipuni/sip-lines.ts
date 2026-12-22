// SIP-номера звонилки в CRM: правила для логина и пароля «Другого SIP устройства» Sipuni и разбор состояния регистраций
// шлюза Asterisk. Чистые функции — без файлов и сети (файл номеров — lib/server/softphone-lines.ts).
//
// Правила совпадают с генератором настроек Asterisk (deploy/asterisk/render.mjs): логин и пароль попадают в pjsip.conf,
// поэтому «;», «#», пробелы и переводы строки в них запрещены — иначе через пароль можно было бы дописать в настройки
// шлюза свои строки.

/** Внутренний номер: 3–5 цифр (как 201 в кабинете Sipuni). */
export const SIP_EXT_RE = /^\d{3,5}$/;
/** Логин SIP-устройства в Sipuni: только цифры, например 012345100003. */
export const SIP_LOGIN_RE = /^\d{6,20}$/;
/** Адрес сервера Sipuni, например ats01.kz.sipuni.com. */
export const SIP_SERVER_RE = /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
export const DEFAULT_SIP_SERVER = "ats01.kz.sipuni.com";

/** Пароль: 4–64 видимых символа ASCII, без пробелов, «;» и «#». */
export function validSipPassword(p: string): boolean {
  return /^[\x21-\x7e]{4,64}$/.test(p) && !/[;#]/.test(p);
}

export type Registration = "registered" | "rejected" | "unregistered";

/**
 * Разбор `asterisk -rx 'pjsip show registrations'`: внутренний номер → состояние входа в Sipuni.
 * Строка вида « sipuni-201/sip:ats01.kz.sipuni.com   sipuni-201-auth   Registered   (exp. 95s)».
 */
export function parseRegistrations(raw: string): Record<string, Registration> {
  const out: Record<string, Registration> = {};
  for (const line of raw.split(/\r?\n/)) {
    const tokens = line.trim().split(/\s+/);
    const m = /^sipuni-(\d{3,5})\//.exec(tokens[0] ?? "");
    if (!m) continue;
    const status = tokens.slice(1).find((t) => /^(registered|unregistered|rejected|stopped)$/i.test(t))?.toLowerCase();
    out[m[1]!] = status === "registered" ? "registered" : status === "rejected" ? "rejected" : "unregistered";
  }
  return out;
}

/** Что записала служба применения (deploy/bin/softphone-apply.sh) для CRM. */
export type ApplyStatus = {
  checkedAt: string;
  /** sha256 файла номеров, который сейчас действует в Asterisk */
  appliedHash: string | null;
  /** sha256 файла, который применить не удалось */
  failedHash: string | null;
  error: string | null;
  registrations: Record<string, Registration>;
};

export type LineState = Registration | "pending" | "failed" | "unknown";

/** Состояние номера на экране: применяется / не применилось / вход в Sipuni (или неизвестно, если служба ещё не отчиталась). */
export function lineState(ext: string, currentHash: string | null, status: ApplyStatus | null): LineState {
  if (!status) return "unknown";
  if (currentHash && status.appliedHash !== currentHash) return status.failedHash === currentHash ? "failed" : "pending";
  return status.registrations[ext] ?? "unregistered";
}
