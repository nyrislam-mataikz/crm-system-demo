import { redirect } from "next/navigation";
import { AppShell, FieldShell } from "@/components/shell/app-shell";
import { requireUser } from "@/lib/server/auth";

// Профиль доступен всем ролям; оболочка — по роли. Руководителю нужен подтверждённый второй фактор.
export default async function ProfileLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser({ allowPasswordChange: true });
  if (user.role === "admin" && user.aal !== "aal2") redirect("/login/mfa");
  if (user.role === "measurer") return <FieldShell user={user}>{children}</FieldShell>;
  return <AppShell user={user}>{children}</AppShell>;
}
