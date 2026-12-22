"use client";

// Фото перед отправкой клиенту: уменьшаем до 2560 px и пересохраняем в JPEG. Заодно стираются EXIF-данные
// (в них бывает геопозиция телефона менеджера) и решается лимит WhatsApp 5 МБ на фото.

const MAX_SIDE = 2560;
const QUALITY = 0.85;

export async function prepareImage(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type)) return file;
  // небольшой PNG (скриншот) оставляем как есть: JPEG испортил бы текст на нём
  if (file.type === "image/png" && file.size <= 4 * 1024 * 1024) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file; // браузер не умеет этот формат — сервер проверит и объяснит
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return file;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
  if (!blob) return file;
  const base = file.name.replace(/\.[^.]+$/, "") || "photo";
  return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
}
