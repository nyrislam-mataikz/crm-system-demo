import type { Metadata } from "next";
import Link from "next/link";
import { logoutAction } from "@/app/(auth)/login/actions";
import { Icon } from "@/components/shell/icons";
import { navFor, type NavItem } from "@/components/shell/nav";
import { requireRole } from "@/lib/server/auth";
import { erpOrigin } from "@/lib/server/env";

export const metadata: Metadata = { title: "Ещё" };

function Item({ i }: { i: Pick<NavItem, "href" | "label" | "icon"> }) {
  return (
    <li>
      <Link href={i.href} className="flex items-center gap-3 px-4 py-3.5 text-[15px] font-medium hover:bg-sunken">
        <Icon name={i.icon} className="size-5 text-muted" />
        <span className="flex-1">{i.label}</span>
        <span className="text-subtle" aria-hidden="true">
          ›
        </span>
      </Link>
    </li>
  );
}

/** На телефоне: всё, что не поместилось в нижнюю панель (рабочий стол, аналитика, клиенты, управление, профиль). */
export default async function MorePage() {
  const user = await requireRole("admin", "manager");
  const nav = navFor(user.role, user.team);
  const rest = nav.main.filter((i) => !i.mobile);
  const erp = erpOrigin();
  return (
    <div className="mx-auto max-w-xl space-y-5">
      <h1 className="font-display text-2xl font-semibold tracking-display">Ещё</h1>
      <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule bg-raised">
        {rest.map((i) => (
          <Item key={i.href} i={i} />
        ))}
      </ul>
      {nav.admin.length ? (
        <section>
          <h2 className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Управление</h2>
          <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule bg-raised">
            {nav.admin.map((i) => (
              <Item key={i.href} i={i} />
            ))}
          </ul>
        </section>
      ) : null}
      <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule bg-raised">
        {erp ? <Item i={{ href: erp, label: "ERP: планы, зарплата, цех", icon: "external" }} /> : null}
        <Item i={{ href: "/profile", label: "Профиль", icon: "user" }} />
        <li>
          <form action={logoutAction}>
            <button type="submit" className="flex w-full items-center gap-3 px-4 py-3.5 text-left text-[15px] font-medium text-danger hover:bg-sunken">
              <Icon name="logout" className="size-5" />
              Выйти
            </button>
          </form>
        </li>
      </ul>
    </div>
  );
}
