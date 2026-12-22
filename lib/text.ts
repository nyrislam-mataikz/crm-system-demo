// Строки, которые уходят в базу. Режем по символам (кодовым точкам), а не по половинкам эмодзи:
// JSON с одиночным суррогатом («половина» эмодзи) Postgres не принимает — и всё сообщение не сохранится.

/** Не длиннее max символов; одиночные суррогаты заменяются на «�». */
export function truncate(value: string, max: number): string {
  const s = value.toWellFormed();
  if (s.length <= max) return s; // длина в UTF-16 ≥ числа символов: короче — уже точно влезает
  return Array.from(s).slice(0, max).join("");
}

/** Все строки (и ключи) внутри JSON-значения — корректный Unicode: так данные Meta безопасно лягут в jsonb. */
export function wellFormedDeep(value: unknown): unknown {
  if (typeof value === "string") return value.toWellFormed();
  if (Array.isArray(value)) return value.map(wellFormedDeep);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.toWellFormed(), wellFormedDeep(v)]));
  }
  return value;
}

/** JSON с ключами по алфавиту: одинаковый текст для одних и тех же данных (jsonb хранит ключи в своём порядке). */
export function stableStringify(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
          .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(sort(value)) ?? "null";
}

const CONTROL_EXCEPT_NEWLINE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200e\u200f\u202a-\u202e]/g;
const CONTROL_ALL = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e]/g;

/** Многострочный текст (сообщение, подпись): без управляющих символов, кроме переноса строки и табуляции. */
export function cleanText(value: string | null | undefined, max: number): string | undefined {
  if (value === null || value === undefined) return undefined;
  const v = value.toWellFormed().replace(CONTROL_EXCEPT_NEWLINE, "").trim();
  return v ? truncate(v, max) : undefined;
}

/** Однострочное значение (имя, адрес): переносы строк превращаются в пробелы. */
export function cleanLine(value: string | null | undefined, max: number): string | undefined {
  if (value === null || value === undefined) return undefined;
  const v = value.toWellFormed().replace(CONTROL_ALL, " ").replace(/\s+/g, " ").trim();
  return v ? truncate(v, max) : undefined;
}
