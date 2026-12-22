import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { toBizParts } from "@/lib/domain/dates";
import { requireRole } from "@/lib/server/auth";
import { aiStatus } from "@/lib/server/ai/llm";
import { getAiSettings, getAiStats, listAiKnowledge } from "@/lib/server/dal/ai";
import { waBridgeEnabled, waStatus } from "@/lib/server/wa/client";
import { createUserClient } from "@/lib/server/supabase/user";
import { AiSettingsForm } from "./ai-settings-form";
import { KnowledgePanel } from "./knowledge-panel";

export const metadata: Metadata = { title: "ИИ" };

const OUTCOME_LABEL: Record<string, { label: string; tone: "success" | "accent" | "neutral" | "warning" | "danger" }> = {
  replied: { label: "Ответил", tone: "success" },
  handoff: { label: "Передал менеджеру", tone: "accent" },
  skipped_media: { label: "Промолчал: фото/видео/файл", tone: "neutral" },
  no_answer: { label: "Не нашёл ответа", tone: "warning" },
  quota: { label: "Лимит или баланс ИИ", tone: "warning" },
  error: { label: "Ошибка", tone: "danger" },
};

const DAY = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];

export default async function AiPage() {
  const user = await requireRole("admin");
  const db = await createUserClient();
  const [settings, knowledge, stats, wa, work] = await Promise.all([
    getAiSettings(user),
    listAiKnowledge(user),
    getAiStats(user),
    waBridgeEnabled() ? waStatus() : Promise.resolve(null),
    db.from("settings").select("work_days, work_start, work_end").eq("id", true).single(),
  ]);
  const ai = aiStatus();
  const keyOk = ai !== null;
  const waOk = wa?.state === "open";
  const wh = work.data as { work_days: number[]; work_start: string; work_end: string } | null;
  const workText = wh ? `${wh.work_days.map((d) => DAY[d - 1]).join(", ")}, ${wh.work_start.slice(0, 5)}–${wh.work_end.slice(0, 5)}` : "—";

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Управление</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">ИИ-помощник</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Отвечает клиентам в WhatsApp с того же номера, что и менеджеры, — по вашей инструкции и базе знаний. Голосовые слушает и отвечает текстом, на языке клиента.
          На фото, видео и файлы не реагирует — их смотрит менеджер. Если менеджер написал в чат сам, ИИ в этом чате молчит.
        </p>
      </div>

      <Card>
        <CardHeader eyebrow="Состояние" title={settings.enabled && keyOk && waOk ? "ИИ отвечает клиентам" : "ИИ сейчас не отвечает"} />
        <ul className="grid gap-3 p-5 text-sm sm:grid-cols-3">
          <li>
            <div className="font-medium">{settings.enabled ? "✓ Включён" : "✕ Выключен"}</div>
            <div className="text-subtle">Переключатель ниже, в настройках</div>
          </li>
          <li>
            <div className={keyOk ? "font-medium" : "font-medium text-danger"}>{ai ? `✓ ${ai.label}: ${ai.model}` : "✕ Нет ключа ИИ"}</div>
            <div className="text-subtle">{ai ? (ai.provider === "openai" ? "OpenAI, оплата с баланса" : "Google AI Studio") : "Ключ ставит разработчик в настройки сервера"}</div>
          </li>
          <li>
            <div className={waOk ? "font-medium" : "font-medium text-danger"}>{waOk ? "✓ WhatsApp подключён" : "✕ WhatsApp не подключён"}</div>
            <div className="text-subtle">
              {waOk ? "Тот же номер, что у менеджеров" : <Link href="/admin/whatsapp" className="text-accent hover:underline">Подключить →</Link>}
            </div>
          </li>
        </ul>
        <div className="flex flex-wrap gap-2 border-t border-rule px-5 py-3 text-sm">
          <span className="text-muted">Сегодня:</span>
          {Object.keys(OUTCOME_LABEL).filter((k) => stats.today[k]).length ? (
            Object.entries(OUTCOME_LABEL)
              .filter(([k]) => stats.today[k])
              .map(([k, v]) => (
                <Badge key={k} tone={v.tone}>
                  {v.label}: {stats.today[k]}
                </Badge>
              ))
          ) : (
            <span className="text-subtle">ещё ничего</span>
          )}
        </div>
      </Card>

      <AiSettingsForm
        settings={settings}
        workText={workText}
        knowledgeCount={knowledge.length}
      />

      <KnowledgePanel items={knowledge} />

      <Card>
        <CardHeader eyebrow="Журнал" title="Последние действия ИИ" />
        {stats.recent.length ? (
          <ul className="divide-y divide-rule text-sm">
            {stats.recent.map((r) => {
              const o = OUTCOME_LABEL[r.outcome] ?? { label: r.outcome, tone: "neutral" as const };
              const { date, time } = toBizParts(new Date(r.at));
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5">
                  <span className="w-24 shrink-0 tabular-nums text-subtle">
                    {date.slice(8, 10)}.{date.slice(5, 7)} {time}
                  </span>
                  <Badge tone={o.tone}>{o.label}</Badge>
                  {r.dealNumber ? (
                    <Link href={`/deals/${r.dealNumber}`} className="text-accent hover:underline">
                      {formatDealNumber(r.dealNumber)}
                    </Link>
                  ) : null}
                  {r.error ? <span className="text-muted">{r.error}</span> : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="p-5 text-sm text-subtle">Пока пусто. Здесь будет видно, кому ИИ ответил, кого передал менеджеру и где промолчал.</p>
        )}
      </Card>
    </div>
  );
}
