import type { Metadata } from "next";
import { TeamChat } from "@/components/team/team-chat";
import { requireRole } from "@/lib/server/auth";
import { listActiveStaff } from "@/lib/server/dal/stages";
import { listTeamChats } from "@/lib/server/dal/team-chat";

export const metadata: Metadata = { title: "Чат команды" };

export default async function TeamChatPage() {
  const user = await requireRole("admin", "manager");
  const [chats, staff] = await Promise.all([listTeamChats(user), listActiveStaff()]);
  return <TeamChat initialChats={chats} meId={user.id} meRole={user.role} people={staff.map((s) => ({ id: s.id, name: s.fullName, role: s.role }))} />;
}
