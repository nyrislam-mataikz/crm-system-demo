import { redirect } from "next/navigation";
import { requireRole } from "@/lib/server/auth";

export default async function AnalyticsIndex() {
  await requireRole("admin", "manager");
  redirect("/analytics/revenue");
}
