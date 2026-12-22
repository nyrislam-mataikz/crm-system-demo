"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { deleteTeamMessageAction, markTeamReadAction, sendTeamTextAction } from "@/app/(crm)/team/actions";
import { prepareImage } from "@/components/inbox/compress";
import { dayLabel } from "@/components/inbox/format";
import { getJson, usePoll } from "@/components/inbox/poll";
import { canRecordVoice, VoiceRecorder } from "@/components/inbox/voice-recorder";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import type { TeamChatPage, TeamMessageDTO } from "@/lib/server/dal/team-chat";
import { TeamBubble } from "./team-bubble";
import { GroupDialog, PersonAvatar, TaskDialog, TEAM_ROLE_LABEL, type TeamPerson } from "./team-dialogs";

const ACCEPT =
  "image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,video/mp4,video/quicktime,video/3gpp,audio/mpeg,audio/ogg,audio/mp4,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt";
const TEXT_MAX = 4000;
/** опрос берёт последние сообщения заново (удаления, выполненные задачи), а не только новые */
const WINDOW = 50;
const VIDEO_MAX = 40 * 1024 * 1024;

type UploadResult = { status: number; body: { message?: string } };

/** Загрузка файла с полосой прогресса (fetch прогресс отправки не показывает). */
function uploadWithProgress(form: FormData, onProgress: (pct: number) => void): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/team/upload");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      let body: { message?: string } = {};
      try {
        body = JSON.parse(xhr.responseText) as { message?: string };
      } catch {
        // не JSON (например, 413 от nginx)
      }
      resolve({ status: xhr.status, body });
    };
    xhr.onerror = () => reject(new Error("Нет связи — файл не отправлен. Попробуйте ещё раз."));
    xhr.send(form);
  });
}

