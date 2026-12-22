import { requireRole } from "@/lib/server/auth";

// Раздел управления — только руководитель с подтверждённым вторым фактором.
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireRole("admin");
  return children;
}
