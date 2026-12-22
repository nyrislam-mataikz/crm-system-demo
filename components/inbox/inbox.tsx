"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { dismissChatAwaitingAction } from "@/app/(crm)/inbox/actions";
import { StageDot } from "@/components/deals/bits";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/card";
import { Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { CHAT_TYPE_LABEL } from "@/lib/chat/limits";
import type { ChannelDTO, ThreadDTO, ThreadFilter } from "@/lib/server/dal/chats";
import { Avatar, ChatPane, type StageInfo } from "./chat-pane";
import { refreshChatUnread } from "./chat-unread-badge";
import { displayName, shortWhen, waitingLabel } from "./format";
import { mergeFirstPage } from "./list";
import { getJson, usePoll } from "./poll";

const FILTERS: { key: ThreadFilter; label: string }[] = [
  { key: "all", label: "Все" },
  { key: "awaiting", label: "Без ответа" },
  { key: "unread", label: "Непрочитанные" },
  { key: "mine", label: "Мои" },
  { key: "unassigned", label: "Неразобранные" },
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Строка чата. Главная отметка — «без ответа» (оранжевая точка и «ждёт N мин»): она держится, пока клиенту не ответят,
 * а не пропадает при открытии чата. Снять её без ответа — кнопка ✓ («Ответ не нужен»: клиент написал «спасибо»,
 * разговор закончен). Непрочитанный чат — просто жирным.
 */
function ThreadRow({
  t,
  active,
  stages,
  onOpen,
  onDismiss,
}: {
  t: ThreadDTO;
  active: boolean;
  stages: StageInfo[];
  onOpen: () => void;
  /** снять «без ответа»; нет — снимать нельзя (чужая общая сделка) */
  onDismiss: (() => void) | null;
}) {
  const name = displayName(t);
  const stage = stages.find((s) => s.id === t.dealStageId);
  const awaiting = t.awaitingReplySince !== null;
  const strong = awaiting || t.unread;
  return (
    <li className="relative">
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? "true" : undefined}
        className={cn("flex w-full gap-3 px-3 py-3 text-left transition-colors sm:px-4", active ? "bg-accent-soft" : "hover:bg-sunken")}
      >
        <Avatar name={name} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className={cn("min-w-0 flex-1 truncate", strong ? "font-bold" : "font-semibold")}>{name}</span>
            <span className={cn("shrink-0 text-xs", awaiting ? "font-semibold text-warning" : "text-subtle")}>{shortWhen(t.lastMessageAt)}</span>
          </div>
          <div className="flex items-center gap-2">
            <span className={cn("min-w-0 flex-1 truncate text-sm", strong ? "text-ink" : "text-muted")}>
              {t.lastMessageDirection === "out" ? "Вы: " : ""}
              {t.lastMessagePreview ?? ""}
            </span>
            {awaiting ? <span className="size-2.5 shrink-0 rounded-pill bg-warning" role="img" aria-label="Без ответа" /> : null}
          </div>
          <div className={cn("mt-1 flex flex-wrap items-center gap-1.5 text-xs text-subtle", awaiting && onDismiss && "pr-24")}>
            {t.chatType !== "whatsapp" ? <span className="font-medium">{CHAT_TYPE_LABEL[t.chatType] ?? t.chatType}</span> : null}
            {t.dealNumber ? (
              <span className="inline-flex items-center gap-1">
                {stage ? <StageDot colorKey={stage.colorKey} className="size-2" /> : null}
                {formatDealNumber(t.dealNumber)}
              </span>
            ) : null}
            {t.dealStatus === "open" && !t.dealOwnerId ? <Badge tone="accent">Неразобранная</Badge> : null}
            {awaiting ? <Badge tone="warning">{waitingLabel(t.awaitingReplySince!)}</Badge> : null}
          </div>
        </div>
      </button>
      {awaiting && onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="absolute bottom-2.5 right-3 inline-flex items-center gap-1 rounded-pill border border-rule bg-raised px-2 py-0.5 text-xs font-medium text-muted hover:border-success hover:text-success sm:right-4"
          title="Ответ не нужен — снять отметку «без ответа» (например, клиент написал «спасибо»)"
          aria-label={`Ответ не нужен: ${name}`}
        >
          ✓ Не нужен
        </button>
      ) : null}
    </li>
  );
}

