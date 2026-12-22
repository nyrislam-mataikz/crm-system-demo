"use client";

import { useEffect, useState } from "react";
import { sendLibraryFileAction } from "@/app/(crm)/inbox/actions";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import type { LibraryFileDTO, LibraryFolderDTO } from "@/lib/server/dal/library";
import { getJson } from "./poll";

/**
 * «Файлы» в панели скриптов: папка → отметить фото и видео → «Отправить». Файлы уходят клиенту по одному, по порядку
 * (как если бы менеджер отправлял их сам). Каждый файл — со своим id: повтор после сбоя не отправит его второй раз.
 */
export function ChatLibrary({ threadId, onSent }: { threadId: string; onSent: () => void }) {
  const toast = useToast();
  const [folders, setFolders] = useState<LibraryFolderDTO[] | null>(null);
  const [folder, setFolder] = useState<LibraryFolderDTO | null>(null);
  const [files, setFiles] = useState<LibraryFileDTO[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [sending, setSending] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    let alive = true;
    getJson<{ folders: LibraryFolderDTO[] }>("/api/files/library").then(
      (r) => alive && setFolders(r.folders),
      () => {
        if (!alive) return;
        setFolders([]);
        toast.show("Не удалось загрузить файлы", "error");
      },
    );
    return () => {
      alive = false;
    };
    // один раз при открытии вкладки
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function open(f: LibraryFolderDTO) {
    setFolder(f);
    setFiles(null);
    setPicked([]);
    try {
      setFiles((await getJson<{ files: LibraryFileDTO[] }>(`/api/files/library?folder=${f.id}`)).files);
    } catch {
      setFiles([]);
      toast.show("Не удалось открыть папку", "error");
    }
  }

  async function send() {
    const queue = (files ?? []).filter((f) => picked.includes(f.id));
    if (!queue.length) return;
    setSending({ done: 0, total: queue.length });
    let failed = 0;
    for (const [i, f] of queue.entries()) {
      const r = await sendLibraryFileAction({ threadId, clientMsgId: crypto.randomUUID(), fileId: f.id });
      if (!r.ok) {
        toast.show(r.message, "error");
        failed = queue.length - i;
        break;
      }
      if (r.data.error) {
        toast.show(r.data.error, "error");
        failed = queue.length - i;
        break;
      }
      setSending({ done: i + 1, total: queue.length });
    }
    setSending(null);
    if (!failed) toast.show(queue.length === 1 ? "Файл отправлен" : `Отправлено файлов: ${queue.length}`, "success");
    onSent();
  }

  if (folders === null) return <p className="p-4 text-sm text-subtle">Загружаю…</p>;

  if (!folder) {
    return folders.length ? (
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {folders.map((f) => (
          <li key={f.id} className="border-b border-rule last:border-b-0">
            <button type="button" onClick={() => void open(f)} className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-sunken">
              <span aria-hidden="true">📁</span>
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{f.name}</span>
              <span className="text-xs text-muted">{f.count}</span>
            </button>
          </li>
        ))}
      </ul>
    ) : (
      <p className="p-4 text-sm text-subtle">
        Файлов пока нет — добавьте их в разделе{" "}
        <a href="/files" className="text-accent hover:underline">
          «Файлы»
        </a>
        .
      </p>
    );
  }

  const all = (files ?? []).map((f) => f.id);
  return (
    <>
      <div className="flex items-center gap-2 border-b border-rule px-3 py-2 text-sm">
        <button type="button" onClick={() => setFolder(null)} className="text-muted hover:text-ink" disabled={sending !== null}>
          ←
        </button>
        <span className="min-w-0 flex-1 truncate font-semibold">{folder.name}</span>
        {all.length ? (
          <button
            type="button"
            onClick={() => setPicked(picked.length === all.length ? [] : all)}
            className="text-xs text-accent hover:underline"
            disabled={sending !== null}
          >
            {picked.length === all.length ? "Снять все" : "Выбрать все"}
          </button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {files === null ? (
          <p className="p-2 text-sm text-subtle">Загружаю…</p>
        ) : files.length === 0 ? (
          <p className="p-2 text-sm text-subtle">В папке пусто.</p>
        ) : (
          <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
            {files.map((f) => {
              const on = picked.includes(f.id);
              return (
                <li key={f.id}>
                  <button
                    type="button"
                    aria-pressed={on}
                    disabled={sending !== null}
                    onClick={() => setPicked(on ? picked.filter((x) => x !== f.id) : [...picked, f.id])}
                    className={cn("relative block aspect-square w-full overflow-hidden rounded-md border-2 bg-sunken", on ? "border-accent" : "border-transparent")}
                    title={f.filename ?? undefined}
                  >
                    {f.kind === "image" && f.url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={f.url} alt={f.filename ?? "Фото"} loading="lazy" className="size-full object-cover" />
                    ) : f.kind === "video" && f.url ? (
                      <video src={f.url} preload="metadata" muted playsInline className="pointer-events-none size-full object-cover" />
                    ) : (
                      <span className="flex size-full items-center justify-center p-1 text-[11px] text-muted">📄 {f.filename}</span>
                    )}
                    {f.kind === "video" ? (
                      <span className="absolute bottom-1 left-1 rounded-sm bg-black/60 px-1 text-[10px] text-white">▶ видео</span>
                    ) : null}
                    {on ? (
                      <span className="absolute right-1 top-1 flex size-5 items-center justify-center rounded-pill bg-accent text-xs text-accent-fg" aria-hidden="true">
                        ✓
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="flex items-center gap-2 border-t border-rule p-2">
        <Button type="button" size="sm" className="shrink-0 whitespace-nowrap" loading={sending !== null} disabled={!picked.length} onClick={() => void send()}>
          {sending ? `Отправляю ${sending.done} из ${sending.total}…` : `Отправить${picked.length ? ` (${picked.length})` : ""}`}
        </Button>
        <span className="min-w-0 text-xs text-subtle">Уйдут клиенту по одному, в этом порядке.</span>
      </div>
    </>
  );
}
