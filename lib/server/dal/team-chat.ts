import "server-only";
import { z } from "zod";
import type { Role } from "@/lib/domain/policy";
import type { SessionUser } from "../auth";
import { mapDbError, notFound } from "../errors";
import { createUserClient } from "../supabase/user";

// Внутренний чат команды: чтение через RLS (участник; руководитель — ещё все группы). Пишут svc_team_* на сервере.

export type TeamMediaKind = "image" | "video" | "audio" | "document";

export type TeamChatRowDTO = {
  id: string;
  kind: "direct" | "group";
  title: string;
  peerId: string | null;
  peerActive: boolean;
  member: boolean;
  lastMessageAt: string | null;
  unread: number;
  preview: string | null;
  lastAuthorId: string | null;
};

export type TeamTaskItemDTO = {
  taskId: string;
  assigneeId: string;
  assigneeName: string;
  status: "open" | "done" | "cancelled";
  completedByName: string | null;
  version: number;
};

export type TeamTaskDTO = {
  id: string;
  mode: "single" | "shared" | "each";
  title: string;
  description: string | null;
  dueAt: string;
  createdBy: string;
  createdByName: string;
  items: TeamTaskItemDTO[];
};

export type TeamMessageDTO = {
  id: string;
  seq: number;
  authorId: string | null;
  authorName: string | null;
  kind: "text" | "media" | "task" | "system";
  body: string | null;
  at: string;
  deleted: boolean;
  media: { kind: TeamMediaKind; mime: string; size: number; name: string | null; status: "stored" | "expired" | "deleted" } | null;
  task: TeamTaskDTO | null;
};

export type TeamMemberDTO = { id: string; name: string; role: Role; active: boolean };

export type TeamChatDTO = {
  id: string;
  kind: "direct" | "group";
  title: string;
  archived: boolean;
  peer: TeamMemberDTO | null;
  members: TeamMemberDTO[];
  /** может писать: участник (руководитель — в любую группу), группа не в архиве, собеседник не отключён */
  canPost: boolean;
  /** руководитель меняет состав и название группы */
  canManage: boolean;
  member: boolean;
  myLastReadSeq: number;
  /** до какого сообщения прочитали остальные (личный — собеседник; группа — все участники) */
  readUpTo: number;
};

const people = z.array(z.object({ id: z.uuid(), full_name: z.string(), role: z.enum(["admin", "manager", "measurer"]), active: z.boolean() }));

async function loadPeople(db: Awaited<ReturnType<typeof createUserClient>>): Promise<Map<string, TeamMemberDTO>> {
  const { data, error } = await db.from("profiles").select("id, full_name, role, active");
  if (error) throw mapDbError(error);
  return new Map(people.parse(data ?? []).map((p) => [p.id, { id: p.id, name: p.full_name, role: p.role, active: p.active }]));
}

const MEDIA_LABEL: Record<TeamMediaKind, string> = { image: "📷 Фото", video: "🎥 Видео", audio: "🎤 Голосовое", document: "📄 Файл" };

function previewOf(r: { last_kind: string | null; last_body: string | null; last_deleted: boolean | null; last_media_kind: string | null }): string | null {
  if (!r.last_kind) return null;
  if (r.last_deleted) return "Сообщение удалено";
  if (r.last_kind === "task") return `✅ Задача: ${r.last_body ?? ""}`;
  if (r.last_kind === "media") {
    const label = MEDIA_LABEL[(r.last_media_kind ?? "document") as TeamMediaKind] ?? "📄 Файл";
    return r.last_body ? `${label} · ${r.last_body}` : label;
  }
  return r.last_body;
}

const chatRow = z.object({
  id: z.uuid(),
  kind: z.enum(["direct", "group"]),
  title: z.string().nullable(),
  peer_id: z.uuid().nullable(),
  member: z.boolean(),
  last_message_at: z.string().nullable(),
  unread: z.number().int(),
  last_seq: z.number().nullable(),
  last_kind: z.string().nullable(),
  last_body: z.string().nullable(),
  last_author_id: z.uuid().nullable(),
  last_deleted: z.boolean().nullable(),
  last_media_kind: z.string().nullable(),
});

export async function listTeamChats(user: SessionUser): Promise<TeamChatRowDTO[]> {
  void user; // права — RLS по сессии
  const db = await createUserClient();
  const [{ data, error }, names] = await Promise.all([db.rpc("rpt_team_chats"), loadPeople(db)]);
  if (error) throw mapDbError(error);
  return z
    .array(chatRow)
    .parse(data ?? [])
    .map((r) => {
      const peer = r.peer_id ? names.get(r.peer_id) : undefined;
      return {
        id: r.id,
        kind: r.kind,
        title: r.kind === "group" ? (r.title ?? "Группа") : (peer?.name ?? "Сотрудник"),
        peerId: r.peer_id,
        peerActive: peer?.active ?? true,
        member: r.member,
        lastMessageAt: r.last_message_at,
        unread: r.unread,
        preview: previewOf(r),
        lastAuthorId: r.last_author_id,
      };
    });
}

