"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { applyChatLocationAction } from "@/app/(crm)/inbox/actions";
import { buttonClass } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { ImageLightbox } from "@/components/ui/zoom-image";
import { mapsLinks } from "@/lib/chat/maps";
import { isImageMime } from "@/lib/chat/media-types";
import { STATUS_LABEL } from "@/lib/chat/status";
import { PURGED_MEDIA_TEXT } from "@/lib/domain/file-retention";
import { cn } from "@/lib/cn";
import type { MessageDTO } from "@/lib/server/dal/chats";
import { fileSize, linkify, timeOf } from "./format";
import { VoiceNote } from "./voice-note";

const MEDIA_PROBLEM: Record<string, string> = {
  pending: "Файл загружается…",
  failed: "Файл не удалось получить",
  too_large: "Файл слишком большой — не сохранён",
  rejected: "Файл отклонён проверкой безопасности",
  expired: "Файл больше недоступен: срок хранения истёк",
  purged: PURGED_MEDIA_TEXT,
};

function Ticks({ status, error }: { status: MessageDTO["status"]; error: string | null }) {
  if (!status) return null;
  const label = STATUS_LABEL[status];
  if (status === "pending") {
    return (
      <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2} aria-label={label}>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 8v4l2.5 2" />
      </svg>
    );
  }
  if (status === "failed" || status === "unknown") {
    return (
      <span className="font-bold text-danger" title={error ?? label} aria-label={label}>
        !
      </span>
    );
  }
  const double = status === "delivered" || status === "read";
  return (
    <svg
      viewBox="0 0 28 24"
      className={cn("h-3.5 w-4", status === "read" ? "text-accent" : "")}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label={label}
    >
      <title>{label}</title>
      <path d="M2 13l5 5L18 6" />
      {double ? <path d="M11 17l1 1L23 6" /> : null}
    </svg>
  );
}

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

/** Фото в переписке: нажатие открывает его на весь экран поверх чата (с увеличением), а не в новой вкладке. */
function ChatImage({ src, alt, sticker }: { src: string; alt: string; sticker: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="block cursor-zoom-in" aria-label={`${alt} — открыть`}>
        {/* eslint-disable-next-line @next/next/no-img-element -- файл по временной ссылке хранилища, оптимизатор Next не нужен */}
        <img src={src} alt={alt} loading="lazy" className={cn("rounded-md bg-black/5 object-cover", sticker ? "size-32" : "max-h-80 min-h-24 w-full max-w-xs")} />
      </button>
      {open ? <ImageLightbox src={src} alt={alt} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function MediaBlock({ m }: { m: MessageDTO }) {
  const media = m.media!;
  const src = `/api/chats/media/${m.id}`;
  if (media.status !== "stored") {
    return <div className="rounded-md bg-black/5 px-3 py-2 text-sm text-muted dark:bg-white/5">{MEDIA_PROBLEM[media.status] ?? "Файл недоступен"}</div>;
  }
  if (m.type === "image" && isImageMime(media.mime)) {
    // стикеры WhatsApp — webp: показываем небольшими
    const sticker = media.mime === "image/webp";
    return <ChatImage src={src} sticker={sticker} alt={sticker ? "Стикер" : m.direction === "in" ? "Фото от клиента" : "Отправленное фото"} />;
  }
  if (m.type === "video") {
    return <video controls preload="none" src={src} className="max-h-80 w-full max-w-xs rounded-md bg-black" />;
  }
  if (m.type === "audio") {
    // голосовые WhatsApp и записанные в CRM — ogg/opus; mp3 и прочее — «аудиофайл»
    return <VoiceNote src={src} voice={media.mime === "audio/ogg"} out={m.direction === "out"} />;
  }
  const vcard = m.type === "vcard";
  const sticker = m.type === "image" && media.filename?.endsWith(".was");
  return (
    <div className="flex items-center gap-3 rounded-md bg-black/5 px-3 py-2 dark:bg-white/5">
      <span className="text-2xl" aria-hidden="true">
        {vcard ? "👤" : sticker ? "🙂" : "📄"}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold">{vcard ? "Контакт" : sticker ? "Стикер" : (media.filename ?? "Документ")}</div>
        <div className="text-xs text-subtle">{fileSize(media.size)}</div>
      </div>
      {sticker ? null : (
        <a href={vcard ? `${src}?download=1` : src} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-accent hover:underline">
          {vcard ? "Скачать" : "Открыть"}
        </a>
      )}
    </div>
  );
}

function LocationBlock({ m, dealId, canApply }: { m: MessageDTO; dealId: string | null; canApply: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const loc = m.location!;
  const links = mapsLinks(loc.lat, loc.lng);
  return (
    <div className="space-y-2">
      <div className="flex items-start gap-2">
        <span className="text-xl" aria-hidden="true">
          📍
        </span>
        <div className="text-sm">
          <div className="font-semibold">Геолокация</div>
          <div className="text-xs text-subtle">
            {loc.lat.toFixed(6)}, {loc.lng.toFixed(6)}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <a href={links.twoGis} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "sm")}>
          2ГИС
        </a>
        <a href={links.google} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "sm")}>
          Google Карты
        </a>
        {dealId && canApply ? (
          <button
            type="button"
            disabled={pending}
            className={buttonClass("primary", "sm")}
            onClick={() =>
              start(async () => {
                const r = await applyChatLocationAction({ messageId: m.id, dealId });
                if (!r.ok) toast.show(r.message, "error");
                else {
                  toast.show(`Точка замера записана в сделку №${r.data.dealNumber}`, "success");
                  router.refresh();
                }
              })
            }
          >
            Сделать точкой замера
          </button>
        ) : null}
      </div>
    </div>
  );
}

