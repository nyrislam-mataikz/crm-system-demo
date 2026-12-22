"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { prepareImage } from "@/components/inbox/compress";
import { Button } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { OUTBOUND_FILE_MAX_BYTES } from "@/lib/chat/limits";
import type { LibraryFileDTO, LibraryFolderDTO } from "@/lib/server/dal/library";
import { createFolderAction, deleteFileAction, deleteFolderAction, renameFileAction, renameFolderAction } from "./actions";

const ACCEPT = "image/jpeg,image/png,image/heic,video/mp4,video/3gpp,application/pdf,.doc,.docx,.xls,.xlsx";

export function NewFolderButton() {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      loading={pending}
      onClick={() => {
        const name = window.prompt("Название папки — например, «Крашеная эмаль»")?.trim();
        if (!name) return;
        startTransition(async () => {
          const r = await createFolderAction({ name });
          if (!r.ok) {
            toast.show(r.fieldErrors?.name?.[0] ?? r.message, "error");
            return;
          }
          router.push(`/files?f=${r.data.id}`);
        });
      }}
    >
      + Новая папка
    </Button>
  );
}

export function FolderHeader({ folder }: { folder: LibraryFolderDTO }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  function rename() {
    const name = window.prompt("Новое название папки", folder.name)?.trim();
    if (!name || name === folder.name) return;
    startTransition(async () => {
      // версия папки здесь не нужна пользователю: берём свежую с сервера при конфликте
      const r = await renameFolderAction({ id: folder.id, version: folder.version, name });
      if (!r.ok) toast.show(r.fieldErrors?.name?.[0] ?? r.message, "error");
      router.refresh();
    });
  }

  function remove() {
    if (!window.confirm(`Удалить папку «${folder.name}» со всеми файлами (${folder.count})? Она пропадёт у всех сотрудников.`)) return;
    startTransition(async () => {
      const r = await deleteFolderAction({ id: folder.id });
      if (!r.ok) {
        toast.show(r.message, "error");
        return;
      }
      toast.show("Папка удалена", "success");
      router.push("/files");
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <h2 className="font-display text-xl font-semibold tracking-display">{folder.name}</h2>
      {folder.canEdit ? (
        <span className="flex gap-1">
          <button type="button" disabled={pending} onClick={rename} className="rounded-sm px-2 py-1 text-sm text-muted hover:bg-sunken hover:text-ink">
            Переименовать
          </button>
          <button type="button" disabled={pending} onClick={remove} className="rounded-sm px-2 py-1 text-sm text-muted hover:bg-sunken hover:text-danger">
            Удалить папку
          </button>
        </span>
      ) : null}
    </div>
  );
}

export function FilesGrid({ folderId, files }: { folderId: string; files: LibraryFileDTO[] }) {
  const router = useRouter();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [pending, startTransition] = useTransition();

  async function upload(list: File[]) {
    if (!list.length) return;
    setProgress({ done: 0, total: list.length });
    let ok = 0;
    for (const [i, raw] of list.entries()) {
      try {
        const f = await prepareImage(raw);
        if (f.size > OUTBOUND_FILE_MAX_BYTES) throw new Error(`«${raw.name}» больше 10 МБ — такой клиенту не отправить.`);
        const form = new FormData();
        form.set("folderId", folderId);
        form.set("file", f);
        const res = await fetch("/api/files/upload", { method: "POST", body: form });
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        if (!res.ok) throw new Error(body.message ?? `Не удалось загрузить «${raw.name}».`);
        ok += 1;
      } catch (e) {
        toast.show(e instanceof Error ? e.message : `Не удалось загрузить «${raw.name}».`, "error");
      }
      setProgress({ done: i + 1, total: list.length });
    }
    setProgress(null);
    if (input.current) input.current.value = "";
    if (ok) toast.show(`Загружено: ${ok}`, "success");
    router.refresh();
  }

  function rename(f: LibraryFileDTO) {
    const name = window.prompt("Название файла", f.filename ?? "")?.trim();
    if (!name || name === f.filename) return;
    startTransition(async () => {
      const r = await renameFileAction({ id: f.id, version: f.version, name });
      if (!r.ok) toast.show(r.message, "error");
      router.refresh();
    });
  }

  function remove(f: LibraryFileDTO) {
    if (!window.confirm(`Удалить «${f.filename ?? "файл"}»? Он пропадёт у всех сотрудников (у клиентов, кому уже отправили, останется).`)) return;
    startTransition(async () => {
      const r = await deleteFileAction({ id: f.id });
      if (!r.ok) toast.show(r.message, "error");
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <div
        className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-rule-strong bg-raised px-4 py-4"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void upload(Array.from(e.dataTransfer.files));
        }}
      >
        <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => void upload(Array.from(e.target.files ?? []))} />
        <Button onClick={() => input.current?.click()} loading={progress !== null}>
          Загрузить фото или видео
        </Button>
        <span className="text-sm text-muted">
          {progress ? `Загружаю ${progress.done} из ${progress.total}…` : "Или перетащите сюда. До 10 МБ на файл (больше WhatsApp не примет)."}
        </span>
      </div>

      {files.length ? (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {files.map((f) => (
            <li key={f.id} className="overflow-hidden rounded-lg border border-rule bg-raised">
              <div className="flex aspect-square items-center justify-center bg-sunken">
                {f.kind === "image" && f.url ? (
                  // подписанная ссылка на 10 минут — оптимизатор картинок Next ей не нужен
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={f.url} alt={f.filename ?? "Фото"} loading="lazy" className="size-full object-cover" />
                ) : f.kind === "video" && f.url ? (
                  <video src={f.url} controls preload="metadata" playsInline className="size-full bg-black object-contain" />
                ) : (
                  <span className="px-3 text-center text-sm text-muted">📄 {f.filename ?? "Документ"}</span>
                )}
              </div>
              <div className="flex items-center gap-1 px-2.5 py-2 text-xs">
                <span className="min-w-0 flex-1 truncate text-muted" title={f.filename ?? undefined}>
                  {f.filename ?? (f.kind === "video" ? "Видео" : "Фото")} · {(f.size / 1024 / 1024).toFixed(1)} МБ
                </span>
                {f.canEdit ? (
                  <>
                    <button type="button" disabled={pending} onClick={() => rename(f)} className="rounded-sm px-1.5 py-0.5 text-muted hover:bg-sunken hover:text-ink" aria-label={`Переименовать ${f.filename ?? "файл"}`}>
                      ✎
                    </button>
                    <button type="button" disabled={pending} onClick={() => remove(f)} className="rounded-sm px-1.5 py-0.5 text-muted hover:bg-sunken hover:text-danger" aria-label={`Удалить ${f.filename ?? "файл"}`}>
                      ✕
                    </button>
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Card>
          <EmptyState title="В папке пока пусто" text="Загрузите фото и видео образцов — потом их можно отправить клиенту из переписки в пару нажатий." />
        </Card>
      )}
    </div>
  );
}
