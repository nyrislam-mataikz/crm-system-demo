import "server-only";
import { cache } from "react";
import { z } from "zod";
import { mapDbError } from "../errors";
import { createUserClient } from "../supabase/user";

/**
 * Идёт ли раздача общих сделок (settings.shared_pool): пока да — открытые сделки, что были до 06.11, видны всем
 * менеджерам с кнопкой «Взять эту сделку». Руководитель выключает — каждая остаётся у своего ответственного.
 */
export const sharedPoolOpen = cache(async (): Promise<boolean> => {
  const db = await createUserClient();
  const { data, error } = await db.from("settings").select("shared_pool").maybeSingle();
  if (error) throw mapDbError(error);
  return z.object({ shared_pool: z.boolean() }).nullable().parse(data)?.shared_pool ?? false;
});
