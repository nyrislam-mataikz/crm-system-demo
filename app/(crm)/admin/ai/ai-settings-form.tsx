"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Eyebrow, Input, Textarea } from "@/components/ui/field";
import { Chip, Segmented } from "@/components/ui/segmented";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { INSTRUCTIONS_MAX } from "@/lib/ai/prompt";
import type { AiSettingsDTO } from "@/lib/server/dal/ai";
import { saveAiSettingsAction, testAiAction } from "./actions";

const SCHEDULES = [
  { value: "always" as const, label: "Всегда" },
  { value: "off_hours" as const, label: "Только в нерабочее время" },
  { value: "work_hours" as const, label: "Только в рабочее время" },
];

const PLACEHOLDER = `Например:
Ты — помощник компании DEMO (скрытые двери, двери под покраску и шпон, Алматы).
Твоя задача — вежливо ответить на вопрос и пригласить на бесплатный замер или в шоурум.
Цену точно не называй: она зависит от размеров и покрытия — скажи «от … ₸» по базе знаний и предложи замер.
Спроси, сколько дверей нужно и в каком районе квартира.
Если клиент готов к замеру — передай менеджеру.`;

const toInt = (raw: string) => {
  const d = raw.replace(/\D/g, "").slice(0, 4);
  return d === "" ? 0 : Number(d);
};

type TestMsg = { role: "user" | "model"; text: string; handoff?: boolean };

/** Проверка ответа: переписка «клиент — ИИ» прямо здесь, клиенту ничего не уходит. Инструкция — из формы (даже несохранённая). */
function TestChat({ instructions, handoffEnabled }: { instructions: string; handoffEnabled: boolean }) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [msgs, setMsgs] = useState<TestMsg[]>([]);
  const [draft, setDraft] = useState("");

  function send() {
    const text = draft.trim();
    if (!text || pending) return;
    const next = [...msgs, { role: "user" as const, text }];
    setMsgs(next);
    setDraft("");
    startTransition(async () => {
      const r = await testAiAction({ instructions, handoffEnabled, messages: next.slice(-20).map(({ role, text: t }) => ({ role, text: t })) });
      if (!r.ok) {
        toast.show(r.message, "error");
        return;
      }
      setMsgs([...next, { role: "model", text: r.data.reply || "(промолчал бы — ответа не нашёл)", handoff: r.data.handoff }]);
    });
  }

  return (
    <div className="rounded-md border border-rule">
      <div className="flex items-center justify-between gap-2 border-b border-rule px-4 py-2.5">
        <div className="text-sm font-semibold">Проверить ответ</div>
        {msgs.length ? (
          <button type="button" className="text-sm text-muted hover:text-ink" onClick={() => setMsgs([])}>
            Очистить
          </button>
        ) : null}
      </div>
      <div className="max-h-80 space-y-2 overflow-y-auto bg-sunken/50 p-3" aria-live="polite">
        {msgs.length ? (
          msgs.map((m, i) => (
            <div key={i} className={cn("flex", m.role === "user" ? "justify-start" : "justify-end")}>
              <div className={cn("max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm", m.role === "user" ? "border border-rule bg-raised" : "bg-accent-soft")}>
                {m.text}
                {m.handoff ? <div className="mt-1 text-[11px] font-semibold text-accent">→ передал бы менеджеру</div> : null}
              </div>
            </div>
          ))
        ) : (
          <p className="p-2 text-sm text-subtle">Напишите вопрос как клиент — например, «Сколько стоит скрытая дверь?» или по-казахски. Клиентам ничего не отправляется.</p>
        )}
        {pending ? <p className="text-right text-sm text-subtle">ИИ думает…</p> : null}
      </div>
      <div className="flex gap-2 border-t border-rule p-3">
        <Input
          aria-label="Сообщение как от клиента"
          value={draft}
          maxLength={2000}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder="Сообщение как от клиента"
        />
        <Button variant="secondary" onClick={send} loading={pending} disabled={!draft.trim()}>
          Отправить
        </Button>
      </div>
    </div>
  );
}

