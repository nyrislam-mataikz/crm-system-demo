import { Inbox } from "@/components/inbox/inbox";
import { Card, EmptyState } from "@/components/ui/card";
import { listChannels, listThreads } from "@/lib/server/dal/chats";
import { listStages } from "@/lib/server/dal/stages";
import { coreEnv } from "@/lib/server/env";
import { requireWaStaff } from "@/lib/server/wa-host";

/** Все чаты компании (адрес wa.demo-crm.example — список чатов берётся без ограничения по сделкам, см. dal/chats). */
export default async function WaInboxPage() {
  const user = await requireWaStaff();
  if (!user) return null; // сообщение «раздел для менеджеров» показывает layout
  const [threads, channels, stages] = await Promise.all([listThreads(user, { filter: "all" }), listChannels(user), listStages({ includeArchived: true, all: true })]);
  if (channels.length === 0) {
    return (
      <Card className="mx-auto mt-10 max-w-xl">
        <EmptyState title="WhatsApp ещё не подключён" text="Руководитель подключает WhatsApp в CRM: Управление → WhatsApp." />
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
      leadsAll
      basePath="/"
      crmOrigin={new URL(coreEnv().APP_ORIGIN).origin}
      className="h-full"
    />
  );
}
