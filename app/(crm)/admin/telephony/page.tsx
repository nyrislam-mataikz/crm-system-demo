import type { Metadata } from "next";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { requireRole } from "@/lib/server/auth";
import { listExtensions } from "@/lib/server/dal/calls";
import { optionalSecret, sipuniConfig, sipuniWebhookToken } from "@/lib/server/env";
import { mapDbError } from "@/lib/server/errors";
import { getRequestId } from "@/lib/server/request";
import { errorFields, log } from "@/lib/server/log";
import { maskedSipuniUrls } from "@/lib/server/sipuni/admin";
import { listSipLines, type SipLinesView } from "@/lib/server/softphone-lines";
import { createUserClient } from "@/lib/server/supabase/user";
import { AutoDealToggle, CheckButton, ExtensionsSection, SipLinesSection, UrlsSection } from "./telephony-admin";

export const metadata: Metadata = { title: "Телефония" };

function Check({ ok, label, hint }: { ok: boolean; label: string; hint: string }) {
  return (
    <li className="flex items-start gap-3">
      <span className={ok ? "text-success" : "text-danger"} aria-hidden="true">
        {ok ? "✓" : "✕"}
      </span>
      <div>
        <div className="font-medium">
          {label} <span className="sr-only">{ok ? "— готово" : "— не настроено"}</span>
        </div>
        <div className="text-subtle">{hint}</div>
      </div>
    </li>
  );
}

export default async function TelephonyAdminPage() {
  const user = await requireRole("admin");
  const requestId = await getRequestId();
  const db = await createUserClient();
  const [extensions, settings] = await Promise.all([listExtensions(user, requestId), db.from("settings").select("call_auto_deal").eq("id", true).maybeSingle()]);
  if (settings.error) throw mapDbError(settings.error);
  const autoDeal = z.object({ call_auto_deal: z.boolean() }).nullable().parse(settings.data)?.call_auto_deal ?? true;
  // повреждённый файл номеров не должен ронять всю страницу телефонии
  const sipLines: SipLinesView | null = await listSipLines().catch((err: unknown) => {
    log.error("sip_lines_read_failed", { request_id: requestId, ...errorFields(err) });
    return null;
  });
  // у кого в CRM какой внутренний номер (только активные)
  const holders = Object.fromEntries(extensions.filter((e) => e.active && e.ext).map((e) => [e.ext!, e.fullName]));
  const cfg = sipuniConfig();
  const keySet = cfg.user !== null;
  const tokenSet = sipuniWebhookToken() !== null;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Управление</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Телефония</h1>
        <p className="mt-1 text-sm text-muted">
          Звонки идут через Sipuni: CRM показывает карточку клиента при входящем звонке, записывает звонки и записи разговоров в сделку, а менеджер
          звонит клиенту одной кнопкой — сначала звонит его телефон или приложение Sipuni, затем АТС соединяет с клиентом.
        </p>
      </div>

      {cfg.mockOrigin ? (
        <div className="rounded-md border border-warning/40 bg-warning-soft px-4 py-3 text-sm">
          <span className="font-semibold text-warning">Режим разработки: имитатор Sipuni.</span> Звонки идут через локальный имитатор ({cfg.mockOrigin}), а не через
          настоящую АТС. В боевой сборке этот режим отключён.
        </div>
      ) : null}

      <Card>
        <CardHeader eyebrow="Подключение" title="Связь с Sipuni" actions={<Badge tone={keySet && tokenSet ? "success" : "warning"}>{keySet && tokenSet ? "настроено" : "не настроено"}</Badge>} />
        <div className="space-y-4 p-5 text-sm">
          <ul className="space-y-2">
            <Check
              ok={keySet}
              label="Номер кабинета и ключ интеграции (SIPUNI_USER, SIPUNI_SECRET)"
              hint="Sipuni → «Интеграции» → «Интеграция по API» → «Сгенерировать». Нужен для звонков из CRM."
            />
            <Check ok={tokenSet} label="Секрет вебхука (SIPUNI_WEBHOOK_TOKEN)" hint="Случайная строка от 32 символов: по ней CRM узнаёт, что событие прислала АТС." />
            <Check ok={optionalSecret("CRON_SECRET") !== null} label="Секрет фоновых задач (CRON_SECRET)" hint="Докачка записей разговоров, которые АТС отдала не сразу." />
          </ul>
          <CheckButton disabled={!keySet} />
        </div>
      </Card>

      <UrlsSection masked={maskedSipuniUrls()} />

      <Card>
        <CardHeader eyebrow="Заявки" title="Звонок с незнакомого номера" />
        <div className="p-5 text-sm">
          <AutoDealToggle enabled={autoDeal} />
        </div>
      </Card>

      <ExtensionsSection extensions={extensions} />

      <SipLinesSection view={sipLines} holders={holders} />
    </div>
  );
}
