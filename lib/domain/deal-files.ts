import { MB, sniffMime } from "@/lib/chat/media-types";

// Файлы сделки: фото с телефона (в том числе HEIC с iPhone), видео, PDF, документы Office. Тип — по содержимому;
// неизвестный файл принимаем как «просто файл» (только скачать), в браузере он никогда не открывается.

/** upload — обычный файл; receipt — чек к оплате; contract — договор; door — фото двери из бланка замера; quote — файл КП. */
export type DealFileKind = "upload" | "receipt" | "contract" | "door" | "quote";

export type DealFileDTO = {
  id: string;
  kind: DealFileKind;
  /** чек — к какой оплате */
  paymentId: string | null;
  mime: string;
  size: number;
  filename: string | null;
  /** что в файле — по желанию */
  note: string | null;
  uploadedBy: string;
  uploaderName: string | null;
  createdAt: string;
  version: number;
};

export const DEAL_FILE_MAX_BYTES = 20 * MB;
export const DEAL_FILE_NOTE_MAX = 500;

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "video/quicktime": "mov",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/amr": "amr",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "application/msword": "doc",
  "application/vnd.ms-excel": "xls",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);

export function dealFileMime(bytes: Uint8Array, declared?: string | null): string {
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp") {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (HEIF_BRANDS.has(brand)) return "image/heic";
    if (brand === "qt  ") return "video/quicktime";
  }
  const mime = sniffMime(bytes, declared);
  return mime && mime !== "text/vcard" ? mime : "application/octet-stream";
}

export function dealFileExt(mime: string): string {
  return EXT[mime] ?? "bin";
}

export type DealFileView = "image" | "inline" | "download";

/** Как показывать: фото — превью, PDF и видео — открыть во вкладке, остальное — только скачать. */
export function dealFileView(mime: string): DealFileView {
  if (/^image\/(jpeg|png|gif|webp)$/.test(mime)) return "image";
  if (mime === "application/pdf" || mime === "video/mp4" || mime === "video/quicktime" || /^audio\/(ogg|mpeg|mp4|aac)$/.test(mime)) return "inline";
  return "download";
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < MB) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0).replace(".", ",")} МБ`;
}