export function TeamPane({
  chatId,
  meId,
  meRole,
  people,
  onBack,
  alwaysBack = false,
  onRead,
  onListChanged,
  className,
}: {
  chatId: string;
  meId: string;
  meRole: TeamPerson["role"];
  /** активные сотрудники (для состава группы) */
  people: TeamPerson[];
  onBack: () => void;
  /** кнопка «к списку» и на широком экране (узкая страница замерщика) */
  alwaysBack?: boolean;
  /** чат прочитан — список и значок обновляются сразу */
  onRead: (chatId: string) => void;
  /** изменилось что-то для списка (отправили, переименовали, закрыли группу) */
  onListChanged: (closedChat?: boolean) => void;
  className?: string;
}) {
  const toast = useToast();
  const [page, setPage] = useState<TeamChatPage["chat"] | null>(null);
  const [byId, setById] = useState<Map<string, TeamMessageDTO>>(new Map());
  const [hasMore, setHasMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [recording, setRecording] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const scrollToEnd = useRef(true);
  const fileInput = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const draftId = useRef<string | null>(null);
  const marking = useRef(0);

  const messages = useMemo(() => [...byId.values()].sort((a, b) => a.seq - b.seq), [byId]);
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const apply = useCallback((r: TeamChatPage, mode: "replace" | "merge" | "prepend") => {
    setPage(r.chat);
    setById((prev) => {
      const next = mode === "replace" ? new Map<string, TeamMessageDTO>() : new Map(prev);
      for (const m of r.messages) next.set(m.id, m);
      return next;
    });
    if (mode !== "merge") setHasMore(r.hasMore);
  }, []);

  // открыт и виден — всё пришедшее прочитано
  const markRead = useCallback(async () => {
    const last = messagesRef.current[messagesRef.current.length - 1];
    if (!last || !page?.member || last.seq <= page.myLastReadSeq || last.seq <= marking.current) return;
    if (document.visibilityState !== "visible") return;
    marking.current = last.seq;
    const r = await markTeamReadAction({ chatId, seq: last.seq });
    if (r.ok) {
      setPage((p) => (p ? { ...p, myLastReadSeq: Math.max(p.myLastReadSeq, last.seq) } : p));
      onRead(chatId);
    }
  }, [chatId, page, onRead]);

  useEffect(() => {
    void markRead();
  }, [messages, markRead]);

  useEffect(() => {
    let cancelled = false;
    scrollToEnd.current = true;
    getJson<TeamChatPage>(`/api/team/chats/${chatId}`)
      .then((r) => {
        if (cancelled) return;
        setLoadError(null);
        apply(r, "replace");
      })
      .catch((e: unknown) => !cancelled && setLoadError(e instanceof Error ? e.message : "Не удалось открыть чат."));
    return () => {
      cancelled = true;
    };
  }, [chatId, apply]);

  const poll = useCallback(async () => {
    const list = messagesRef.current;
    const from = list.length ? list[Math.max(0, list.length - WINDOW)]!.seq - 1 : 0;
    const r = await getJson<TeamChatPage>(`/api/team/chats/${chatId}?from=${from}`);
    const last = list[list.length - 1];
    if (r.messages.some((m) => !last || m.seq > last.seq) && nearBottom.current) scrollToEnd.current = true;
    apply(r, "merge");
  }, [chatId, apply]);

  usePoll(poll, 4000);

  useLayoutEffect(() => {
    if (!scrollToEnd.current || !scroller.current || messages.length === 0) return;
    scroller.current.scrollTop = scroller.current.scrollHeight;
    scrollToEnd.current = false;
  }, [messages]);

  async function loadOlder() {
    const first = messages[0];
    if (!first) return;
    setOlderLoading(true);
    try {
      const el = scroller.current;
      const prevHeight = el?.scrollHeight ?? 0;
      const r = await getJson<TeamChatPage>(`/api/team/chats/${chatId}?before=${first.seq}`);
      apply(r, "prepend");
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
    if (prepared.type.startsWith("video/") && prepared.size > VIDEO_MAX) throw new Error("Видео больше 40 МБ — снимите покороче.");
    const form = new FormData();
    form.set("file", prepared);
    form.set("chatId", chatId);
    form.set("clientMsgId", clientMsgId);
    if (caption) form.set("caption", caption);
    setProgress(0);
    try {
      let r = await uploadWithProgress(form, setProgress);
      // этот адрес не обновляет вход сам: сессия истекла — обновляем любым запросом и повторяем
      if (r.status === 401) {
        await fetch("/api/team/unread", { cache: "no-store" });
        r = await uploadWithProgress(form, setProgress);
      }
      if (r.status === 413) throw new Error("Файл больше 40 МБ — такой отправить нельзя.");
      if (r.status < 200 || r.status >= 300) throw new Error(r.body.message ?? "Не удалось отправить файл.");
    } finally {
      setProgress(null);
    }
  }

  function sendVoice(voice: File) {
    setRecording(false);
    setSending(true);
    scrollToEnd.current = true;
    void (async () => {
      try {
        await sendFile(voice, "", crypto.randomUUID());
        await poll();
        onListChanged();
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
          const r = await sendTeamTextAction({ chatId, clientMsgId, text: value });
          if (!r.ok) {
            toast.show(r.fieldErrors?.text?.[0] ?? r.message, "error");
            return;
          }
        }
        draftId.current = null;
        setText("");
        await poll();
        onListChanged();
      } catch (e) {
        toast.show(e instanceof Error ? e.message : "Не удалось отправить.", "error");
      } finally {
        setSending(false);
      }
    })();
  }

  async function remove(m: TeamMessageDTO) {
    if (!window.confirm("Удалить сообщение? Его не увидит никто.")) return;
    const r = await deleteTeamMessageAction({ messageId: m.id });
    if (!r.ok) toast.show(r.message, "error");
    else {
      await poll();
      onListChanged();
    }
  }

  if (loadError) {
    return (
      <section className={cn("flex h-full flex-col items-center justify-center rounded-lg border border-rule bg-raised p-6 text-center", className)}>
        <p className="text-sm text-danger">{loadError}</p>
        <Button variant="ghost" className="mt-3" onClick={onBack}>
          ← К списку чатов
        </Button>
      </section>
    );
  }
  if (!page) {
    return (
      <section className={cn("flex h-full items-center justify-center rounded-lg border border-rule bg-raised", className)}>
        <Spinner className="size-6 text-muted" />
      </section>
    );
  }

  const meAdmin = meRole === "admin";
  const group = page.kind === "group";
  // задачу ставят руководитель и менеджеры; исполнители — активные руководитель и менеджеры этого чата
  const taskCandidates = page.members.filter((m) => m.active && m.role !== "measurer").map((m) => ({ id: m.id, name: m.name, role: m.role }));
  const canTask = page.canPost && meRole !== "measurer" && taskCandidates.length > 0;
  const showMic = canRecordVoice() && !text.trim() && !file;
  const subtitle = group
    ? `${page.members.length} ${page.members.length % 10 === 1 && page.members.length % 100 !== 11 ? "участник" : page.members.length % 10 >= 2 && page.members.length % 10 <= 4 && (page.members.length % 100 < 12 || page.members.length % 100 > 14) ? "участника" : "участников"}`
    : page.peer
      ? `${TEAM_ROLE_LABEL[page.peer.role]}${page.peer.active ? "" : " · отключён"}`
      : "";

  return (
    <section className={cn("flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-rule bg-raised", className)} aria-label={`Чат: ${page.title}`}>
      <header className="flex items-center gap-3 border-b border-rule px-3 py-2.5 sm:px-4">
        <button type="button" onClick={onBack} className={cn("inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken", !alwaysBack && "lg:hidden")} aria-label="К списку чатов">
          ←
        </button>
        <PersonAvatar name={page.title} group={group} className="hidden sm:inline-flex" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{page.title}</div>
          {group ? (
            <div className="truncate text-xs text-muted" title={page.members.map((m) => m.name).join(", ")}>
              {subtitle}: {page.members.map((m) => m.name.split(" ")[0]).join(", ")}
            </div>
          ) : (
            <div className="text-xs text-muted">{subtitle}</div>
          )}
        </div>
        {canTask ? (
          <Button size="sm" variant="secondary" onClick={() => setTaskOpen(true)}>
            + Задача
          </Button>
        ) : null}
        {page.canManage ? (
          <Button size="sm" variant="ghost" onClick={() => setGroupOpen(true)} title="Название и участники группы">
            Участники
          </Button>
        ) : null}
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
        {messages.length === 0 ? <p className="py-10 text-center text-sm text-subtle">Сообщений пока нет — напишите первым.</p> : null}
        {messages.map((m, i) => {
          const day = dayLabel(m.at);
          const prev = messages[i - 1];
          const newDay = !prev || dayLabel(prev.at) !== day;
          // имя автора — в группе, у первого из подряд идущих сообщений одного человека
          const showAuthor = group && (!prev || newDay || prev.authorId !== m.authorId || prev.kind === "system");
          return (
            <Fragment key={m.id}>
              {newDay ? (
                <div className="flex justify-center py-1">
                  <span className="rounded-pill bg-raised px-3 py-0.5 text-xs font-medium text-muted shadow-sm">{day}</span>
                </div>
              ) : null}
              <TeamBubble
                m={m}
                meId={meId}
                meAdmin={meAdmin}
                showAuthor={showAuthor}
                read={m.seq <= page.readUpTo}
                canDelete={m.authorId === meId || (meAdmin && group)}
                onDelete={remove}
                onChanged={() => void poll()}
              />
            </Fragment>
          );
        })}
      </div>

      {page.canPost ? (
        <form
          className="border-t border-rule p-2.5 sm:p-3"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          {file ? (
            <div className="mb-2 flex items-center gap-2 rounded-md bg-sunken px-3 py-1.5 text-xs">
              <span className="min-w-0 flex-1 truncate">📎 {file.name}</span>
              {progress !== null ? <span className="tabular-nums text-muted">{progress}%</span> : null}
              <button
                type="button"
                disabled={sending}
                onClick={() => {
                  setFile(null);
                  if (fileInput.current) fileInput.current.value = "";
                }}
                className="text-muted hover:text-ink disabled:opacity-40"
                aria-label="Убрать файл"
              >
                ✕
              </button>
            </div>
          ) : progress !== null ? (
            <div className="mb-2 rounded-md bg-sunken px-3 py-1.5 text-xs text-muted">Отправка… {progress}%</div>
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
                accept={ACCEPT}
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
                aria-label="Прикрепить фото, видео или файл"
                title="Фото, видео (до 40 МБ), PDF, документ"
              >
                📎
              </button>
              <label htmlFor={`team-composer-${chatId}`} className="sr-only">
                Сообщение
              </label>
              <textarea
                ref={composer}
                id={`team-composer-${chatId}`}
                value={text}
                onChange={(e) => {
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
                maxLength={TEXT_MAX}
                placeholder={file ? "Подпись (необязательно)" : "Сообщение"}
                className="max-h-40 min-h-11 min-w-0 flex-1 resize-none rounded-md border border-rule bg-canvas px-3.5 py-2.5 text-ink placeholder:text-subtle focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25 [field-sizing:content]"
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
      ) : (
        <div className="border-t border-rule px-4 py-3 text-sm text-muted">
          {page.archived ? "Группа закрыта — переписка только для чтения." : page.kind === "direct" ? "Сотрудник отключён — написать ему нельзя." : "Вас нет в этой группе."}
        </div>
      )}

      {taskOpen ? (
        <TaskDialog
          open
          onClose={() => setTaskOpen(false)}
          chatId={chatId}
          candidates={taskCandidates}
          defaultAssigneeIds={group ? [] : taskCandidates.filter((c) => c.id !== meId).map((c) => c.id).slice(0, 1)}
          onCreated={() => {
            scrollToEnd.current = true;
            void poll();
            onListChanged();
          }}
        />
      ) : null}
      {groupOpen && page.canManage ? (
        <GroupDialog
          open
          onClose={() => setGroupOpen(false)}
          people={people}
          meId={meId}
          group={{ id: page.id, title: page.title, members: page.members.map((m) => ({ id: m.id, name: m.name, role: m.role })) }}
          onSaved={() => {
            void poll();
            onListChanged(true);
          }}
        />
      ) : null}
    </section>
  );
}
