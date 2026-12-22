"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { takeDealAction } from "@/app/(crm)/deals/actions";
import { dismissChatAwaitingAction, markChatThreadReadAction, sendChatTextAction, setThreadAiAction } from "@/app/(crm)/inbox/actions";
import { CallButton } from "@/components/calls/call-button";
import { StageDot } from "@/components/deals/bits";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { allowedOutboundKinds, CHAT_TYPE_LABEL, chatTextLimit } from "@/lib/chat/limits";
import { cn } from "@/lib/cn";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { formatPhone } from "@/lib/domain/phone";
import type { ColorKey } from "@/lib/domain/stages";
import type { ThreadAiDTO } from "@/lib/server/ai/state";
import type { MessageDTO, ThreadDTO } from "@/lib/server/dal/chats";
import { refreshChatUnread } from "./chat-unread-badge";
import { prepareImage } from "./compress";
import { dayLabel, displayName, initials, waitingLabel } from "./format";
import { MessageBubble } from "./message-bubble";
import { getJson, usePoll } from "./poll";
import { canRecordVoice, VoiceRecorder } from "./voice-recorder";
import { ChatTemplates } from "./chat-templates";
import { fillTemplate } from "@/lib/chat/templates";

export type StageInfo = { id: string; name: string; colorKey: ColorKey };

type ThreadResponse = { thread: ThreadDTO; ai?: ThreadAiDTO | null; messages: MessageDTO[]; hasMore: boolean; serverTime: string };

const AI_BUTTON: Record<ThreadAiDTO["state"], { label: string; title: string }> = {
  on: { label: "ИИ отвечает", title: "ИИ-помощник отвечает клиенту в этом чате. Нажмите, чтобы выключить — будете вести клиента сами." },
  paused: { label: "ИИ на паузе", title: "ИИ передал диалог менеджеру и пока молчит. Нажмите, чтобы ИИ снова отвечал." },
  off: { label: "ИИ выключен", title: "ИИ-помощник в этом чате выключен. Нажмите, чтобы включить." },
  not_new: {
    label: "ИИ не отвечает",
    title: "ИИ отвечает только новым клиентам (так настроил руководитель). Этот клиент писал раньше или менеджер уже ответил сам — ведите его сами.",
  },
};

const ACCEPT_ALL = "image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,video/mp4,audio/mpeg,audio/ogg,audio/mp4,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt";
const ACCEPT_IMAGES = "image/jpeg,image/png,image/webp,image/heic,image/heif";

function sortMessages(list: Iterable<MessageDTO>): MessageDTO[] {
  return [...list].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
}

