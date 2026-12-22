import { AppShell } from "@/components/shell/app-shell";
import { requireRole } from "@/lib/server/auth";

// Оболочка для руководителя и менеджеров. Защита здесь — для удобства;
// каждая страница и действие проверяют роль ещё раз сами.
export default async function CrmLayout({ children }: { children: React.ReactNode }) {
  const user = await requireRole("admin", "manager");
  return <AppShell user={user}>{children}</AppShell>;
}
