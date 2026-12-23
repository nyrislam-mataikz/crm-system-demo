import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";
import { Logo } from "@/components/ui/logo";
import { homeFor } from "@/lib/domain/policy";
import { safeNext } from "@/lib/domain/safe-redirect";
import { getSessionUser } from "@/lib/server/auth";
import { demoOpenLogin, hasDemoAccess } from "@/lib/server/demo-login";
import { isErpRequest } from "@/lib/server/erp-host";
import { getRequestId } from "@/lib/server/request";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { DemoAccessForm, DemoLogin, type DemoStaff } from "./demo-login";
import { LoginForm } from "./login-form";

const staffSchema = z.array(
  z.object({ id: z.uuid(), full_name: z.string(), role: z.enum(["admin", "manager", "measurer"]), team: z.enum(["sales", "workshop"]) }),
);
type StaffRow = z.infer<typeof staffSchema>[number];

/** DEMO CRM: кого показать на странице входа — все включённые сотрудники, по отделам. */
async function demoStaff(): Promise<DemoStaff[]> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId: await getRequestId() });
  const { data } = await admin.from("profiles").select("id, full_name, role, team").eq("active", true).order("full_name");
  const rows = staffSchema.safeParse(data ?? []);
  const kind = (r: StaffRow) => (r.role === "admin" ? 0 : r.role === "measurer" ? 3 : r.team === "workshop" ? 2 : 1);
  const GROUP = ["Руководитель", "Менеджеры продаж", "Цех", "Замерщики"];
  const HINT = ["всё, включая аналитику и ERP", "сделки, чаты, задачи", "воронка «Цех»", "мобильный вид"];
  return (rows.success ? rows.data : [])
    .sort((a, b) => kind(a) - kind(b))
    .map((r) => ({ id: r.id, name: r.full_name, group: GROUP[kind(r)]!, hint: HINT[kind(r)]! }));
}

// на адресе ERP вход подписан «ERP» (страница входа общая с CRM)
export async function generateMetadata(): Promise<Metadata> {
  return (await isErpRequest()) ? { title: { absolute: "Вход · DEMO ERP" } } : { title: "Вход" };
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getSessionUser();
  if (user) {
    if (user.role === "admin" && user.aal !== "aal2") redirect("/login/mfa");
    redirect(homeFor(user.role));
  }
  const raw = (await searchParams).next;
  const next = safeNext(typeof raw === "string" ? raw : undefined, "");
  const erp = await isErpRequest();
  const demo = demoOpenLogin();
  // в интернете демо закрыто общим кодом: без него не показываем даже список сотрудников
  const demoAccess = demo && (await hasDemoAccess());

  return (
    <main className="flex min-h-dvh items-center justify-center bg-sunken px-4 py-10">
      <div className={demo ? "w-full max-w-md" : "w-full max-w-sm"}>
        <div className="mb-8 text-center">
          <Logo product={erp ? "ERP" : "CRM"} />
          <p className="mt-2 text-sm text-muted">{erp ? "Финансы, планы и KPI, зарплата, цех" : "Заявки, сделки и замеры"}</p>
        </div>
        <div className="rounded-lg border border-rule bg-raised p-6 shadow-sm sm:p-8">
          {!demo ? (
            <LoginForm next={next || undefined} />
          ) : demoAccess ? (
            <DemoLogin staff={await demoStaff()} next={next || undefined} />
          ) : (
            <DemoAccessForm next={next || undefined} />
          )}
        </div>
        <p className="mt-6 text-center text-xs text-subtle">
          {demo ? "Демо-версия: все люди, телефоны, адреса и суммы вымышлены." : "Нет доступа или забыли пароль — обратитесь к руководителю."}
        </p>
      </div>
    </main>
  );
}
