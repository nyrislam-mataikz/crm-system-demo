import { createHash } from "node:crypto";
import { z } from "zod";
import { normalizePhone } from "@/lib/domain/phone";
import { cleanLine, stableStringify } from "@/lib/text";

// События АТС Sipuni («Отправка событий АТС»): GET-запрос с параметрами (или POST формой/JSON) на каждое событие.
// event: 1 — начало звонка или плеча (звонит у сотрудника), 2 — завершение, 3 — ответ, 4 — завершение плеча при переводе.
// Подписи нет — запрос доказывает только секрет в адресе; значения проверяются здесь и ещё раз ограничениями базы.

const digits = (max: number) => z.string().regex(new RegExp(`^\\d{1,${max}}$`));

export const sipuniEventSchema = z.looseObject({
  event: z.enum(["1", "2", "3", "4"]),
  call_id: z.string().regex(/^[0-9A-Za-z._-]{1,64}$/),
  timestamp: digits(11),
  src_num: z.string().max(100).optional(),
  src_type: z.enum(["1", "2"]).optional(),
  dst_num: z.string().max(100).optional(),
  dst_type: z.enum(["1", "2"]).optional(),
  short_src_num: z.string().max(40).optional(),
  short_dst_num: z.string().max(40).optional(),
  user_id: z.string().max(20).optional(),
  is_inner_call: z.string().max(10).optional(),
  status: z.string().max(30).optional(),
  call_start_timestamp: digits(11).optional(),
  call_answer_timestamp: digits(11).optional(),
  call_record_link: z.string().max(2048).optional(),
  treeName: z.string().max(300).optional(),
  callbackId: z.string().max(100).optional(),
});

export type SipuniEvent = z.infer<typeof sipuniEventSchema>;

export type IngestCallEvent = {
  call_id: string;
  event: 1 | 2 | 3 | 4;
  ts: string;
  is_inner: boolean;
  src_type: 1 | 2;
  dst_type: 1 | 2;
  short_src: string | null;
  short_dst: string | null;
  status: string | null;
  answer_ts: string | null;
  client_phone: string | null;
  client_raw: string | null;
  line: string | null;
  scheme: string | null;
  record_link: string | null;
  callback: boolean;
  dedupe_key: string;
  payload: Record<string, string>;
};

/**
 * Номер из АТС → E.164. Встречаются «8701…», «7701…», «+7701…», «701…» и хвосты «_id123».
 * Казахстан и Россия — код +7.
 */
export function sipuniPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/_id.*$/i, "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("8")) d = `7${d.slice(1)}`;
  if (d.length === 10) d = `7${d}`;
  if (d.length < 10 || d.length > 15) return null;
  return normalizePhone(`+${d}`);
}

/** Внутренний номер: «201» — или полный логин «012345201» (номер кабинета + короткий). */
export function sipuniExt(short: string | null | undefined, full: string | null | undefined, cabinet: string | null): string | null {
  if (short && /^\d{2,6}$/.test(short)) return short;
  if (full && cabinet && full.startsWith(cabinet)) {
    const rest = full.slice(cabinet.length);
    if (/^\d{2,6}$/.test(rest)) return rest;
  }
  return null;
}

function unixToIso(value: string | undefined): string | null {
  const n = value ? Number(value) : 0;
  return n > 0 ? new Date(n * 1000).toISOString() : null;
}

function httpsUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString().slice(0, 2048) : null;
  } catch {
    return null;
  }
}

/** Только то, что нужно для журнала событий: без ссылки на запись (в ней ключ доступа к файлу). */
function payloadOf(e: SipuniEvent): Record<string, string> {
  const keep = [
    "event",
    "call_id",
    "timestamp",
    "src_num",
    "src_type",
    "dst_num",
    "dst_type",
    "short_src_num",
    "short_dst_num",
    "is_inner_call",
    "status",
    "call_start_timestamp",
    "call_answer_timestamp",
    "treeName",
    "callbackId",
  ] as const;
  const out: Record<string, string> = {};
  for (const k of keep) {
    const v = e[k];
    if (typeof v === "string" && v) out[k] = cleanLine(v, 200) ?? "";
  }
  return out;
}

export function normalizeSipuniEvent(e: SipuniEvent, cabinet: string | null): IngestCallEvent {
  const srcType = e.src_type === "2" ? 2 : 1;
  const dstType = e.dst_type === "2" ? 2 : 1;
  // клиент — внешняя сторона: звонящий (входящий) или тот, кому звонят (исходящий)
  const clientRaw = srcType === 1 ? e.src_num : dstType === 1 ? e.dst_num : undefined;
  const status = (e.status ?? "").toUpperCase();
  return {
    call_id: e.call_id,
    event: Number(e.event) as 1 | 2 | 3 | 4,
    ts: unixToIso(e.timestamp) ?? new Date().toISOString(),
    is_inner: e.is_inner_call === "1" || e.is_inner_call === "true",
    src_type: srcType,
    dst_type: dstType,
    short_src: srcType === 2 ? sipuniExt(e.short_src_num, e.src_num, cabinet) : null,
    short_dst: dstType === 2 ? sipuniExt(e.short_dst_num, e.dst_num, cabinet) : null,
    status: /^[A-Z_]{1,20}$/.test(status) ? status : null,
    answer_ts: unixToIso(e.call_answer_timestamp),
    client_phone: sipuniPhone(clientRaw),
    client_raw: cleanLine(clientRaw, 40) ?? null,
    // номер компании, на который позвонил клиент
    line: srcType === 1 && dstType === 1 ? (cleanLine(e.dst_num, 40) ?? null) : null,
    scheme: cleanLine(e.treeName, 100) ?? null,
    record_link: httpsUrl(e.call_record_link),
    callback: Boolean(e.callbackId),
    // повтор того же события даёт тот же ключ (порядок параметров не важен)
    dedupe_key: createHash("md5").update(stableStringify(payloadOf(e))).digest("hex"),
    payload: payloadOf(e),
  };
}

/** Подпись запроса к API Sipuni: значения в порядке документации через «+», в конце — ключ интеграции, md5. */
export function sipuniHash(values: readonly string[], secret: string): string {
  return createHash("md5")
    .update([...values, secret].join("+"))
    .digest("hex");
}
