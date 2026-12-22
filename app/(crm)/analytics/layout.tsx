import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { seesMoney } from "@/lib/domain/policy";
import { requireRole } from "@/lib/server/auth";
import { AnalyticsNav } from "./nav";

export default async function AnalyticsLayout({ children }: { children: ReactNode }) {
  const user = await requireRole("admin", "manager");
  // аналитика — продажи и деньги: цеху не показываем
  if (!seesMoney(user)) notFound();
  return (
    <div className="mx-auto max-w-6xl lg:grid lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-8">
      <AnalyticsNav />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
