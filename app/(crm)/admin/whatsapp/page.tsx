import type { Metadata } from "next";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { requireRole } from "@/lib/server/auth";
import { listChannelsAdmin, listWebhookFailures } from "@/lib/server/dal/chats";
import { getRequestId } from "@/lib/server/request";
import { waBridgeEnabled, waStatus } from "@/lib/server/wa/client";
import { ChannelsSection, FailuresSection } from "./channels-admin";
import { WhatsAppConnect } from "./whatsapp-connect";

export const metadata: Metadata = { title: "WhatsApp" };

export default async function WhatsAppAdminPage() {
  const user = await requireRole("admin");
  const requestId = await getRequestId();
  const bridge = waBridgeEnabled();
  const [channels, failures, status] = await Promise.all([
    listChannelsAdmin(user),
    listWebhookFailures(user, requestId),
    bridge ? waStatus() : Promise.resolve(null),
  ]);
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">
          Управление
        </div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">
          WhatsApp
        </h1>
        <p className="mt-1 text-sm text-muted">
          CRM подключается к WhatsApp компании напрямую — как ещё одно
          «связанное устройство» телефона, по QR-коду. Сообщения клиентов
          приходят в «Чаты», ответы уходят из CRM, переписка за последние месяцы
          подтягивается при подключении.
        </p>
      </div>

      {bridge ? (
        <WhatsAppConnect initial={status} />
      ) : (
        <Card>
          <CardHeader
            eyebrow="WhatsApp"
            title="Подключение напрямую"
            actions={<Badge tone="warning">не настроено</Badge>}
          />
          <p className="p-5 text-sm text-muted">
            На сервере не задан секрет моста WhatsApp (WA_BRIDGE_SECRET) — см.
            docs/whatsapp-setup.md.
          </p>
        </Card>
      )}

      <ChannelsSection channels={channels} />
      <FailuresSection failures={failures} />

    </div>
  );
}
