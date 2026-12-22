"use client";

import { useState, useTransition } from "react";
import { completeTaskAction, reopenTaskAction } from "@/app/(crm)/tasks/actions";
import { cancelTeamTaskAction } from "@/app/(crm)/team/actions";
import { dueLabelFor } from "@/components/deal/tasks-panel";
import { fileSize, linkify, timeOf } from "@/components/inbox/format";
import { VoiceNote } from "@/components/inbox/voice-note";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { ImageLightbox } from "@/components/ui/zoom-image";
import { cn } from "@/lib/cn";
import { CHAT_FILE_RETENTION_DAYS, CHAT_VIDEO_RETENTION_DAYS } from "@/lib/domain/file-retention";
import type { TeamMessageDTO, TeamTaskDTO } from "@/lib/server/dal/team-chat";

const MODE_LABEL: Record<TeamTaskDTO["mode"], string> = { single: "Задача", shared: "Общая задача", each: "Задача каждому" };

function RichText({ text }: { text: string }) {
  return (
    <span className="whitespace-pre-wrap break-words">
      {linkify(text).map((p, i) =>
        p.kind === "link" ? (
          <a key={i} href={p.value} target="_blank" rel="noopener noreferrer nofollow" className="text-accent underline underline-offset-2">
            {p.value}
          </a>
        ) : (
          <span key={i}>{p.value}</span>
        ),
      )}
    </span>
  );
}