export function Avatar({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn("inline-flex size-10 shrink-0 items-center justify-center rounded-pill bg-accent-soft text-sm font-bold text-accent", className)} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

/**
 * Переписка одного чата (WhatsApp напрямую; Telegram, Instagram — через Wazzup). Используется на экране «Чаты» и в карточке сделки.
 * Новые сообщения, статусы доставки и скачанные файлы приходят опросом раз в 5 секунд.
 */
export function ChatPane({
  threadId,
  stages,
  currentUserId,
  onBack,
  showDealLink = true,
  autoFocus = false,
  className,
  leadsAll = false,
  crmOrigin,
}: {
  threadId: string;
  /** адрес CRM: с адреса WhatsApp для менеджеров ссылка на сделку открывает CRM в новой вкладке */
  crmOrigin?: string;
  stages: StageInfo[];
  currentUserId: string;
  /** руководитель или цех: ведёт любые сделки (менеджер — только свои) */
  leadsAll?: boolean;
  onBack?: () => void;
  showDealLink?: boolean;
  /** Сразу поставить курсор в поле сообщения (написать клиенту первым). */
  autoFocus?: boolean;
  className?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [thread, setThread] = useState<ThreadDTO | null>(null);
  const [ai, setAi] = useState<ThreadAiDTO | null>(null);
  const [byId, setById] = useState<Map<string, MessageDTO>>(new Map());
  const [hasMore, setHasMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [replyTo, setReplyTo] = useState<MessageDTO | null>(null);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [scriptsOpen, setScriptsOpen] = useState(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, startTransition] = useTransition();
  const since = useRef<string | null>(null);
  const marking = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const scrollToEnd = useRef(true);
  const fileInput = useRef<HTMLInputElement>(null);
  // ID отправляемого сообщения: при повторе после сбоя связи тот же — сервер не отправит клиенту дубль.
  // Новый — после успешной отправки или если менеджер изменил текст/файл.
  const draftId = useRef<string | null>(null);

  const markRead = useCallback(async () => {
    if (marking.current) return;
    marking.current = true;
    try {
      const r = await markChatThreadReadAction({ threadId });
      if (r.ok) refreshChatUnread();
    } finally {
      marking.current = false;
    }
  }, [threadId]);

  const applyResponse = useCallback(
    (r: ThreadResponse, mode: "replace" | "merge" | "prepend") => {
      setThread(r.thread);
      setAi(r.ai ?? null);
      setById((prev) => {
        const next = mode === "replace" ? new Map<string, MessageDTO>() : new Map(prev);
        for (const m of r.messages) {
          // копия (эхо пришло раньше подтверждения отправки) — убираем, в переписке остаётся одно сообщение
          if (m.duplicateOf) next.delete(m.id);
          else next.set(m.id, m);
        }
        return next;
      });
      if (mode !== "merge") setHasMore(r.hasMore);
      if (mode !== "prepend") since.current = r.serverTime;
      // чат открыт: всё, что пришло (в том числе с опозданием), — сразу «прочитано»
      if (r.thread.unread) void markRead();
    },
    [markRead],
  );

  // первая загрузка (и смена чата)
  useEffect(() => {
    let cancelled = false;
    since.current = null;
    scrollToEnd.current = true;
    getJson<ThreadResponse>(`/api/chats/threads/${threadId}`)
      .then((r) => {
        if (cancelled) return;
        setLoadError(null);
        applyResponse(r, "replace"); // непрочитанный чат здесь же отмечается прочитанным
      })
      .catch((e: unknown) => !cancelled && setLoadError(e instanceof Error ? e.message : "Не удалось открыть чат."));
    return () => {
      cancelled = true;
    };
  }, [threadId, applyResponse]);

  const poll = useCallback(async () => {
    if (!since.current) return;
    const r = await getJson<ThreadResponse>(`/api/chats/threads/${threadId}?since=${encodeURIComponent(since.current)}`);
    if (r.messages.length && nearBottom.current) scrollToEnd.current = true;
    applyResponse(r, "merge");
  }, [threadId, applyResponse]);

  usePoll(poll, 5000);
  // «ждёт ответа N мин»
  usePoll(async () => setNow(Date.now()), 30_000);

  const messages = useMemo(() => sortMessages(byId.values()), [byId]);

  useLayoutEffect(() => {
    if (!scrollToEnd.current || !scroller.current || messages.length === 0) return;
    scroller.current.scrollTop = scroller.current.scrollHeight;
    scrollToEnd.current = false;
  }, [messages]);

  // ответ с цитатой: цитируемое сообщение — по его внешнему id
  const byExternalId = useMemo(() => {
    const map = new Map<string, MessageDTO>();
    for (const m of messages) if (m.externalId) map.set(m.externalId, m);
    return map;
  }, [messages]);

  async function loadOlder() {
    const first = messages[0];
    if (!first) return;
    setOlderLoading(true);
    try {
      const el = scroller.current;
      const prevHeight = el?.scrollHeight ?? 0;
      const r = await getJson<ThreadResponse>(`/api/chats/threads/${threadId}?before=${encodeURIComponent(first.at)}&beforeId=${first.id}`);
      applyResponse(r, "prepend");
      // сохраняем положение прокрутки после добавления старых сообщений сверху
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - prevHeight;
      });
    } catch (e) {
      toast.show(e instanceof Error ? e.message : "Не удалось загрузить сообщения.", "error");
    } finally {
      setOlderLoading(false);
    }
  }

  async function sendFile(f: File, caption: string, clientMsgId: string) {
    const prepared = await prepareImage(f);
    const form = new FormData();
    form.set("file", prepared);
    form.set("clientMsgId", clientMsgId);
    if (caption) form.set("caption", caption);
    const res = await fetch(`/api/chats/threads/${threadId}/media`, { method: "POST", body: form });
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string | null };
    if (!res.ok) throw new Error(body.message ?? "Не удалось отправить файл.");
    if (body.error) toast.show(body.error, "error");
  }

  // голосовое — отдельной отправкой, не трогая набранный текст и прикреплённый файл
  function sendVoice(voice: File) {
    setRecording(false);
    setSending(true);
    scrollToEnd.current = true;
    void (async () => {
      try {
        await sendFile(voice, "", crypto.randomUUID());
        await poll();
      } catch (e) {
        toast.show(e instanceof Error ? e.message : "Не удалось отправить голосовое.", "error");
      } finally {
        setSending(false);
      }
    })();
  }

  function send() {
    const value = text.trim();
    if ((!value && !file) || sending) return;
    setSending(true);
    scrollToEnd.current = true;
    const clientMsgId = (draftId.current ??= crypto.randomUUID());
    void (async () => {
      try {
        if (file) {
          await sendFile(file, value, clientMsgId);
          setFile(null);
          if (fileInput.current) fileInput.current.value = "";
        } else {
          const r = await sendChatTextAction({ threadId, clientMsgId, text: value, replyToExternalId: replyTo?.externalId ?? null });
          if (!r.ok) {
            toast.show(r.fieldErrors?.text?.[0] ?? r.message, "error");
            return;
          }
          draftId.current = null;
          if (r.data.error) toast.show(r.data.error, "error");
          // первый ответ сделал менеджера ответственным — карточка сделки должна это увидеть
          if (r.data.claimed) router.refresh();
          // не доставлено — текст остаётся в поле: можно исправить и отправить заново
          if (r.data.status === "failed") {
            await poll();
            return;
          }
        }
        draftId.current = null;
        setText("");
        setReplyTo(null);
        await poll();
      } catch (e) {
        toast.show(e instanceof Error ? e.message : "Не удалось отправить.", "error");
      } finally {
        setSending(false);
      }
    })();
  }

  if (loadError) {
    return (
      <section className={cn("flex h-full flex-col items-center justify-center rounded-lg border border-rule bg-raised p-6 text-center", className)}>
        <p className="text-sm text-danger">{loadError}</p>
        {onBack ? (
          <Button variant="ghost" className="mt-3" onClick={onBack}>
            ← К списку чатов
          </Button>
        ) : null}
      </section>
    );
  }

  if (!thread) {
    return (
      <section className={cn("flex h-full items-center justify-center rounded-lg border border-rule bg-raised", className)}>
        <Spinner className="size-6 text-muted" />
      </section>
    );
  }

  const name = displayName(thread);
  const stage = stages.find((s) => s.id === thread.dealStageId) ?? null;
  const dealOpen = thread.dealStatus === "open";
  // чат чужой сделки менеджер видит, только пока она общая: писать клиенту может ответственный, остальные — взять сделку
  const foreignDeal = thread.dealId !== null && thread.dealOwnerId !== null && thread.dealOwnerId !== currentUserId && !leadsAll;
  const canTake = thread.dealId !== null && dealOpen && (thread.dealOwnerId === null || foreignDeal);
  const textLimit = chatTextLimit(thread.chatType, thread.channelTransport);
  const imagesOnly = allowedOutboundKinds(thread.chatType).length === 1;
  const whatsapp = thread.chatType === "whatsapp";
  // микрофон вместо «Отправить», пока поле пустое (как в WhatsApp)
  const voiceAllowed = allowedOutboundKinds(thread.chatType).includes("audio") && canRecordVoice();
  const showMic = voiceAllowed && !text.trim() && !file;

  return (
    <section className={cn("flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-rule bg-raised", className)} aria-label={`Переписка: ${name}`}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rule px-3 py-2.5 sm:px-4">
        {onBack ? (
          <button type="button" onClick={onBack} className="inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken lg:hidden" aria-label="К списку чатов">
            ←
          </button>
        ) : null}
        <Avatar name={name} className="hidden sm:inline-flex" />
        {/* не уже 13rem: в узкой колонке (чат в карточке сделки) кнопки справа уходят на вторую строку, а не наезжают на имя и телефон */}
        <div className="min-w-0 flex-[1_1_13rem]">
          <div className="truncate font-semibold">{name}</div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
            {thread.contactPhone ? (
              <span className="inline-flex items-center">
                <a href={`tel:${thread.contactPhone}`} className="whitespace-nowrap hover:text-ink">
                  {formatPhone(thread.contactPhone)}
                </a>
                <CallButton phone={thread.contactPhone} dealId={thread.dealStatus === "open" ? thread.dealId : null} className="-my-1.5 size-7" />
              </span>
            ) : thread.contactUsername ? (
              <span>@{thread.contactUsername}</span>
            ) : null}
            <Badge tone={whatsapp ? "wa" : "neutral"} className="max-w-48 truncate">
              {whatsapp ? thread.channelLabel : `${CHAT_TYPE_LABEL[thread.chatType] ?? thread.chatType} · ${thread.channelLabel}`}
            </Badge>
            {showDealLink && thread.dealNumber && crmOrigin ? (
              <a
                href={`${crmOrigin}/deals/${thread.dealNumber}`}
                target="_blank"
                rel="noopener"
                className="inline-flex min-w-0 items-center gap-1 font-semibold text-accent hover:underline"
                title="Открыть сделку в CRM"
              >
                {stage ? <StageDot colorKey={stage.colorKey} /> : null}
                <span className="whitespace-nowrap">Сделка {formatDealNumber(thread.dealNumber)}</span>
                {stage ? <span className="truncate font-normal text-muted">· {stage.name}</span> : null}
                {thread.dealOwnerName ? <span className="truncate font-normal text-muted">· {thread.dealOwnerName.split(" ")[0]}</span> : null}
              </a>
            ) : showDealLink && thread.dealNumber ? (
              <Link href={`/deals/${thread.dealNumber}`} className="inline-flex min-w-0 items-center gap-1 font-semibold text-accent hover:underline">
                {stage ? <StageDot colorKey={stage.colorKey} /> : null}
                <span className="whitespace-nowrap">Сделка {formatDealNumber(thread.dealNumber)}</span>
                {stage ? <span className="truncate font-normal text-muted">· {stage.name}</span> : null}
              </Link>
            ) : null}
          </div>
        </div>
        <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5 max-sm:w-full">
          {canTake ? (
            <Button
              size="sm"
              variant="secondary"
              loading={busy}
              onClick={() =>
                startTransition(async () => {
                  if (foreignDeal && !window.confirm(`Сейчас ответственный — ${thread.dealOwnerName ?? "другой сотрудник"}. Взять сделку себе?`)) return;
                  const r = await takeDealAction({ dealId: thread.dealId! });
                  if (!r.ok) toast.show(r.message, "error");
                  else {
                    toast.show("Сделка ваша", "success");
                    await poll();
                    router.refresh();
                  }
                })
              }
            >
              Взять эту сделку
            </Button>
          ) : showDealLink && thread.dealOwnerName ? (
            <span className="hidden text-xs text-muted md:inline">{thread.dealOwnerId === currentUserId ? "Ваша сделка" : thread.dealOwnerName}</span>
          ) : null}
          {ai?.state === "not_new" ? (
            <span
              title={AI_BUTTON.not_new.title}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-pill border border-rule px-2.5 py-1 text-xs font-semibold text-subtle"
            >
              <span aria-hidden="true">✦</span>
              {AI_BUTTON.not_new.label}
            </span>
          ) : ai ? (
            <button
              type="button"
              title={AI_BUTTON[ai.state].title}
              disabled={busy}
              onClick={() =>
                startTransition(async () => {
                  const on = ai.state !== "on";
                  const r = await setThreadAiAction({ threadId, on });
                  if (!r.ok) toast.show(r.message, "error");
                  else setAi({ state: on ? "on" : "off", until: null });
                })
              }
              className={cn(
                "inline-flex items-center gap-1 whitespace-nowrap rounded-pill border px-2.5 py-1 text-xs font-semibold disabled:opacity-60",
                ai.state === "on" ? "border-accent bg-accent-soft text-accent" : "border-rule text-muted hover:text-ink",
              )}
            >
              <span aria-hidden="true">✦</span>
              {AI_BUTTON[ai.state].label}
            </button>
          ) : null}
          {thread.awaitingReplySince ? (
            <Button
              size="sm"
              variant="ghost"
              title="Клиенту не нужен ответ (например, написал «спасибо»)"
              onClick={() =>
                startTransition(async () => {
                  const r = await dismissChatAwaitingAction({ threadId, since: thread.awaitingReplySince! });
                  if (!r.ok) toast.show(r.message, "error");
                  else if (!r.data.cleared) toast.show("Клиент написал ещё — посмотрите новое сообщение.", "info");
                  await poll();
                })
              }
            >
              ✓ Ответ не нужен
            </Button>
          ) : null}
        </div>
      </header>

      <div
        ref={scroller}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain bg-sunken px-3 py-4 sm:px-5"
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        }}
      >
        {hasMore ? (
          <div className="flex justify-center pb-2">
            <Button size="sm" variant="secondary" loading={olderLoading} onClick={loadOlder}>
              Показать раньше
            </Button>
          </div>
        ) : null}
        {messages.length === 0 ? <p className="py-10 text-center text-sm text-subtle">Сообщений пока нет.</p> : null}
        {messages.map((m, i) => {
          const day = dayLabel(m.at);
          const prev = messages[i - 1];
          const newDay = !prev || dayLabel(prev.at) !== day;
          return (
            <Fragment key={m.id}>
              {newDay ? (
                <div className="flex justify-center py-1">
                  <span className="rounded-pill bg-raised px-3 py-0.5 text-xs font-medium text-muted shadow-sm">{day}</span>
                </div>
              ) : null}
              <MessageBubble
                m={m}
                quoted={m.quotedExternalId ? (byExternalId.get(m.quotedExternalId) ?? null) : null}
                dealId={thread.dealId}
                canApplyLocation={dealOpen}
                onReply={setReplyTo}
              />
            </Fragment>
          );
        })}
      </div>

      {thread.awaitingReplySince ? (
        <div className="border-t border-rule px-4 py-1.5 text-xs text-warning">Клиент {waitingLabel(thread.awaitingReplySince, now)}</div>
      ) : null}

      {foreignDeal ? (
        <div className="border-t border-rule px-4 py-3 text-sm text-muted">
          Общая сделка, ответственный — {thread.dealOwnerName ?? "другой сотрудник"}. Писать клиенту может ответственный: если клиент ваш, нажмите
          «Взять эту сделку».
        </div>
      ) : (
      <div className="relative">
      {/* панель скриптов — рядом с формой, не внутри: у неё своя форма, а вложенные формы в HTML недопустимы */}
        {scriptsOpen ? (
        <ChatTemplates
          threadId={threadId}
          onFilesSent={() => {
            scrollToEnd.current = true;
            void poll();
          }}
          onClose={() => setScriptsOpen(false)}
          currentText={text}
          onPick={(body) => {
            // скрипт встаёт туда, где курсор (в пустое поле — целиком); {имя} — имя клиента
            const filled = fillTemplate(body, thread.contactName || thread.messengerName);
            const el = composer.current;
            const at = el && document.activeElement === el ? el.selectionStart : text.length;
            const end = el && document.activeElement === el ? el.selectionEnd : text.length;
            const before = text.slice(0, at);
            const glue = before && !/\s$/.test(before) ? "\n" : "";
            setText((before + glue + filled + text.slice(end)).slice(0, textLimit));
            draftId.current = null;
            setScriptsOpen(false);
            requestAnimationFrame(() => {
              composer.current?.focus();
              const pos = Math.min((before + glue + filled).length, textLimit);
              composer.current?.setSelectionRange(pos, pos);
            });
          }}
        />
        ) : null}
      <form
        className="border-t border-rule p-2.5 sm:p-3"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {replyTo ? (
          <div className="mb-2 flex items-center gap-2 rounded-md bg-sunken px-3 py-1.5 text-xs">
            <span className="min-w-0 flex-1 truncate border-l-2 border-accent pl-2 text-muted">Ответ на: {replyTo.body ?? "сообщение"}</span>
            <button type="button" onClick={() => setReplyTo(null)} className="text-muted hover:text-ink" aria-label="Отменить ответ">
              ✕
            </button>
          </div>
        ) : null}
        {file ? (
          <div className="mb-2 flex items-center gap-2 rounded-md bg-sunken px-3 py-1.5 text-xs">
            <span className="min-w-0 flex-1 truncate">📎 {file.name}</span>
            <button
              type="button"
              onClick={() => {
                setFile(null);
                if (fileInput.current) fileInput.current.value = "";
              }}
              className="text-muted hover:text-ink"
              aria-label="Убрать файл"
            >
              ✕
            </button>
          </div>
        ) : null}
        {recording ? (
          <VoiceRecorder
            onDone={sendVoice}
            onCancel={() => setRecording(false)}
            onError={(message) => {
              setRecording(false);
              toast.show(message, "error");
            }}
          />
        ) : (
          <div className="flex items-end gap-2">
            <input
              ref={fileInput}
              type="file"
              accept={imagesOnly ? ACCEPT_IMAGES : ACCEPT_ALL}
              className="hidden"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                draftId.current = null;
              }}
            />
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={sending}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-pill text-muted hover:bg-sunken disabled:opacity-40"
              aria-label="Прикрепить файл"
              title={imagesOnly ? "Фото" : "Фото, PDF, документ (до 10 МБ)"}
            >
              📎
            </button>
            <button
              type="button"
              onClick={() => setScriptsOpen((v) => !v)}
              disabled={sending}
              className={cn(
                "inline-flex size-11 shrink-0 items-center justify-center rounded-pill text-muted hover:bg-sunken disabled:opacity-40",
                scriptsOpen && "bg-sunken text-ink",
              )}
              aria-label="Скрипты"
              aria-expanded={scriptsOpen}
              data-scripts-toggle
              title="Скрипты — готовые ответы (или «/» в пустом поле)"
            >
              <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 6h13M8 12h13M8 18h9M3.5 6h.01M3.5 12h.01M3.5 18h.01" />
              </svg>
            </button>
            <label htmlFor={`composer-${threadId}`} className="sr-only">
              Сообщение
            </label>
            <textarea
              ref={composer}
              id={`composer-${threadId}`}
              value={text}
              onChange={(e) => {
                // «/» в пустом поле — открыть скрипты
                if (!text && e.target.value === "/") {
                  setScriptsOpen(true);
                  return;
                }
                setText(e.target.value);
                draftId.current = null;
              }}
              onKeyDown={(e) => {
                // Enter — отправить (на компьютере), Shift+Enter — новая строка
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(pointer: fine)").matches) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={1}
              maxLength={textLimit}
              autoFocus={autoFocus}
              placeholder={file ? "Подпись к файлу (необязательно)" : "Сообщение клиенту"}
              className="max-h-40 min-h-11 min-w-0 flex-1 resize-none rounded-md border border-rule bg-canvas px-3.5 py-2.5 text-ink placeholder:text-subtle focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25 disabled:opacity-60 [field-sizing:content]"
            />
            {showMic ? (
              <Button type="button" className="shrink-0 px-3.5" loading={sending} onClick={() => setRecording(true)} aria-label="Записать голосовое" title="Записать голосовое">
                <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM19 11a7 7 0 0 1-14 0M12 18v3" />
                </svg>
              </Button>
            ) : (
              <Button type="submit" className="shrink-0 px-3.5 sm:px-5" loading={sending} disabled={!text.trim() && !file} aria-label="Отправить">
                <svg viewBox="0 0 24 24" className="size-5 sm:hidden" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
                <span className="hidden sm:inline">Отправить</span>
              </Button>
            )}
          </div>
        )}
      </form>
      </div>
      )}
    </section>
  );
}
