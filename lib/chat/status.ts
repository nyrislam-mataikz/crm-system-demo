// Статус доставки исходящего сообщения движется только вперёд (зеркало app.chat_next_status в Postgres;
// обе реализации проверяются одним набором примеров).

export type ChatStatus = "pending" | "accepted" | "sent" | "delivered" | "read" | "failed" | "unknown";

const RANK: Record<ChatStatus, number> = {
  pending: 0,
  unknown: 0,
  accepted: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: -1,
};

const INCOMING = new Set(["accepted", "sent", "delivered", "read", "failed"]);

export function nextStatus(cur: ChatStatus | null, inc: string | null): ChatStatus | null {
  if (!inc || !INCOMING.has(inc)) return cur;
  const incoming = inc as ChatStatus;
  if (cur === null) return incoming;
  if (incoming === "failed") return cur === "pending" || cur === "unknown" || cur === "accepted" || cur === "sent" ? "failed" : cur;
  // «доставлено/прочитано» после ошибки — сообщение всё-таки дошло
  if (cur === "failed") return incoming === "delivered" || incoming === "read" ? incoming : cur;
  return RANK[incoming] > RANK[cur] ? incoming : cur;
}

export const STATUS_LABEL: Record<ChatStatus, string> = {
  pending: "Отправляется",
  accepted: "Принято",
  sent: "Отправлено",
  delivered: "Доставлено",
  read: "Прочитано",
  failed: "Не доставлено",
  unknown: "Не подтверждено",
};
