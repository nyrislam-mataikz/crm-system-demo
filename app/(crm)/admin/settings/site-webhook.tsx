"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { UrlRow } from "../telephony/telephony-admin";
import { revealSiteUrlAction } from "./actions";

/** Адрес для форм сайта (Tilda, калькулятор): заявка сразу становится сделкой «Новая заявка», как раньше в amoCRM. */
export function SiteWebhookCard({ masked }: { masked: string | null }) {
  const toast = useToast();
  const [full, setFull] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <Card>
      <CardHeader
        eyebrow="Сайт"
        title="Заявки с сайта"
        actions={
          masked && !full ? (
            <Button
              size="sm"
              variant="secondary"
              loading={pending}
              onClick={() =>
                startTransition(async () => {
                  const r = await revealSiteUrlAction({});
                  if (!r.ok) toast.show(r.message, "error");
                  else setFull(r.data.url);
                })
              }
            >
              Показать полностью
            </Button>
          ) : null
        }
      />
      <div className="space-y-3 p-5 text-sm">
        {masked ? (
          <UrlRow
            label="Адрес для форм сайта"
            masked={masked}
            full={full}
            hint="Tilda → «Настройки сайта» → «Формы» → «Webhook» → вставьте адрес и отметьте формы. Калькулятор сайта отправляет заявки на этот же адрес (POST, JSON или форма: name, phone, email, comment)."
          />
        ) : (
          <p className="text-muted">На сервере не задан секрет SITE_WEBHOOK_TOKEN — приём заявок с сайта выключен.</p>
        )}
        <p className="text-subtle">
          Заявка с сайта создаёт сделку «Новая заявка» с ответственным по кругу. Если у клиента уже есть открытая сделка, заявка дописывается в неё.
        </p>
      </div>
    </Card>
  );
}
