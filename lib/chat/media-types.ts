// Тип файла определяем по содержимому (первым байтам), а не по имени и не по заявленному типу.
// Расширение в хранилище задаёт сервер по найденному типу. SVG и HTML не показываются в браузере никогда.

export const MB = 1024 * 1024;

const OOXML = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);
const LEGACY_OFFICE = new Set(["application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint"]);

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/amr": "amr",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "text/plain": "txt",
  "text/vcard": "vcf",
  "application/msword": "doc",
  "application/vnd.ms-excel": "xls",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/octet-stream": "bin",
};

function startsWith(bytes: Uint8Array, sig: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + sig.length) return false;
  return sig.every((b, i) => bytes[offset + i] === b);
}

function ascii(bytes: Uint8Array, from: number, to: number): string {
  return String.fromCharCode(...bytes.subarray(from, Math.min(to, bytes.length)));
}

function looksLikeUtf8Text(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, 4096);
  if (sample.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(sample.length === bytes.length ? sample : sample.subarray(0, sample.length - 4));
    return true;
  } catch {
    return false;
  }
}

/**
 * Тип по сигнатуре. Для контейнеров (ZIP у docx/xlsx, OLE у doc/xls) по первым байтам вид документа не различить —
 * принимаем заявленный тип, только если он из того же семейства. Иначе — «просто файл» (только скачать).
 */
export function sniffMime(bytes: Uint8Array, declared?: string | null): string | null {
  const decl = (declared ?? "").split(";")[0]!.trim().toLowerCase();
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (ascii(bytes, 0, 4) === "GIF8") return "image/gif";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  if (ascii(bytes, 0, 5) === "%PDF-") return "application/pdf";
  if (ascii(bytes, 0, 4) === "OggS") return "audio/ogg";
  if (ascii(bytes, 0, 5) === "#!AMR") return "audio/amr";
  if (ascii(bytes, 4, 8) === "ftyp") {
    const brand = ascii(bytes, 8, 12);
    if (brand.startsWith("3gp") || brand.startsWith("3g2")) return "video/3gpp";
    if (brand === "M4A " || brand === "M4B ") return "audio/mp4";
    return decl === "audio/mp4" ? "audio/mp4" : "video/mp4";
  }
  if (ascii(bytes, 0, 3) === "ID3" || startsWith(bytes, [0xff, 0xfb]) || startsWith(bytes, [0xff, 0xf3]) || startsWith(bytes, [0xff, 0xf2])) {
    return "audio/mpeg";
  }
  if (startsWith(bytes, [0xff, 0xf1]) || startsWith(bytes, [0xff, 0xf9])) return "audio/aac";
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return OOXML.has(decl) ? decl : null;
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return LEGACY_OFFICE.has(decl) ? decl : null;
  if (/^BEGIN:VCARD\r?\n/i.test(ascii(bytes, 0, 13)) && looksLikeUtf8Text(bytes)) return "text/vcard";
  if (decl === "text/plain" && looksLikeUtf8Text(bytes)) return "text/plain";
  return null;
}

export function extForMime(mime: string): string {
  return EXT[mime] ?? "bin";
}

/** Можно ли открыть в браузере (иначе — только скачивание). */
export function isInlineMime(mime: string | null | undefined): boolean {
  if (!mime) return false;
  return /^(image\/(jpeg|png|gif|webp)|audio\/(ogg|mpeg|mp4|aac|amr)|video\/(mp4|3gpp)|application\/pdf)$/.test(mime);
}

export function isImageMime(mime: string | null | undefined): boolean {
  return Boolean(mime && /^image\/(jpeg|png|gif|webp)$/.test(mime));
}

/** Сколько можно скачать из переписки: фото — до 10 МБ, остальное — по настройке сервера (не больше лимита хранилища). */
export function mediaCapFor(type: string, maxBytes = 25 * MB): number {
  return type === "image" ? Math.min(10 * MB, maxBytes) : maxBytes;
}

/** Что можно отправить клиенту из CRM (типы, которые принимает WhatsApp) и под каким видом сообщения. */
export function outboundKindFor(mime: string): "image" | "video" | "audio" | "document" | null {
  if (mime === "image/jpeg" || mime === "image/png") return "image";
  if (mime === "video/mp4" || mime === "video/3gpp") return "video";
  if (mime === "audio/aac" || mime === "audio/mp4" || mime === "audio/mpeg" || mime === "audio/amr" || mime === "audio/ogg") return "audio";
  if (mime === "application/pdf" || mime === "text/plain" || OOXML.has(mime) || LEGACY_OFFICE.has(mime)) return "document";
  return null;
}

/** Имя файла только для показа: без путей и управляющих символов, разумной длины. */
export function sanitizeFilename(name: string | null | undefined): string | null {
  if (!name) return null;
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.toWellFormed().replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").replace(/\s+/g, " ").trim();
  if (!clean || clean === "." || clean === "..") return null;
  const chars = Array.from(clean);
  if (chars.length <= 120) return clean;
  const dot = clean.lastIndexOf(".");
  const ext = dot > 0 && clean.length - dot <= 8 ? clean.slice(dot) : "";
  // по символам, а не по половинкам эмодзи
  return chars.slice(0, 120 - Array.from(ext).length).join("") + ext;
}

/**
 * Файлы переписки скачиваем только из хранилища Wazzup и только по https — адрес приходит во вебхуке,
 * и без проверки сервер можно было бы заставить сходить куда угодно. В разработке — ещё локальный имитатор.
 */
export function isAllowedMediaHost(url: string, extraOrigin?: string | null): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  if (u.protocol === "https:" && (u.port === "" || u.port === "443") && (u.hostname === "wazzup24.com" || u.hostname.endsWith(".wazzup24.com"))) return true;
  return Boolean(extraOrigin && u.origin === extraOrigin);
}