function Photo({ src, alt }: { src: string; alt: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="block cursor-zoom-in" aria-label={`${alt} — открыть`}>
        {/* eslint-disable-next-line @next/next/no-img-element -- файл по временной ссылке хранилища, оптимизатор Next не нужен */}
        <img src={src} alt={alt} loading="lazy" className="max-h-80 min-h-24 w-full max-w-xs rounded-md bg-black/5 object-cover" />
      </button>
      {open ? <ImageLightbox src={src} alt={alt} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function Media({ m, out }: { m: TeamMessageDTO; out: boolean }) {
  const media = m.media!;
  const src = `/api/team/media/${m.id}`;
  if (media.status === "expired") {
    const days = media.kind === "video" ? CHAT_VIDEO_RETENTION_DAYS : CHAT_FILE_RETENTION_DAYS;
    return <div className="rounded-md bg-black/5 px-3 py-2 text-sm text-muted dark:bg-white/5">Файл удалён: срок хранения истёк ({days} дней)</div>;
  }
  if (media.status !== "stored") return null;
  if (media.kind === "image") return <Photo src={src} alt={out ? "Отправленное фото" : "Фото"} />;
  if (media.kind === "video") return <video controls preload="metadata" playsInline src={src} className="max-h-80 w-full max-w-xs rounded-md bg-black" />;
  if (media.kind === "audio") return <VoiceNote src={src} voice={media.mime === "audio/ogg"} out={out} />;
  return (
    <div className="flex items-center gap-3 rounded-md bg-black/5 px-3 py-2 dark:bg-white/5">
      <span className="text-2xl" aria-hidden="true">
        📄
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold">{media.name ?? "Документ"}</div>
        <div className="text-xs text-subtle">{fileSize(media.size)}</div>
      </div>
      <a href={src} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-accent hover:underline">
        Открыть
      </a>
    </div>
  );
}

function Ticks({ read }: { read: boolean }) {
  const label = read ? "Прочитано" : "Отправлено";
  return (
    <svg viewBox="0 0 28 24" className={cn("h-3.5 w-4", read && "text-accent")} fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-label={label}>
      <title>{label}</title>
      <path d="M2 13l5 5L18 6" />
      {read ? <path d="M11 17l1 1L23 6" /> : null}
    </svg>
  );
}

/** Задача в чате: кому, срок, кто выполнил. Исполнитель отмечает «Выполнено»; постановщик и руководитель — «Отменить». */
function TaskCard({ task, meId, meAdmin, onChanged }: { task: TeamTaskDTO; meId: string; meAdmin: boolean; onChanged: () => void }) {
  const toast = useToast();
  const [pending, start] = useTransition();
  const mine = task.items.find((i) => i.assigneeId === meId) ?? null;
  const open = task.items.filter((i) => i.status === "open");
  const done = task.items.filter((i) => i.status === "done");
  const cancelled = task.items.length > 0 && task.items.every((i) => i.status === "cancelled");
  const finished = open.length === 0 && !cancelled;
  const due = dueLabelFor(task.dueAt);
  const canCancel = open.length > 0 && (task.createdBy === meId || meAdmin);

  function run(fn: () => Promise<{ ok: boolean; message?: string }>, success?: string) {
    start(async () => {
      const r = await fn();
      if (!r.ok) toast.show(r.message ?? "Не получилось.", "error");
      else {
        if (success) toast.show(success, "success");
        onChanged();
      }
    });
  }

  return (
    <div className="min-w-56 space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">
        <span aria-hidden="true">✅</span>
        {MODE_LABEL[task.mode]}
        {cancelled ? <Badge tone="neutral">Отменена</Badge> : finished ? <Badge tone="success">Выполнена</Badge> : <Badge tone={due.tone}>{due.text}</Badge>}
      </div>
      <div className={cn("font-semibold", (cancelled || finished) && "text-muted line-through")}>{task.title}</div>
      {task.description ? <div className="whitespace-pre-wrap break-words text-sm text-muted">{task.description}</div> : null}
      <ul className="space-y-1 text-sm">
        {task.items.map((i) => (
          <li key={i.taskId} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={cn(
                "inline-flex size-4 shrink-0 items-center justify-center rounded-pill border text-[10px]",
                i.status === "done" ? "border-success bg-success text-white" : i.status === "cancelled" ? "border-rule text-subtle" : "border-rule-strong",
              )}
            >
              {i.status === "done" ? "✓" : i.status === "cancelled" ? "–" : ""}
            </span>
            <span className={cn("min-w-0 flex-1 truncate", i.status !== "open" && "text-muted")}>
              {i.assigneeId === meId ? "Вы" : i.assigneeName}
              {task.mode === "shared" && i.status === "done" && i.completedByName ? (
                <span className="text-xs text-subtle"> · выполнил(а) {i.completedByName}</span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {task.mode === "each" && task.items.length > 1 ? (
        <div className="text-xs text-subtle">
          Выполнили {done.length} из {task.items.length}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2 pt-0.5">
        {mine && mine.status === "open" ? (
          <Button
            size="sm"
            loading={pending}
            onClick={() => run(() => completeTaskAction({ taskId: mine.taskId, version: mine.version }), task.mode === "shared" ? "Задача закрыта у всех" : "Выполнено")}
          >
            Выполнено
          </Button>
        ) : null}
        {mine && mine.status === "done" ? (
          <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => reopenTaskAction({ taskId: mine.taskId, version: mine.version }))}>
            Вернуть в работу
          </Button>
        ) : null}
        {canCancel ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              if (!window.confirm("Отменить задачу у всех исполнителей?")) return;
              run(() => cancelTeamTaskAction({ teamTaskId: task.id }), "Задача отменена");
            }}
          >
            Отменить
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function TeamBubble({
  m,
  meId,
  meAdmin,
  showAuthor,
  read,
  canDelete,
  onDelete,
  onChanged,
}: {
  m: TeamMessageDTO;
  meId: string;
  meAdmin: boolean;
  /** имя автора над сообщением (в группе, у чужих сообщений) */
  showAuthor: boolean;
  /** своё сообщение прочитали остальные */
  read: boolean;
  canDelete: boolean;
  onDelete: (m: TeamMessageDTO) => void;
  onChanged: () => void;
}) {
  // на телефоне наведения нет: нажатие на своё сообщение показывает «Удалить»
  const [actions, setActions] = useState(false);
  if (m.kind === "system") {
    return <div className="mx-auto w-fit max-w-md rounded-pill bg-raised px-3 py-1 text-center text-xs text-muted shadow-sm">{m.body ?? "Системное сообщение"}</div>;
  }
  const out = m.authorId === meId;
  const deletable = canDelete && !m.deleted && (m.kind === "text" || m.kind === "media");
  return (
    <div className={cn("group flex", out ? "justify-end" : "justify-start")} data-testid="team-message">
      <div className="relative max-w-[85%] sm:max-w-[70%]">
        <div
          onClick={(e) => {
            if (!deletable || (e.target as HTMLElement).closest("a, button, video, audio, input")) return;
            setActions((v) => !v);
          }}
          className={cn(
            "rounded-lg px-3 py-2 text-[15px] leading-snug shadow-sm",
            out ? "rounded-br-xs bg-accent-soft text-ink" : "rounded-bl-xs border border-rule bg-raised text-ink",
          )}
        >
          {showAuthor && !out ? <div className="mb-0.5 text-xs font-semibold text-accent">{m.authorName ?? "Сотрудник"}</div> : null}
          {m.deleted ? (
            <div className="text-sm italic text-muted">Сообщение удалено</div>
          ) : (
            <>
              {m.task ? <TaskCard task={m.task} meId={meId} meAdmin={meAdmin} onChanged={onChanged} /> : null}
              {m.media ? <Media m={m} out={out} /> : null}
              {m.body && m.kind !== "task" ? (
                <div className={cn(m.media && "mt-1.5")}>
                  <RichText text={m.body} />
                </div>
              ) : null}
            </>
          )}
          <div className="mt-1 flex items-center justify-end gap-1.5 text-[11px] text-subtle">
            <span>{timeOf(m.at)}</span>
            {out && !m.deleted ? <Ticks read={read} /> : null}
          </div>
        </div>
        {deletable && actions ? (
          <div className={cn("mt-1 flex", out ? "justify-end" : "justify-start")}>
            <button type="button" onClick={() => onDelete(m)} className="rounded-pill border border-rule bg-raised px-3 py-1 text-xs font-medium text-danger hover:bg-danger-soft">
              Удалить
            </button>
          </div>
        ) : null}
        {deletable ? (
          <button
            type="button"
            onClick={() => onDelete(m)}
            className={cn(
              "absolute top-1 hidden size-7 items-center justify-center rounded-pill text-muted hover:bg-sunken hover:text-danger group-hover:inline-flex group-focus-within:inline-flex",
              out ? "-left-9" : "-right-9",
            )}
            aria-label="Удалить сообщение"
            title="Удалить сообщение"
          >
            🗑
          </button>
        ) : null}
      </div>
    </div>
  );
}
