import { redirect } from "next/navigation";
import { AppShell, FieldShell } from "@/components/shell/app-shell";
import { requireUser } from "@/lib/server/auth";

// Напоминания — у всех ролей; оболочка — по роли. Руководителю нужен подтверждённый второй фактор.
export default async function NotificationsLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  if (user.role === "admin" && user.aal !== "aal2") redirect("/login/mfa");
  if (user.role === "measurer") return <FieldShell user={user}>{children}</FieldShell>;
  return <AppShell user={user}>{children}</AppShell>;
}
