"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { deleteChatTemplateAction, saveChatTemplateAction } from "@/app/(crm)/inbox/actions";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import type { ChatTemplateDTO } from "@/lib/server/dal/chat-templates";
import { CHAT_TEMPLATE_BODY_MAX, CHAT_TEMPLATE_TITLE_MAX } from "@/lib/validation/chats";
import { ChatLibrary } from "./chat-library";
import { getJson } from "./poll";

type Draft = { id?: string; version?: number; title: string; body: string };

/**
 * Скрипты в переписке: заготовленные ответы (адрес, реквизиты, «как проехать»). Нажал — текст встал в поле сообщения,
 * его можно поправить и отправить. Добавить скрипт может любой сотрудник; править и удалять — автор или руководитель.
 * Открывается кнопкой у поля сообщения или символом «/» в пустом поле. Вкладка «Файлы» — фото и видео образцов
 * из раздела «Файлы»: отметить и отправить клиенту.
 */
export function ChatTemplates({
  threadId,
  onClose,
  onPick,
  onFilesSent,
  currentText,
}: {
  threadId: string;
  /** файлы из раздела «Файлы» ушли клиенту — обновить переписку */
  onFilesSent: () => void;
  /** панель монтируется при открытии и убирается при закрытии — поиск и форма каждый раз чистые */
  onClose: () => void;
  onPick: (body: string) => void;
  /** текст в поле сообщения — можно сохранить его как новый скрипт */
  currentText: string;
}) {
  const toast = useToast();
  const [items, setItems] = useState<ChatTemplateDTO[] | null>(null);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tab, setTab] = useState<"texts" | "files">("texts");
  const [pending, startTransition] = useTransition();
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  async function load() {
    try {
      setItems((await getJson<{ items: ChatTemplateDTO[] }>("/api/chats/templates")).items);
    } catch {
      setItems([]);
      toast.show("Не удалось загрузить скрипты", "error");
    }
  }

  useEffect(() => {
    let alive = true;
    getJson<{ items: ChatTemplateDTO[] }>("/api/chats/templates").then(
      (r) => {
        if (alive) setItems(r.items);
      },
      () => {
        if (!alive) return;
        setItems([]);
        toast.show("Не удалось загрузить скрипты", "error");
      },
    );
    requestAnimationFrame(() => search.current?.focus());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onDown = (e: PointerEvent) => {
      // кнопка «Скрипты» сама закрывает панель — её нажатие не считаем «мимо»
      const target = e.target as Element;
      if (panel.current && !panel.current.contains(target) && !target.closest?.("[data-scripts-toggle]")) onClose();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      alive = false;
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
    // один раз при открытии панели
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!items) return [];
    return q ? items.filter((t) => t.title.toLowerCase().includes(q) || t.body.toLowerCase().includes(q)) : items;
  }, [items, query]);

  function save() {
    if (!draft) return;
    startTransition(async () => {
      const r = await saveChatTemplateAction({ id: draft.id, version: draft.version, title: draft.title, body: draft.body });
      if (!r.ok) {
        toast.show(r.fieldErrors?.title?.[0] ?? r.fieldErrors?.body?.[0] ?? r.message, "error");
        return;
      }
      toast.show(draft.id ? "Скрипт сохранён" : "Скрипт добавлен", "success");
      setDraft(null);
      await load();
    });
  }

  function remove(t: ChatTemplateDTO) {
    if (!window.confirm(`Удалить скрипт «${t.title}»? Он пропадёт у всех сотрудников.`)) return;
    startTransition(async () => {
      const r = await deleteChatTemplateAction({ id: t.id });
      if (!r.ok) toast.show(r.message, "error");
      await load();
    });
  }

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label="Скрипты"
      className="absolute inset-x-2.5 bottom-full z-30 mb-2 flex max-h-[min(28rem,70dvh)] flex-col overflow-hidden rounded-lg border border-rule bg-raised shadow-lg sm:inset-x-3"
    >
      {draft ? (
        <form
          className="space-y-3 overflow-y-auto p-3"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <div className="text-sm font-semibold">{draft.id ? "Изменить скрипт" : "Новый скрипт"}</div>
          <Input
            aria-label="Название"
            placeholder="Название — например, «Адрес шоурума»"
            value={draft.title}
            maxLength={CHAT_TEMPLATE_TITLE_MAX}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            autoFocus
          />
          <Textarea
            aria-label="Текст"
            placeholder={"Здравствуйте, {имя}! Наш шоурум: …"}
            rows={6}
            value={draft.body}
            maxLength={CHAT_TEMPLATE_BODY_MAX}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          />
          <p className="text-xs text-subtle">{"{имя}"} в тексте заменится на имя клиента. Скрипт увидят все сотрудники.</p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" loading={pending} disabled={!draft.title.trim() || !draft.body.trim()}>
              Сохранить
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setDraft(null)}>
              Отмена
            </Button>
          </div>
        </form>
      ) : (
        <>
          <div role="tablist" aria-label="Скрипты" className="flex border-b border-rule text-sm">
            {(
              [
                ["texts", "Тексты"],
                ["files", "Файлы"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={cn("flex-1 px-3 py-2 font-semibold", tab === key ? "border-b-2 border-accent text-ink" : "text-muted hover:text-ink")}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === "files" ? (
            <ChatLibrary
              threadId={threadId}
              onSent={() => {
                onFilesSent();
                onClose();
              }}
            />
          ) : (
          <>
          <div className="border-b border-rule p-2">
            <Input
              ref={search}
              aria-label="Найти скрипт"
              placeholder="Найти скрипт"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && filtered[0]) {
                  e.preventDefault();
                  onPick(filtered[0].body);
                }
              }}
            />
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {items === null ? (
              <li className="p-4 text-sm text-subtle">Загружаю…</li>
            ) : filtered.length === 0 ? (
              <li className="p-4 text-sm text-subtle">{items.length ? "Ничего не нашлось" : "Скриптов пока нет — добавьте первый: адрес, реквизиты, как проехать."}</li>
            ) : (
              filtered.map((t) => (
                <li key={t.id} className="group flex items-start gap-1 border-b border-rule last:border-b-0">
                  <button type="button" onClick={() => onPick(t.body)} className="min-w-0 flex-1 px-3 py-2.5 text-left hover:bg-sunken" title="Вставить в сообщение">
                    <div className="truncate text-sm font-semibold">{t.title}</div>
                    <div className="line-clamp-2 whitespace-pre-line text-xs text-muted">{t.body}</div>
                  </button>
                  {t.canEdit ? (
                    <div className={cn("flex shrink-0 gap-0.5 py-2 pr-2")}>
                      <button
                        type="button"
                        onClick={() => setDraft({ id: t.id, version: t.version, title: t.title, body: t.body })}
                        className="rounded-sm px-2 py-1 text-xs text-muted hover:bg-sunken hover:text-ink"
                        aria-label={`Изменить скрипт «${t.title}»`}
                      >
                        Изменить
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(t)}
                        disabled={pending}
                        className="rounded-sm px-2 py-1 text-xs text-muted hover:bg-sunken hover:text-danger"
                        aria-label={`Удалить скрипт «${t.title}»`}
                      >
                        ✕
                      </button>
                    </div>
                  ) : null}
                </li>
              ))
            )}
          </ul>
          <div className="flex flex-wrap gap-2 border-t border-rule p-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => setDraft({ title: "", body: "" })}>
              + Добавить скрипт
            </Button>
            {currentText.trim() ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft({ title: "", body: currentText.trim().slice(0, CHAT_TEMPLATE_BODY_MAX) })}>
                Сохранить текст из поля как скрипт
              </Button>
            ) : null}
          </div>
          </>
          )}
        </>
      )}
    </div>
  );
}
