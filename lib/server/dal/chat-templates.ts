import "server-only";
import { z } from "zod";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { mapDbError } from "../errors";
import { createUserClient } from "../supabase/user";

/** Скрипт в переписке. canEdit — автор или руководитель. */
export type ChatTemplateDTO = { id: string; title: string; body: string; version: number; authorName: string | null; canEdit: boolean };

const row = z.object({
  id: z.uuid(),
  title: z.string(),
  body: z.string(),
  version: z.number().int(),
  created_by: z.uuid(),
  author: z.object({ full_name: z.string() }).nullable(),
});

export async function listChatTemplates(user: SessionUser): Promise<ChatTemplateDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db
    .from("chat_templates")
    .select("id, title, body, version, created_by, author:profiles!chat_templates_created_by_fkey(full_name)")
    .order("title")
    .limit(300);
  if (error) throw mapDbError(error);
  return z
    .array(row)
    .parse(data ?? [])
    .map((r) => ({
      id: r.id,
      title: r.title,
      body: r.body,
      version: r.version,
      authorName: r.author?.full_name ?? null,
      canEdit: user.role === "admin" || r.created_by === user.id,
    }));
}
