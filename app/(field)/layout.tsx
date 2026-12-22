import { FieldShell } from "@/components/shell/app-shell";
import { requireRole } from "@/lib/server/auth";

export default async function FieldLayout({ children }: { children: React.ReactNode }) {
  const user = await requireRole("measurer", "admin");
  return <FieldShell user={user}>{children}</FieldShell>;
}
