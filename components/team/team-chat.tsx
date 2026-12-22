"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { shortWhen } from "@/components/inbox/format";
import { getJson, usePoll } from "@/components/inbox/poll";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import type { TeamChatRowDTO } from "@/lib/server/dal/team-chat";
import { GroupDialog, NewChatDialog, PersonAvatar, type TeamPerson } from "./team-dialogs";
import { TeamPane } from "./team-pane";
import { setTeamUnread } from "./team-unread-badge";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function ChatRow({ c, active, meId, onOpen }: { c: TeamChatRowDTO; active: boolean; meId: string; onOpen: () => void }) {
  const unread = c.unread > 0;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? "true" : undefined}
        className={cn("flex w-full gap-3 px-3 py-3 text-left transition-colors sm:px-4", active ? "bg-accent-soft" : "hover:bg-sunken")}
      >
        <PersonAvatar name={c.title} group={c.kind === "group"} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className={cn("min-w-0 flex-1 truncate", unread ? "font-bold" : "font-semibold")}>
              {c.title}
              {c.kind === "direct" && !c.peerActive ? <span className="font-normal text-subtle"> (отключён)</span> : null}
            </span>
            {c.lastMessageAt ? <span className={cn("shrink-0 text-xs", unread ? "font-semibold text-accent" : "text-subtle")}>{shortWhen(c.lastMessageAt)}</span> : null}
          </div>
          <div className="flex items-center gap-2">
            <span className={cn("min-w-0 flex-1 truncate text-sm", unread ? "text-ink" : "text-muted")}>
              {c.preview ? `${c.lastAuthorId === meId ? "Вы: " : ""}${c.preview}` : c.kind === "group" ? "Группа" : "Нет сообщений"}
            </span>
            {unread ? (
              <span className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-pill bg-accent px-1.5 text-[11px] font-bold leading-5 text-accent-fg" aria-label={`Непрочитанных: ${c.unread}`}>
                {c.unread > 99 ? "99+" : c.unread}
              </span>
            ) : null}
          </div>
        </div>
      </button>
    </li>
  );
}

/**
 * Внутренний чат команды: слева список (личные и группы), справа переписка. Опрос: список — раз в 10 с,
 * открытый чат — раз в 4 с. Выбранный чат — в адресе (?c=…): «назад» на телефоне возвращает к списку.
 */
export function TeamChat({
  initialChats,
  meId,
  meRole,
  people,
  basePath = "/team",
  narrow = false,
  className,
}: {
  initialChats: TeamChatRowDTO[];
  meId: string;
  meRole: TeamPerson["role"];
  /** активные сотрудники — написать коллеге, состав группы */
  people: TeamPerson[];
  /** «/team» в CRM, «/m/team» у замерщика */
  basePath?: string;
  /** узкая страница (раздел замерщика): список и переписка по очереди и на компьютере */
  narrow?: boolean;
  className?: string;
}) {
  const toast = useToast();
  const params = useSearchParams();
  const raw = params.get("c");
  const selected = raw && UUID_RE.test(raw) ? raw : null;
  const [chats, setChats] = useState(initialChats);
  const [query, setQuery] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);

  const refresh = useCallback(async () => {
    const r = await getJson<{ items: TeamChatRowDTO[]; unread: number }>("/api/team/chats");
    setChats(r.items);
    setTeamUnread(r.unread);
  }, []);

  useEffect(() => {
    setTeamUnread(initialChats.reduce((s, c) => s + c.unread, 0));
  }, [initialChats]);

  usePoll(refresh, 10_000);

  const open = (id: string | null) => window.history.pushState(null, "", id ? `${basePath}?c=${id}` : basePath);

  const onRead = useCallback((id: string) => {
    setChats((prev) => {
      const next = prev.map((c) => (c.id === id ? { ...c, unread: 0 } : c));
      setTeamUnread(next.reduce((s, c) => s + c.unread, 0));
      return next;
    });
  }, []);

  const onListChanged = useCallback(() => {
    refresh().catch((e: unknown) => toast.show(e instanceof Error ? e.message : "Не удалось обновить список.", "error"));
  }, [refresh, toast]);

  const q = query.trim().toLowerCase();
  const shown = q ? chats.filter((c) => c.title.toLowerCase().includes(q)) : chats;

  return (
    <div className={cn("grid gap-4", !narrow && "lg:grid-cols-[minmax(280px,360px)_minmax(0,1fr)]", className ?? "h-[calc(100dvh-11rem)] lg:h-[calc(100dvh-4.5rem)]")}>
      <h1 className="sr-only">Чат команды</h1>
      <aside className={cn("min-h-0 flex-col overflow-hidden rounded-lg border border-rule bg-raised", selected ? (narrow ? "hidden" : "hidden lg:flex") : "flex")}>
        <div className="space-y-2 border-b border-rule p-3">
          <div className="flex items-center gap-2">
            <h2 className="flex-1 font-display text-lg font-semibold">Чат команды</h2>
            {meRole === "admin" ? (
              <Button size="sm" variant="ghost" onClick={() => setGroupOpen(true)}>
                + Группа
              </Button>
            ) : null}
            <Button size="sm" onClick={() => setNewOpen(true)}>
              Написать
            </Button>
          </div>
          {chats.length > 6 ? (
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Поиск по имени или группе"
              aria-label="Поиск чата"
              maxLength={64}
              className="w-full rounded-pill border border-rule bg-canvas px-4 py-2 text-ink placeholder:text-subtle focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
            />
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {shown.length === 0 ? (
            <EmptyState
              title={q ? "Ничего не найдено" : "Чатов пока нет"}
              text={q ? undefined : meRole === "admin" ? "Нажмите «Написать», чтобы начать переписку с коллегой, или создайте группу." : "Нажмите «Написать», чтобы начать переписку с коллегой."}
            />
          ) : (
            <ul className="divide-y divide-rule">
              {shown.map((c) => (
                <ChatRow key={c.id} c={c} meId={meId} active={c.id === selected} onOpen={() => open(c.id)} />
              ))}
            </ul>
          )}
        </div>
      </aside>

      <div className={cn("min-h-0", selected ? "block" : narrow ? "hidden" : "hidden lg:block")}>
        {selected ? (
          <TeamPane
            key={selected}
            chatId={selected}
            meId={meId}
            meRole={meRole}
            people={people}
            onBack={() => open(null)}
            alwaysBack={narrow}
            onRead={onRead}
            onListChanged={onListChanged}
          />
        ) : (
          <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-rule">
            <EmptyState title="Выберите чат" text="Переписка с коллегами: фото, видео, голосовые и задачи прямо в чате." />
          </div>
        )}
      </div>

      {newOpen ? <NewChatDialog open onClose={() => setNewOpen(false)} people={people} meId={meId} onOpened={(id) => {
        open(id);
        onListChanged();
      }} /> : null}
      {groupOpen ? (
        <GroupDialog
          open
          onClose={() => setGroupOpen(false)}
          people={people}
          meId={meId}
          group={null}
          onSaved={(id) => {
            onListChanged();
            if (id) open(id);
          }}
        />
      ) : null}
    </div>
  );
}
