import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Card, CardHeader } from "@/components/ui/card";
import { homeFor } from "@/lib/domain/policy";
import { requireUser } from "@/lib/server/auth";
import { PasswordForm } from "../password-form";

export const metadata: Metadata = { title: "Смена пароля" };

/** Обязательная смена временного пароля, выданного руководителем. */
export default async function ForcedPasswordPage() {
  const user = await requireUser({ allowPasswordChange: true });
  if (!user.mustChangePassword) redirect(homeFor(user.role));
  return (
    <div className="mx-auto max-w-xl">
      <Card>
        <CardHeader title="Придумайте свой пароль" eyebrow="Первый вход" />
        <div className="p-5">
          <p className="mb-5 text-sm text-muted">
            Руководитель выдал вам временный пароль. Чтобы продолжить, замените его на свой — его будете знать только вы.
          </p>
          <PasswordForm forced />
        </div>
      </Card>
    </div>
  );
}