export function AiSettingsForm({ settings, workText, knowledgeCount }: { settings: AiSettingsDTO; workText: string; knowledgeCount: number }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [s, setS] = useState(settings);
  const [prev, setPrev] = useState(settings);
  // свежие данные с сервера (после сохранения) — в форму
  if (settings !== prev) {
    setPrev(settings);
    setS(settings);
  }
  const dirty =
    s.enabled !== settings.enabled ||
    s.instructions !== settings.instructions ||
    s.schedule !== settings.schedule ||
    s.replyDelaySec !== settings.replyDelaySec ||
    s.managerPauseMin !== settings.managerPauseMin ||
    s.handoffEnabled !== settings.handoffEnabled ||
    s.newClientsOnly !== settings.newClientsOnly;

  function save(patch?: Partial<AiSettingsDTO>) {
    const next = { ...s, ...patch };
    setS(next);
    startTransition(async () => {
      const r = await saveAiSettingsAction({
        version: settings.version,
        enabled: next.enabled,
        instructions: next.instructions,
        schedule: next.schedule,
        replyDelaySec: next.replyDelaySec,
        managerPauseMin: next.managerPauseMin,
        handoffEnabled: next.handoffEnabled,
        newClientsOnly: next.newClientsOnly,
      });
      if (!r.ok) {
        toast.show(r.error === "conflict" ? "Настройки только что изменил другой руководитель — обновите страницу" : r.message, "error");
        return;
      }
      toast.show("Сохранено", "success");
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader
        eyebrow="Настройки"
        title="Как отвечает ИИ"
        actions={
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-pill border border-rule px-3 py-1.5 text-sm font-semibold">
            <input
              type="checkbox"
              className="size-4 accent-accent"
              checked={s.enabled}
              disabled={pending}
              onChange={(e) => {
                const on = e.target.checked;
                if (on && !window.confirm("Включить ИИ? Он начнёт отвечать клиентам в WhatsApp по этой инструкции и базе знаний.")) return;
                save({ enabled: on });
              }}
            />
            {s.enabled ? "Включён" : "Выключен"}
          </label>
        }
      />
      <div className="grid gap-6 p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="min-w-0 space-y-5">
          <div>
            <Eyebrow htmlFor="ai-instructions">Инструкция</Eyebrow>
            <Textarea
              id="ai-instructions"
              rows={12}
              maxLength={INSTRUCTIONS_MAX}
              value={s.instructions}
              onChange={(e) => setS({ ...s, instructions: e.target.value })}
              placeholder={PLACEHOLDER}
              className="min-h-64 font-[inherit] text-sm"
            />
            <p className="mt-1 text-xs text-subtle">
              Кто вы, как отвечать, что предлагать, когда звать менеджера. Факты (цены, адрес, сроки) — лучше в базу знаний ниже
              {knowledgeCount ? ` (сейчас записей: ${knowledgeCount})` : ""}. {s.instructions.length.toLocaleString("ru-RU")} / {INSTRUCTIONS_MAX.toLocaleString("ru-RU")}
            </p>
          </div>

          <div>
            <Eyebrow>Когда отвечать</Eyebrow>
            <Segmented variant="chips" label="Когда отвечать" value={s.schedule} options={SCHEDULES} onChange={(v) => setS({ ...s, schedule: v })} />
            <p className="mt-1 text-xs text-subtle">Рабочее время — из «Настроек»: {workText}.</p>
          </div>

          <div>
            <Eyebrow>Кому отвечать</Eyebrow>
            <Chip checked={s.newClientsOnly} onChange={(v) => setS({ ...s, newClientsOnly: v })}>
              Только новым клиентам
            </Chip>
            <p className="mt-1 text-xs text-subtle">
              {s.newClientsOnly
                ? "ИИ отвечает только тем, кто пишет впервые: раньше переписки с этим номером не было (звонки не считаются). Как только менеджер сам напишет в такой чат — из CRM или с телефона, — ИИ в нём замолкает насовсем. Остальных клиентов ведут менеджеры."
                : "Сейчас ИИ отвечает всем клиентам. Включите, чтобы он отвечал только тем, кто пишет впервые, а давних клиентов вели менеджеры."}
            </p>
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-4">
            <div>
              <Eyebrow htmlFor="ai-delay">Ждать перед ответом</Eyebrow>
              <div className="flex items-center gap-2">
                <Input id="ai-delay" inputMode="numeric" className="w-20 tabular-nums" value={String(s.replyDelaySec)} onChange={(e) => setS({ ...s, replyDelaySec: toInt(e.target.value) })} />
                <span className="text-sm text-muted">сек</span>
              </div>
              <p className="mt-1 max-w-[16rem] text-xs text-subtle">Клиент часто пишет несколькими сообщениями — ИИ ответит на все сразу.</p>
            </div>
            <div>
              <Eyebrow htmlFor="ai-pause">Молчать после ответа менеджера</Eyebrow>
              <div className="flex items-center gap-2">
                <Input
                  id="ai-pause"
                  inputMode="numeric"
                  className="w-20 tabular-nums"
                  value={String(s.managerPauseMin)}
                  disabled={s.newClientsOnly}
                  onChange={(e) => setS({ ...s, managerPauseMin: toInt(e.target.value) })}
                />
                <span className="text-sm text-muted">мин</span>
              </div>
              <p className="mt-1 max-w-[16rem] text-xs text-subtle">
                {s.newClientsOnly
                  ? "В режиме «Только новым клиентам» ИИ после ответа менеджера молчит насовсем."
                  : "Если менеджер сам написал в чат (из CRM или с телефона), ИИ не вмешивается столько минут."}
              </p>
            </div>
          </div>

          <div>
            <Chip checked={s.handoffEnabled} onChange={(v) => setS({ ...s, handoffEnabled: v })}>
              Передавать менеджеру
            </Chip>
            <p className="mt-1 text-xs text-subtle">
              Когда клиент просит человека, готов заказать или вопроса нет в базе знаний — ИИ скажет, что передаёт менеджеру, и сутки молчит в этом чате. Чат снова станет «ждёт ответа».
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button onClick={() => save()} loading={pending} disabled={!dirty}>
              Сохранить
            </Button>
            {dirty ? (
              <Button variant="ghost" disabled={pending} onClick={() => setS(settings)}>
                Отменить изменения
              </Button>
            ) : null}
          </div>
        </div>

        <TestChat instructions={s.instructions} handoffEnabled={s.handoffEnabled} />
      </div>
    </Card>
  );
}
