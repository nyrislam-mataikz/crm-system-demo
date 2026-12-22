import type { Metadata } from "next";
import { ROLE_LABEL } from "@/components/shell/app-shell";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { requireUser } from "@/lib/server/auth";
import { demoOpenLogin } from "@/lib/server/demo-login";
import { PasswordForm } from "./password-form";

export const metadata: Metadata = { title: "Профиль" };

export default async function ProfilePage() {
  const user = await requireUser();
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Профиль</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">{user.fullName}</h1>
        <div className="mt-2 flex flex-wrap gap-2">
          <Badge tone="accent">{ROLE_LABEL[user.role]}</Badge>
          {user.role === "admin" ? <Badge tone="success">Вход защищён кодом</Badge> : null}
        </div>
      </div>
      {/* DEMO CRM: в демо входят без пароля — менять нечего */}
      {demoOpenLogin() ? null : (
        <Card>
          <CardHeader title="Пароль" eyebrow="Безопасность" />
          <div className="p-5">
            <PasswordForm />
          </div>
        </Card>
      )}
      <Card>
        <CardHeader title="Telegram" eyebrow="Напоминания" />
        <p className="p-5 text-sm text-muted">Напоминания о замерах, сроках и задачах приходят в CRM — в колокольчик вверху. Дублирование в Telegram подключим позже.</p>
      </Card>
    </div>
  );
}