export function Inbox({
  initialThreads,
  initialHasMore,
  channels,
  stages,
  currentUserId,
  leadsAll = false,
  basePath = "/inbox",
  crmOrigin,
  className,
}: {
  initialThreads: ThreadDTO[];
  initialHasMore: boolean;
  channels: ChannelDTO[];
  stages: StageInfo[];
  currentUserId: string;
  /** руководитель или цех — ведёт любые сделки (на адресе WhatsApp для менеджеров — все) */
  leadsAll?: boolean;
  /** адрес страницы чатов: «/inbox» в CRM, «/» на wa.demo-crm.example */
  basePath?: string;
  /** адрес CRM: ссылка на сделку открывает CRM в новой вкладке (с адреса WhatsApp) */
  crmOrigin?: string;
  /** высота на странице (по умолчанию — под шапку CRM) */
  className?: string;
}) {
  const { show: showToast } = useToast();
  const params = useSearchParams();
  const selectedRaw = params.get("t");
  const selected = selectedRaw && UUID_RE.test(selectedRaw) ? selectedRaw : null;

  const [filter, setFilter] = useState<ThreadFilter>("all");
  const [channelId, setChannelId] = useState("");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [threads, setThreads] = useState(initialThreads);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(id);
  }, [query]);

  const url = useCallback(
    (before?: { at: string; id: string }) => {
      const p = new URLSearchParams({ filter });
      if (channelId) p.set("channel", channelId);
      if (debounced) p.set("q", debounced);
      if (before) {
        p.set("before", before.at);
        p.set("beforeId", before.id);
      }
      return `/api/chats/threads?${p.toString()}`;
    },
    [filter, channelId, debounced],
  );

  // «поколение» списка меняется со сменой фильтра или поиска: ответы на прежний запрос отбрасываются
  const generation = useRef(0);
  const fetchList = useCallback((before?: { at: string; id: string }) => getJson<{ items: ThreadDTO[]; hasMore: boolean }>(url(before)), [url]);

  // смена фильтра или поиска — список заново
  useEffect(() => {
    const gen = ++generation.current;
    const id = setTimeout(() => {
      fetchList()
        .then((r) => {
          if (gen !== generation.current) return;
          setThreads(r.items);
          setHasMore(r.hasMore);
        })
        .catch((e: unknown) => showToast(e instanceof Error ? e.message : "Не удалось загрузить чаты.", "error"));
    }, 0);
    return () => clearTimeout(id);
  }, [fetchList, showToast]);

  // раз в 15 секунд — первая страница заново; догруженное кнопкой «Показать ещё» остаётся
  usePoll(async () => {
    const gen = generation.current;
    const r = await fetchList();
    if (gen !== generation.current) return;
    setThreads((prev) => mergeFirstPage(prev, r.items, r.hasMore));
    if (!r.hasMore) setHasMore(false);
  }, 15_000);

  /** «Ответ не нужен» прямо из списка: отметка снимается, если клиент не написал заново. */
  async function dismiss(t: ThreadDTO) {
    if (!t.awaitingReplySince) return;
    const r = await dismissChatAwaitingAction({ threadId: t.id, since: t.awaitingReplySince });
    if (!r.ok) {
      showToast(r.message, "error");
      return;
    }
    if (!r.data.cleared) showToast("Клиент написал ещё — посмотрите новое сообщение.", "info");
    else setThreads((prev) => (filter === "awaiting" ? prev.filter((x) => x.id !== t.id) : prev.map((x) => (x.id === t.id ? { ...x, awaitingReplySince: null } : x))));
    refreshChatUnread();
  }

  async function loadMore() {
    const last = threads[threads.length - 1];
    if (!last) return;
    const gen = generation.current;
    setLoadingMore(true);
    try {
      const r = await fetchList({ at: last.lastMessageAt, id: last.id });
      if (gen !== generation.current) return;
      setThreads((prev) => [...prev, ...r.items.filter((t) => !prev.some((p) => p.id === t.id))]);
      setHasMore(r.hasMore);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Не удалось загрузить чаты.", "error");
    } finally {
      setLoadingMore(false);
    }
  }

  // выбор чата — в адресе (?t=…): ссылку можно отправить коллеге, «назад» на телефоне возвращает к списку
  const open = (id: string | null) => window.history.pushState(null, "", id ? `${basePath}?t=${id}` : basePath);

  return (
    <div className={cn("grid gap-4 lg:grid-cols-[minmax(280px,380px)_minmax(0,1fr)]", className ?? "h-[calc(100dvh-11rem)] lg:h-[calc(100dvh-4.5rem)]")}>
      <h1 className="sr-only">Чаты</h1>
      <aside className={cn("min-h-0 flex-col overflow-hidden rounded-lg border border-rule bg-raised", selected ? "hidden lg:flex" : "flex")}>
        <div className="space-y-2 border-b border-rule p-3">
          <label htmlFor="inbox-search" className="sr-only">
            Поиск
          </label>
          <input
            id="inbox-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Имя, телефон или № сделки"
            maxLength={64}
            className="w-full rounded-pill border border-rule bg-canvas px-4 py-2 text-ink placeholder:text-subtle focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
          />
          <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5" role="tablist" aria-label="Фильтр чатов">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                role="tab"
                aria-selected={filter === f.key}
                onClick={() => setFilter(f.key)}
                className={cn(
                  "shrink-0 rounded-pill px-3 py-1.5 text-sm font-medium transition-colors",
                  filter === f.key ? "bg-ink text-ink-inverse" : "bg-sunken text-muted hover:text-ink",
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
          {channels.length > 1 ? (
            <Select value={channelId} onChange={(e) => setChannelId(e.target.value)} aria-label="Канал" className="py-1.5 text-sm">
              <option value="">Все каналы</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {threads.length === 0 ? (
            <EmptyState title="Чатов нет" text={filter === "all" && !debounced ? "Когда клиент напишет в WhatsApp, Telegram или Instagram компании, чат появится здесь." : "Ничего не найдено."} />
          ) : (
            <ul className="divide-y divide-rule">
              {threads.map((t) => (
                <ThreadRow
                  key={t.id}
                  t={t}
                  active={t.id === selected}
                  stages={stages}
                  onOpen={() => open(t.id)}
                  onDismiss={t.dealOwnerId && t.dealOwnerId !== currentUserId && !leadsAll ? null : () => dismiss(t)}
                />
              ))}
            </ul>
          )}
          {hasMore ? (
            <div className="flex justify-center p-3">
              <Button size="sm" variant="secondary" loading={loadingMore} onClick={loadMore}>
                Показать ещё
              </Button>
            </div>
          ) : null}
        </div>
      </aside>

      <div className={cn("min-h-0", selected ? "block" : "hidden lg:block")}>
        {selected ? (
          <ChatPane key={selected} threadId={selected} stages={stages} currentUserId={currentUserId} leadsAll={leadsAll} onBack={() => open(null)} crmOrigin={crmOrigin} />
        ) : (
          <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-rule">
            <EmptyState title="Выберите чат" text="Слева — переписка с клиентами по всем каналам компании." />
          </div>
        )}
      </div>
    </div>
  );
}
