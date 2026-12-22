"use client";

import { useState, useTransition } from "react";
import { startChatThreadAction } from "@/app/(crm)/inbox/actions";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { useChatWide } from "@/components/deal/deal-layout";
import { cn } from "@/lib/cn";
import { ChatPane, type StageInfo } from "./chat-pane";

type ThreadTab = { id: string; label: string };
type ChannelOption = { id: string; label: string; isDefault: boolean };

/** Переписка в карточке сделки. Нет переписки — можно написать клиенту первым в WhatsApp. */
export function DealChat({
  dealId,
  threads,
  channels,
  stages,
  currentUserId,
  canStart,
  hasContactPhone,
  leadsAll = false,
}: {
  dealId: string;
  threads: ThreadTab[];
  /** Каналы WhatsApp, с которых можно написать первым. */
  channels: ChannelOption[];
  stages: StageInfo[];
  currentUserId: string;
  canStart: boolean;
  hasContactPhone: boolean;
  /** руководитель или цех — ведёт любые сделки */
  leadsAll?: boolean;
}) {
  const toast = useToast();
  const [activeId, setActiveId] = useState<string | null>(threads[0]?.id ?? null);
  const [started, setStarted] = useState<string | null>(null);
  const [channelId, setChannelId] = useState(channels.find((n) => n.isDefault)?.id ?? channels[0]?.id ?? "");
  const [pending, startTransition] = useTransition();
  const { wide, setWide } = useChatWide();
  // на телефоне колонка одна — разворачивать нечего
  const wideToggle = (
    <button
      type="button"
      onClick={() => setWide(!wide)}
      aria-pressed={wide}
      className="ml-auto hidden rounded-pill border border-rule bg-raised px-3 py-1.5 text-sm font-semibold text-muted hover:text-ink lg:inline-flex"
    >
      {wide ? "Свернуть чат" : "Развернуть чат"}
    </button>
  );

  if (activeId) {
    return (
      // развёрнутый чат занимает закреплённую колонку целиком, сообщения листаются внутри
      <div className={cn("flex flex-col gap-2", wide && "h-full")}>
        <div className="flex flex-wrap items-center gap-1">
          {threads.length > 1 ? (
            <div className="flex flex-wrap gap-1" role="tablist" aria-label="Канал">
              {threads.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={t.id === activeId}
                  onClick={() => setActiveId(t.id)}
                  className={cn("rounded-pill px-3 py-1.5 text-sm font-medium", t.id === activeId ? "bg-ink text-ink-inverse" : "bg-sunken text-muted hover:text-ink")}
                >
                  {t.label}
                </button>
              ))}
            </div>
          ) : null}
          {wideToggle}
        </div>
        {/* высоту задаёт обёртка: у самой панели h-full, и класс высоты на ней с ним спорит — чат растягивался
            на всю переписку и делал страницу огромной */}
        <div className={wide ? "min-h-0 flex-1" : "h-[560px]"}>
          <ChatPane
            key={activeId}
            threadId={activeId}
            stages={stages}
            currentUserId={currentUserId}
            leadsAll={leadsAll}
            showDealLink={false}
            autoFocus={started === activeId}
          />
        </div>
      </div>
    );
  }

  return (
    <Card>
      <CardHeader eyebrow="WhatsApp" title="Переписка" actions={wideToggle} />
      <div className="space-y-3 p-5 text-sm">
        <p className="text-muted">Клиент ещё не писал компании в мессенджеры.</p>
        {!hasContactPhone ? (
          <p className="text-subtle">Чтобы написать первым в WhatsApp, укажите телефон клиента.</p>
        ) : !canStart || channels.length === 0 ? null : (
          <div className="flex flex-wrap items-center gap-2">
            {channels.length > 1 ? (
              <Select inline value={channelId} onChange={(e) => setChannelId(e.target.value)} aria-label="С какого номера" className="py-2 text-sm">
                {channels.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label}
                  </option>
                ))}
              </Select>
            ) : null}
            <Button
              variant="wa"
              size="sm"
              loading={pending}
              onClick={() =>
                startTransition(async () => {
                  const r = await startChatThreadAction({ dealId, channelId });
                  if (!r.ok) {
                    toast.show(r.message, "error");
                    return;
                  }
                  setStarted(r.data.threadId);
                  setActiveId(r.data.threadId);
                })
              }
            >
              Написать в WhatsApp
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}
