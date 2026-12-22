import "server-only";
import { bizToday } from "@/lib/domain/dates";
import { createAdminClient } from "../supabase/admin";

// Тревога руководителям в колокольчик (раз в день на каждого): переписка перестала работать.

export async function alertAdmins(a: { kind: string; title: string; body: string; link: string }, requestId: string): Promise<void> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.from("profiles").select("id").eq("role", "admin").eq("active", true);
  if (error) throw error;
  const day = bizToday();
  const rows = ((data ?? []) as { id: string }[]).map((p) => ({
    user_id: p.id,
    kind: a.kind,
    title: a.title.slice(0, 200),
    body: a.body.slice(0, 1000),
    link: a.link,
    dedupe_key: `${a.kind}:${day}:${p.id}`,
  }));
  if (!rows.length) return;
  const { error: insErr } = await admin.from("notifications").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
  if (insErr) throw insErr;
}