const UNSUPPORTED_TEXT = "Сообщение такого вида CRM не показывает (например, опрос) — откройте его в WhatsApp на телефоне.";

export function MessageBubble({
  m,
  quoted,
  dealId,
  canApplyLocation,
  onReply,
}: {
  m: MessageDTO;
  quoted: MessageDTO | null;
  dealId: string | null;
  canApplyLocation: boolean;
  onReply?: (m: MessageDTO) => void;
}) {
  if (m.type === "system") {
    return <div className="mx-auto max-w-md rounded-pill bg-sunken px-3 py-1 text-center text-xs text-muted">{m.body ?? "Системное сообщение"}</div>;
  }
  if (m.type === "missing_call") {
    return (
      <div className="mx-auto w-fit rounded-pill bg-warning-soft px-3 py-1 text-center text-xs font-medium text-warning">
        Пропущенный звонок в WhatsApp · {timeOf(m.at)}
      </div>
    );
  }

  const out = m.direction === "out";
  const failed = m.status === "failed" || m.status === "unknown";
  const author = out ? (m.origin === "ai" ? "✦ ИИ" : (m.senderName ?? (m.origin === "app_echo" ? "С телефона" : null))) : null;

  return (
    <div className={cn("group flex", out ? "justify-end" : "justify-start")}>
      <div className="relative max-w-[85%] sm:max-w-[70%]">
        <div
          className={cn(
            "rounded-lg px-3 py-2 text-[15px] leading-snug shadow-sm",
            out ? "rounded-br-xs bg-accent-soft text-ink" : "rounded-bl-xs border border-rule bg-raised text-ink",
            failed && "ring-1 ring-danger/50",
          )}
        >
          {quoted ? (
            <div className="mb-1.5 border-l-2 border-accent pl-2 text-xs text-muted">
              <div className="line-clamp-2">{quoted.body ?? (quoted.media ? "Файл" : quoted.location ? "Геолокация" : "Сообщение")}</div>
            </div>
          ) : null}
          {m.type === "template" ? <div className="mb-1 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Шаблон</div> : null}

          {m.media ? <MediaBlock m={m} /> : null}
          {m.type === "audio" && m.transcript ? (
            <div className="mt-1.5 max-w-xs whitespace-pre-wrap break-words text-sm italic text-muted" title="Расшифровка голосового (ИИ)">
              {m.transcript}
            </div>
          ) : null}
          {m.location ? <LocationBlock m={m} dealId={dealId} canApply={canApplyLocation} /> : null}
          {m.type === "unsupported" || m.type === "unknown" ? <div className="text-sm italic text-muted">{UNSUPPORTED_TEXT}</div> : null}
          {m.body && !(m.type === "geo" && m.location) ? (
            <div className={cn(m.media && "mt-1.5", m.deleted && "text-muted line-through")}>
              <RichText text={m.body} />
            </div>
          ) : null}

          <div className="mt-1 flex items-center justify-end gap-1.5 text-[11px] text-subtle">
            {author ? <span className="mr-auto truncate">{author}</span> : null}
            {m.deleted ? <span className="font-medium">удалено</span> : m.editedFrom !== null ? <span title={`Было: ${m.editedFrom}`}>изменено</span> : null}
            <span>{timeOf(m.at)}</span>
            {out ? <Ticks status={m.status} error={m.errorText} /> : null}
          </div>
        </div>
        {failed ? <div className="mt-1 text-right text-xs text-danger">{m.status === "unknown" ? STATUS_LABEL.unknown : (m.errorText ?? STATUS_LABEL.failed)}</div> : null}
        {onReply && m.externalId && !out ? (
          <button
            type="button"
            onClick={() => onReply(m)}
            className="absolute -right-9 top-1 hidden size-7 items-center justify-center rounded-pill text-muted hover:bg-sunken group-hover:inline-flex"
            aria-label="Ответить на это сообщение"
            title="Ответить"
          >
            ↩
          </button>
        ) : null}
      </div>
    </div>
  );
}
