"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { canWriteFirst, TRANSPORT_LABEL } from "@/lib/chat/limits";
import { formatDayMonth, toBizParts } from "@/lib/domain/dates";
import { formatPhone } from "@/lib/domain/phone";
import type { ChannelAdminDTO, WebhookFailureDTO } from "@/lib/server/dal/chats";
import { dismissChatFailureAction, replayChatFailureAction, saveChatChannelAction } from "./actions";

function when(iso: string | null): string {
  if (!iso) return "";
  const { date, time } = toBizParts(new Date(iso));
  return `${formatDayMonth(date)} ${time}`;
}

type Tone = "success" | "warning" | "danger" | "neutral";

/** Состояние канала — по-русски (регистр в старых записях разный, сравниваем в нижнем). */
const STATE: Record<string, { label: string; tone: Tone }> = {
  active: { label: "Работает", tone: "success" },
  init: { label: "Запускается", tone: "warning" },
  qr: { label: "Нужно сканировать QR-код", tone: "danger" },
  qridle: { label: "Нужно сканировать QR-код", tone: "danger" },
  phoneunavailable: { label: "Телефон не в сети", tone: "danger" },
  openelsewhere: { label: "Открыт в другом месте", tone: "warning" },
  notenoughmoney: { label: "Не оплачен", tone: "danger" },
  foreignphone: { label: "Чужой номер", tone: "danger" },
  unauthorized: { label: "Нет авторизации", tone: "danger" },
  waitforpassword: { label: "Ждёт пароль", tone: "warning" },
  blocked: { label: "Заблокирован", tone: "danger" },
  onmoderation: { label: "На проверке", tone: "warning" },
  rejected: { label: "Отклонён", tone: "danger" },
  disabled: { label: "Выключен", tone: "neutral" },
  removed: { label: "Отключён", tone: "neutral" },
  disconnected: { label: "Нет связи с WhatsApp", tone: "danger" },
};

function stateOf(state: string): { label: string; tone: Tone } {
  return STATE[state.toLowerCase()] ?? { label: state, tone: "warning" };
}

function plainIdText(c: ChannelAdminDTO): string | null {
  if (!c.plainId) return null;
  return /^\d{10,15}$/.test(c.plainId) ? formatPhone(`+${c.plainId}`) : c.plainId;
}

// ── Каналы ──

type FormState = { id: string; version: number; label: string; enabled: boolean; isDefault: boolean; transport: string };

