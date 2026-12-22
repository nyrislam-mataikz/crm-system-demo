import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { Card, EmptyState } from "@/components/ui/card";
import { plural } from "@/lib/domain/dates";
import { requireRole } from "@/lib/server/auth";
import { listFolderFiles, listFolders } from "@/lib/server/dal/library";
import { getRequestId } from "@/lib/server/request";
import { FolderHeader, FilesGrid, NewFolderButton } from "./files-browser";

export const metadata: Metadata = { title: "Файлы" };

type Search = Promise<{ f?: string }>;

/**
 * Файлы для клиентов: папки с фото и видео образцов. Отправить клиенту — из переписки: кнопка «Скрипты» → «Файлы».
 * Добавлять может любой сотрудник; переименовать и удалить — автор или руководитель.
 */
export default async function FilesPage({ searchParams }: { searchParams: Search }) {
  const user = await requireRole("admin", "manager");
  const { f } = await searchParams;
  const folders = await listFolders(user);
  const current = f && z.uuid().safeParse(f).success ? (folders.find((x) => x.id === f) ?? null) : null;
  const files = current ? await listFolderFiles(user, current.id, await getRequestId()) : [];

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-display">Файлы</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Фото и видео для клиентов по папкам. Отправить клиенту — из переписки: кнопка «Скрипты» у поля сообщения → «Файлы».
          </p>
        </div>
        {current ? null : <NewFolderButton />}
      </div>

      {current ? (
        <>
          <nav className="text-sm">
            <Link href="/files" className="text-muted hover:text-ink">
              ← Все папки
            </Link>
          </nav>
          <FolderHeader folder={current} />
          <FilesGrid folderId={current.id} files={files} />
        </>
      ) : folders.length ? (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {folders.map((x) => (
            <li key={x.id}>
              <Link href={`/files?f=${x.id}`} className="flex items-center gap-3 rounded-lg border border-rule bg-raised p-4 hover:border-accent">
                <svg viewBox="0 0 24 24" className="size-8 shrink-0 text-accent" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden="true">
                  <path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />
                </svg>
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{x.name}</span>
                  <span className="text-sm text-muted">
                    {x.count} {plural(x.count, "файл", "файла", "файлов")}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Card>
          <EmptyState title="Папок пока нет" text="Создайте папку — например, «Крашеная эмаль» — и загрузите в неё фото и видео образцов." />
        </Card>
      )}
    </div>
  );
}
