import "server-only";
import { z } from "zod";
import type { SessionUser } from "../auth";
import { mapDbError } from "../errors";
import { createUserClient } from "../supabase/user";

// Напоминания пользователя — чтение через RLS (каждый видит только свои).

export type NotificationDTO = {
  id: number;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  createdAt: string;
  read: boolean;
};

const row = z.object({
  id: z.number(),
  kind: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  link: z.string().nullable(),
  created_at: z.string(),
  read_at: z.string().nullable(),
});

// пользователь — для единообразия DAL и явного «вызывается только с сессией»; отбор делает RLS
export async function listNotifications(user: SessionUser, limit = 100): Promise<NotificationDTO[]> {
  void user;
  const db = await createUserClient();
  const { data, error } = await db.from("notifications").select("id, kind, title, body, link, created_at, read_at").order("created_at", { ascending: false }).limit(limit);
  if (error) throw mapDbError(error);
  return z
    .array(row)
    .parse(data ?? [])
    .map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, link: r.link, createdAt: r.created_at, read: r.read_at !== null }));
}

export async function countUnreadNotifications(user: SessionUser): Promise<number> {
  void user;
  const db = await createUserClient();
  const { count, error } = await db.from("notifications").select("id", { count: "exact", head: true }).is("read_at", null);
  if (error) throw mapDbError(error);
  return count ?? 0;
}
