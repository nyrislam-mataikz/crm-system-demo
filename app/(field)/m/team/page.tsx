import type { Metadata } from "next";
import { TeamChat } from "@/components/team/team-chat";
import { requireRole } from "@/lib/server/auth";
import { listActiveStaff } from "@/lib/server/dal/stages";
import { listTeamChats } from "@/lib/server/dal/team-chat";

export const metadata: Metadata = { title: "Чат команды" };

/** Внутренний чат у замерщика: тот же экран, под шапку его раздела. Задачи замерщик не ставит и не получает. */
export default async function FieldTeamChatPage() {
  const user = await requireRole("measurer", "admin");
  const [chats, staff] = await Promise.all([listTeamChats(user), listActiveStaff()]);
  return (
    <TeamChat
      initialChats={chats}
      meId={user.id}
      meRole={user.role}
      people={staff.map((s) => ({ id: s.id, name: s.fullName, role: s.role }))}
      basePath="/m/team"
      narrow
      className="h-[calc(100dvh-7.5rem)]"
    />
  );
}
