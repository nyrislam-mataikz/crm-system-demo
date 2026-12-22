import type { Metadata } from "next";
import Link from "next/link";
import { logoutAction } from "@/app/(auth)/login/actions";
import { erpNavFor } from "@/components/shell/erp-nav";
import { Icon, type IconName } from "@/components/shell/icons";
import { requireRole } from "@/lib/server/auth";
import { appOrigin } from "@/lib/server/env";

export const metadata: Metadata = { title: "Ещё" };

function Item({ href, label, icon }: { href: string; label: string; icon: IconName }) {
  return (
    <li>
      <Link href={href} className="flex items-center gap-3 px-4 py-3.5 text-[15px] font-medium hover:bg-sunken">
        <Icon name={icon} className="size-5 text-muted" />
        <span className="flex-1">{label}</span>
        <span className="text-subtle" aria-hidden="true">
          ›
        </span>
      </Link>
    </li>
  );
}

/** На телефоне: разделы, не поместившиеся в нижнюю панель, переход в CRM, профиль и выход. */
export default async function ErpMorePage() {
  const user = await requireRole("admin", "manager");
  const rest = erpNavFor(user.role, user.team).filter((i) => !i.mobile);
  return (
    <div className="mx-auto max-w-xl space-y-5">
      <h1 className="font-display text-2xl font-semibold tracking-display">Ещё</h1>
      {rest.length ? (
        <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule bg-raised">
          {rest.map((i) => (
            <Item key={i.href} href={i.href} label={i.label} icon={i.icon} />
          ))}
        </ul>
      ) : null}
      <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule bg-raised">
        <Item href={appOrigin()} label="Открыть CRM" icon="external" />
        <Item href={`${appOrigin()}/profile`} label="Профиль" icon="user" />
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
