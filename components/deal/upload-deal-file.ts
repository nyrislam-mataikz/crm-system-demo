"use client";

import { prepareImage } from "@/components/inbox/compress";

/**
 * Загрузить файл в сделку: чек к оплате, договор или обычный файл. Фото перед отправкой уменьшаются (до 2560 px),
 * заодно стираются данные о месте съёмки. Ошибка — Error с понятным текстом.
 */
export async function uploadDealFile(dealId: string, file: File, opts: { kind?: "upload" | "receipt" | "contract"; paymentId?: string; note?: string } = {}): Promise<void> {
  const prepared = await prepareImage(file);
  const form = new FormData();
  form.set("file", prepared);
  if (opts.kind) form.set("kind", opts.kind);
  if (opts.paymentId) form.set("paymentId", opts.paymentId);
  if (opts.note) form.set("note", opts.note);
  const res = await fetch(`/api/deals/${dealId}/files`, { method: "POST", body: form });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? "Не удалось загрузить файл.");
  }
}