export async function countTeamUnread(user: SessionUser): Promise<number> {
  void user;
  const db = await createUserClient();
  const { data, error } = await db.rpc("rpt_team_unread_total");
  if (error) throw mapDbError(error);
  return z.number().int().parse(data ?? 0);
}

const messageRow = z.object({
  id: z.uuid(),
  seq: z.number(),
  author_id: z.uuid().nullable(),
  kind: z.enum(["text", "media", "task", "system"]),
  body: z.string().nullable(),
  media_kind: z.enum(["image", "video", "audio", "document"]).nullable(),
  media_mime: z.string().nullable(),
  media_size: z.number().nullable(),
  media_name: z.string().nullable(),
  media_status: z.enum(["stored", "expired", "deleted"]).nullable(),
  team_task_id: z.uuid().nullable(),
  deleted_at: z.string().nullable(),
  created_at: z.string(),
});
const MESSAGE_SELECT = "id, seq, author_id, kind, body, media_kind, media_mime, media_size, media_name, media_status, team_task_id, deleted_at, created_at";

const PAGE = 50;
/** опрос: сообщения после этого номера (клиент присылает начало последних 50 — так видны и удаления, и задачи) */
const POLL_MAX = 300;

export type TeamChatPage = { chat: TeamChatDTO; messages: TeamMessageDTO[]; hasMore: boolean };

export async function getTeamChat(user: SessionUser, chatId: string, opts: { from?: number; before?: number } = {}): Promise<TeamChatPage> {
  const db = await createUserClient();
  const { data: chatData, error: chatErr } = await db.from("team_chats").select("id, kind, title, archived_at").eq("id", chatId).maybeSingle();
  if (chatErr) throw mapDbError(chatErr);
  const chatRowParsed = z
    .object({ id: z.uuid(), kind: z.enum(["direct", "group"]), title: z.string().nullable(), archived_at: z.string().nullable() })
    .safeParse(chatData);
  if (!chatRowParsed.success) throw notFound();
  const c = chatRowParsed.data;

  let q = db.from("team_messages").select(MESSAGE_SELECT).eq("chat_id", chatId);
  if (opts.from !== undefined) q = q.gt("seq", opts.from).order("seq", { ascending: true }).limit(POLL_MAX);
  else if (opts.before !== undefined) q = q.lt("seq", opts.before).order("seq", { ascending: false }).limit(PAGE);
  else q = q.order("seq", { ascending: false }).limit(PAGE);

  const [membersRes, messagesRes, names] = await Promise.all([
    db.from("team_chat_members").select("profile_id, left_at, last_read_seq").eq("chat_id", chatId),
    q,
    loadPeople(db),
  ]);
  if (membersRes.error) throw mapDbError(membersRes.error);
  if (messagesRes.error) throw mapDbError(messagesRes.error);
  const memberRows = z.array(z.object({ profile_id: z.uuid(), left_at: z.string().nullable(), last_read_seq: z.number() })).parse(membersRes.data ?? []);
  const rows = z.array(messageRow).parse(messagesRes.data ?? []);

  const nameOf = (id: string | null) => (id ? (names.get(id)?.name ?? "Сотрудник") : null);
  const current = memberRows.filter((m) => m.left_at === null);
  const me = current.find((m) => m.profile_id === user.id) ?? null;
  const others = current.filter((m) => m.profile_id !== user.id);
  const members = current.map((m) => names.get(m.profile_id) ?? { id: m.profile_id, name: "Сотрудник", role: "manager" as const, active: false });
  const peer = c.kind === "direct" ? (members.find((m) => m.id !== user.id) ?? null) : null;
  const archived = c.archived_at !== null;
  const canPost = !archived && (me !== null || (user.role === "admin" && c.kind === "group")) && (c.kind === "group" || (peer?.active ?? false));

  // задачи из этих сообщений: постановка + задачи CRM исполнителей (статус, кто выполнил)
  const taskIds = [...new Set(rows.map((r) => r.team_task_id).filter((v): v is string => v !== null))];
  const tasks = new Map<string, TeamTaskDTO>();
  if (taskIds.length) {
    const [ttRes, itemsRes] = await Promise.all([
      db.from("team_tasks").select("id, mode, title, description, due_at, created_by").in("id", taskIds),
      db.from("tasks").select("id, team_task_id, assignee_id, status, completed_by, version").in("team_task_id", taskIds),
    ]);
    if (ttRes.error) throw mapDbError(ttRes.error);
    if (itemsRes.error) throw mapDbError(itemsRes.error);
    const items = z
      .array(z.object({ id: z.uuid(), team_task_id: z.uuid(), assignee_id: z.uuid(), status: z.enum(["open", "done", "cancelled"]), completed_by: z.uuid().nullable(), version: z.number().int() }))
      .parse(itemsRes.data ?? []);
    for (const t of z
      .array(z.object({ id: z.uuid(), mode: z.enum(["single", "shared", "each"]), title: z.string(), description: z.string().nullable(), due_at: z.string(), created_by: z.uuid() }))
      .parse(ttRes.data ?? [])) {
      tasks.set(t.id, {
        id: t.id,
        mode: t.mode,
        title: t.title,
        description: t.description,
        dueAt: t.due_at,
        createdBy: t.created_by,
        createdByName: nameOf(t.created_by) ?? "Сотрудник",
        items: items
          .filter((i) => i.team_task_id === t.id)
          .map((i) => ({
            taskId: i.id,
            assigneeId: i.assignee_id,
            assigneeName: nameOf(i.assignee_id) ?? "Сотрудник",
            status: i.status,
            completedByName: nameOf(i.completed_by),
            version: i.version,
          }))
          .sort((a, b) => a.assigneeName.localeCompare(b.assigneeName, "ru")),
      });
    }
  }

  const messages: TeamMessageDTO[] = rows
    .map((r) => ({
      id: r.id,
      seq: r.seq,
      authorId: r.author_id,
      authorName: nameOf(r.author_id),
      kind: r.kind,
      body: r.body,
      at: r.created_at,
      deleted: r.deleted_at !== null,
      media:
        r.media_kind && r.media_mime && r.media_status
          ? { kind: r.media_kind, mime: r.media_mime, size: r.media_size ?? 0, name: r.media_name, status: r.media_status }
          : null,
      task: r.team_task_id ? (tasks.get(r.team_task_id) ?? null) : null,
    }))
    .sort((a, b) => a.seq - b.seq);

  return {
    chat: {
      id: c.id,
      kind: c.kind,
      title: c.kind === "group" ? (c.title ?? "Группа") : (peer?.name ?? "Сотрудник"),
      archived,
      peer,
      members: members.sort((a, b) => a.name.localeCompare(b.name, "ru")),
      canPost,
      canManage: user.role === "admin" && c.kind === "group" && !archived,
      member: me !== null,
      myLastReadSeq: me?.last_read_seq ?? 0,
      readUpTo: others.length ? Math.min(...others.map((m) => m.last_read_seq)) : 0,
    },
    messages,
    hasMore: opts.from === undefined && rows.length === PAGE,
  };
}

