import type { Metadata } from "next";
import Link from "next/link";
import { Inbox } from "@/components/inbox/inbox";
import { buttonClass } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/card";
import { requireRole } from "@/lib/server/auth";
import { listChannels, listThreads } from "@/lib/server/dal/chats";
import { listStages } from "@/lib/server/dal/stages";

export const metadata: Metadata = { title: "Чаты" };

export default async function InboxPage() {
  const user = await requireRole("admin", "manager");
  const [threads, channels, stages] = await Promise.all([listThreads(user, { filter: "all" }), listChannels(user), listStages({ includeArchived: true, all: true })]);

  if (channels.length === 0) {
    return (
      <Card className="mx-auto max-w-xl">
        <EmptyState
          title="WhatsApp ещё не подключён"
          text="Когда руководитель подключит WhatsApp, сюда будут приходить сообщения клиентов, а из сделки можно будет им писать."
          action={
            user.role === "admin" ? (
              <Link href="/admin/whatsapp" className={buttonClass("primary", "md")}>
                Подключить WhatsApp
              </Link>
            ) : null
          }
        />
      </Card>
    );
  }

  return (
    <Inbox
      initialThreads={threads.items}
      initialHasMore={threads.hasMore}
      channels={channels}
      stages={stages.map((s) => ({ id: s.id, name: s.name, colorKey: s.colorKey }))}
      currentUserId={user.id}
      leadsAll={user.role === "admin" || user.team === "workshop"}
    />
  );
}