function ChannelDialog({ initial, onClose }: { initial: FormState; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [f, setF] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [pending, startTransition] = useTransition();
  const whatsapp = canWriteFirst(f.transport);

  return (
    <Dialog open onClose={onClose} title="Канал" className="sm:max-w-md">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            const r = await saveChatChannelAction({ id: f.id, version: f.version, label: f.label, enabled: f.enabled, isDefault: whatsapp && f.enabled && f.isDefault });
            if (!r.ok) {
              setErrors(r.fieldErrors ?? {});
              toast.show(r.message, "error");
              return;
            }
            toast.show("Канал сохранён", "success");
            onClose();
            router.refresh();
          });
        }}
      >
        <Field label="Название" htmlFor="ch-label" hint="Как менеджеры увидят канал: «Новый номер», «Старый номер», «Instagram»" error={errors.label?.[0]}>
          <Input id="ch-label" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} maxLength={60} required />
        </Field>
        <label className="mb-3 flex items-start gap-2 text-sm">
          <input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} className="mt-0.5 size-4 accent-accent" />
          <span>
            Принимать в CRM
            <span className="block text-subtle">Выключенный канал: сообщения не попадают в CRM, отправка с него недоступна.</span>
          </span>
        </label>
        {whatsapp ? (
          <label className="mb-5 flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={f.isDefault}
              disabled={!f.enabled}
              onChange={(e) => setF({ ...f, isDefault: e.target.checked })}
              className="mt-0.5 size-4 accent-accent"
            />
            <span>
              Основной номер
              <span className="block text-subtle">С него менеджеры пишут клиенту первыми из карточки сделки.</span>
            </span>
          </label>
        ) : (
          <div className="mb-5" />
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={pending}>
            Сохранить
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function ChannelsSection({ channels }: { channels: ChannelAdminDTO[] }) {
  const [editing, setEditing] = useState<FormState | null>(null);

  return (
    <Card>
      <CardHeader eyebrow="Каналы" title="Номера и аккаунты" actions={channels.length ? <Badge>{channels.length}</Badge> : null} />
      {channels.length === 0 ? (
        <EmptyState title="Каналов пока нет" text="Подключите WhatsApp по QR-коду выше — номер появится здесь сам." />
      ) : (
        <ul className="divide-y divide-rule">
          {channels.map((c) => {
            const st = stateOf(c.state);
            return (
              <li key={c.id} className="flex flex-wrap items-start gap-3 p-5">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{c.label}</span>
                    <Badge tone={st.tone}>{st.label}</Badge>
                    {c.isDefault ? <Badge tone="accent">Основной</Badge> : null}
                    {!c.enabled ? <Badge tone="warning">Выключен в CRM</Badge> : null}
                  </div>
                  <div className="text-sm text-muted">
                    {TRANSPORT_LABEL[c.transport] ?? c.transport}
                    {plainIdText(c) ? ` · ${plainIdText(c)}` : ""}
                    {c.lastSyncedAt ? <span className="text-subtle"> · обновлено {when(c.lastSyncedAt)}</span> : null}
                  </div>
                </div>
                {c.state !== "removed" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setEditing({ id: c.id, version: c.version, label: c.label, enabled: c.enabled, isDefault: c.isDefault, transport: c.transport })}
                  >
                    Изменить
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {editing ? <ChannelDialog key={editing.id} initial={editing} onClose={() => setEditing(null)} /> : null}
    </Card>
  );
}

// ── Очередь сбоев ──

const REASON: Record<string, string> = {
  unknown_channel: "Сообщение пришло на канал, которого нет в CRM",
  schema_invalid: "Данные в непонятном формате",
  processing_error: "Ошибка при сохранении — можно повторить",
  not_implemented: "Событие пока не обрабатывается",
};

const KIND: Record<string, string> = {
  messages: "Сообщение (старое подключение)",
  statuses: "Статусы доставки (старое подключение)",
  channelsUpdates: "Состояние каналов",
  wa_messages: "Сообщение (WhatsApp)",
  wa_statuses: "Статусы доставки (WhatsApp)",
};

export function FailuresSection({ failures }: { failures: WebhookFailureDTO[] }) {
  const router = useRouter();
  const toast = useToast();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [, startTransition] = useTransition();

  const run = (id: number, fn: () => Promise<{ ok: true; data: { ok?: boolean; message?: string } } | { ok: false; message: string }>) => {
    setBusyId(id);
    startTransition(async () => {
      const r = await fn();
      setBusyId(null);
      if (!r.ok) toast.show(r.message, "error");
      else if (r.data.message) toast.show(r.data.message, r.data.ok === false ? "error" : "success");
      router.refresh();
    });
  };

  return (
    <Card>
      <CardHeader eyebrow="Надёжность" title="Необработанные события" actions={failures.length ? <Badge tone="warning">{failures.length}</Badge> : <Badge tone="success">нет</Badge>} />
      {failures.length === 0 ? (
        <EmptyState title="Всё принято" text="Сюда попадает то, что не удалось обработать сразу. Ничего не теряется: после исправления причины событие можно повторить." />
      ) : (
        <ul className="divide-y divide-rule">
          {failures.map((f) => (
            <li key={f.id} className="flex flex-wrap items-start gap-3 p-5 text-sm">
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{KIND[f.kind] ?? f.kind}</div>
                <div className="text-muted">{REASON[f.reason] ?? f.reason}</div>
                <div className="text-xs text-subtle">
                  {when(f.lastSeenAt)}
                  {f.attempts > 1 ? ` · попыток: ${f.attempts}` : ""}
                  {f.summary ? ` · ${f.summary}` : ""}
                </div>
              </div>
              <div className="flex gap-2">
                {f.reason !== "not_implemented" ? (
                  <Button size="sm" variant="secondary" loading={busyId === f.id} onClick={() => run(f.id, () => replayChatFailureAction({ id: f.id }))}>
                    Повторить
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" disabled={busyId === f.id} onClick={() => run(f.id, () => dismissChatFailureAction({ id: f.id }))}>
                  Скрыть
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