/** Файл сообщения (для ссылки): сообщение видно → файл можно. */
export async function getTeamMessageMedia(user: SessionUser, messageId: string): Promise<{ path: string; mime: string; size: number; name: string | null } | null> {
  void user;
  const db = await createUserClient();
  const { data, error } = await db.from("team_messages").select("media_path, media_mime, media_size, media_name, media_status, deleted_at").eq("id", messageId).maybeSingle();
  if (error) throw mapDbError(error);
  const r = z
    .object({ media_path: z.string().nullable(), media_mime: z.string().nullable(), media_size: z.number().nullable(), media_name: z.string().nullable(), media_status: z.string().nullable(), deleted_at: z.string().nullable() })
    .safeParse(data);
  if (!r.success || r.data.media_status !== "stored" || r.data.deleted_at || !r.data.media_path || !r.data.media_mime) return null;
  return { path: r.data.media_path, mime: r.data.media_mime, size: r.data.media_size ?? 0, name: r.data.media_name };
}

/** Своё уже отправленное сообщение с этим client_msg_id (повтор загрузки файла после сбоя связи). */
export async function findOwnTeamMessage(user: SessionUser, clientMsgId: string): Promise<{ id: string; seq: number; chatId: string } | null> {
  const db = await createUserClient();
  const { data, error } = await db.from("team_messages").select("id, seq, chat_id").eq("author_id", user.id).eq("client_msg_id", clientMsgId).maybeSingle();
  if (error) throw mapDbError(error);
  const r = z.object({ id: z.uuid(), seq: z.number(), chat_id: z.uuid() }).safeParse(data);
  return r.success ? { id: r.data.id, seq: r.data.seq, chatId: r.data.chat_id } : null;
}

/** Чат виден сотруднику (RLS). */
export async function teamChatVisible(chatId: string): Promise<boolean> {
  const db = await createUserClient();
  const { data, error } = await db.from("team_chats").select("id").eq("id", chatId).maybeSingle();
  if (error) throw mapDbError(error);
  return data !== null;
}
