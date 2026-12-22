"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { deleteDealFileAction, updateDealFileNoteAction } from "@/app/(crm)/deals/actions";
import { Button, buttonClass } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatDayMonth, toBizParts } from "@/lib/domain/dates";
import { DEAL_FILE_MAX_BYTES, DEAL_FILE_NOTE_MAX, dealFileView, formatFileSize, type DealFileDTO } from "@/lib/domain/deal-files";
import { Badge } from "@/components/ui/badge";
import { FilePreview } from "./file-preview";
import { uploadDealFile } from "./upload-deal-file";

type Pending = { key: string; file: File; note: string; error: string | null };

function when(at: string): string {
  const { date, time } = toBizParts(new Date(at));
  return `${formatDayMonth(date)}, ${time}`;
}

const fileUrl = (id: string, download = false) => `/api/deals/files/${id}${download ? "?download=1" : ""}`;

function extLabel(f: { filename: string | null; mime: string }): string {
  const ext = f.filename?.split(".").pop();
  if (ext && ext.length <= 5 && ext !== f.filename) return ext.toUpperCase();
  return f.mime === "application/pdf" ? "PDF" : "ФАЙЛ";
}

/** Как файл называется в списке: подпись, а без неё — имя файла. */
const KIND_TITLE: Partial<Record<DealFileDTO["kind"], string>> = { receipt: "Чек об оплате", contract: "Договор", door: "Фото двери (замер)", quote: "КП" };
const fileTitle = (f: DealFileDTO) => f.note ?? (f.kind !== "upload" ? KIND_TITLE[f.kind] : null) ?? f.filename ?? "Файл";
const CONTRACT_ACCEPT = "image/*,application/pdf,.doc,.docx";

/**
 * Файлы сделки: фото проёма, договор, смета. К файлу можно написать короткую подпись «что в файле» (по желанию).
 * Несколько файлов можно выбрать или перетащить разом — подпись пишется к каждому отдельно.
 */
export function FilesPanel({
  dealId,
  files,
  currentUserId,
  isAdmin,
  canUpload,
  canContract,
  canReceipt = false,
}: {
  dealId: string;
  files: DealFileDTO[];
  currentUserId: string;
  isAdmin: boolean;
  canUpload: boolean;
  /** прикрепить договор (в нём суммы): ведёт сделку и видит деньги */
  canContract: boolean;
  /** «+ Чек» ведёт в блок «Сумма и оплаты»: чек прикрепляется к конкретной оплате, а не в общие файлы */
  canReceipt?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [queue, setQueue] = useState<Pending[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [editing, setEditing] = useState<{ id: string; note: string } | null>(null);
  const [pending, startTransition] = useTransition();
  // открытый в предпросмотре файл (номер в списке)
  const [previewAt, setPreviewAt] = useState<number | null>(null);
  const contractRef = useRef<HTMLInputElement>(null);
  const [contractBusy, setContractBusy] = useState(false);
  // договор — наверху списка
  const sorted = [...files].sort((a, b) => Number(b.kind === "contract") - Number(a.kind === "contract"));

  async function uploadContract(list: FileList | null) {
    const picked = Array.from(list ?? []).slice(0, 20);
    if (!picked.length) return;
    setContractBusy(true);
    let done = 0;
    for (const file of picked) {
      try {
        await uploadDealFile(dealId, file, { kind: "contract" });
        done++;
      } catch (e) {
        toast.show(`«${file.name}»: ${e instanceof Error ? e.message : "не удалось загрузить"}`, "error");
      }
    }
    setContractBusy(false);
    if (done) {
      toast.show(done === 1 ? "Договор прикреплён" : `Страниц договора прикреплено: ${done}`, "success");
      router.refresh();
    }
  }

  function add(list: FileList | File[]) {
    const next: Pending[] = [];
    for (const file of Array.from(list).slice(0, 20)) {
      if (file.size > DEAL_FILE_MAX_BYTES) {
        toast.show(`«${file.name}» больше 20 МБ — такой файл не загрузить.`, "error");
        continue;
      }
      if (file.size === 0) continue;
      next.push({ key: `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`, file, note: "", error: null });
    }
    setQueue((q) => [...q, ...next]);
  }

  async function uploadAll() {
    setUploading(true);
    let done = 0;
    for (const p of queue) {
      const form = new FormData();
      form.set("file", p.file);
      form.set("note", p.note.trim());
      try {
        const res = await fetch(`/api/deals/${dealId}/files`, { method: "POST", body: form });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { message?: string } | null;
          setQueue((q) => q.map((x) => (x.key === p.key ? { ...x, error: body?.message ?? "Не удалось загрузить" } : x)));
          continue;
        }
        done++;
        setQueue((q) => q.filter((x) => x.key !== p.key));
      } catch {
        setQueue((q) => q.map((x) => (x.key === p.key ? { ...x, error: "Нет связи с сервером — попробуйте ещё раз" } : x)));
      }
    }
    setUploading(false);
    if (done) {
      toast.show(done === 1 ? "Файл добавлен" : `Файлов добавлено: ${done}`, "success");
      router.refresh();
    }
  }

  function saveNote() {
    if (!editing) return;
    const file = files.find((f) => f.id === editing.id);
    if (!file) return;
    startTransition(async () => {
      const r = await updateDealFileNoteAction({ fileId: file.id, version: file.version, note: editing.note });
      if (!r.ok) {
        toast.show(r.message, "error");
        return;
      }
      setEditing(null);
      router.refresh();
    });
  }

  function remove(file: DealFileDTO) {
    if (!window.confirm(`Удалить файл «${fileTitle(file)}»?`)) return;
    startTransition(async () => {
      const r = await deleteDealFileAction({ fileId: file.id });
      if (!r.ok) toast.show(r.message, "error");
      else {
        toast.show("Файл удалён", "success");
        router.refresh();
      }
    });
  }

  return (
    <Card
      onDragOver={(e) => {
        if (!canUpload || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(e) => {
        if (!canUpload || !e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragOver(false);
        add(e.dataTransfer.files);
      }}
      className={cn(dragOver && "ring-2 ring-accent")}
    >
      <CardHeader
        eyebrow="Фото и документы"
        title={files.length ? `Файлы · ${files.length}` : "Файлы"}
        actions={
          canUpload ? (
            <>
              <input
                ref={inputRef}
                type="file"
                multiple
                className="sr-only"
                aria-label="Выбрать файлы"
                onChange={(e) => {
                  if (e.target.files) add(e.target.files);
                  e.target.value = "";
                }}
              />
              {canContract ? (
                <>
                  <input
                    ref={contractRef}
                    type="file"
                    multiple
                    accept={CONTRACT_ACCEPT}
                    className="sr-only"
                    aria-label="Выбрать файл или фото договора"
                    onChange={(e) => {
                      void uploadContract(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  <Button size="sm" variant="secondary" loading={contractBusy} onClick={() => contractRef.current?.click()} title="Файл или фото договора (можно несколько страниц)">
                    + Договор
                  </Button>
                </>
              ) : null}
              {canReceipt ? (
                <a href="#money" className={buttonClass("secondary", "sm")} title="Чек прикрепляется к оплате — откроется блок «Сумма и оплаты»">
                  + Чек
                </a>
              ) : null}
              <Button size="sm" variant="secondary" onClick={() => inputRef.current?.click()} disabled={uploading}>
                + Добавить файлы
              </Button>
            </>
          ) : null
        }
      />

      {queue.length ? (
        <div className="space-y-3 border-b border-rule bg-sunken/50 p-5">
          {queue.map((p) => (
            <div key={p.key} className="rounded-md border border-rule bg-raised p-3">
              <div className="mb-2 flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-semibold">{p.file.name}</span>
                <span className="shrink-0 text-subtle">{formatFileSize(p.file.size)}</span>
                <button
                  type="button"
                  className="shrink-0 rounded-sm px-2 text-subtle hover:text-danger"
                  aria-label={`Убрать «${p.file.name}»`}
                  disabled={uploading}
                  onClick={() => setQueue((q) => q.filter((x) => x.key !== p.key))}
                >
                  ✕
                </button>
              </div>
              <label className="sr-only" htmlFor={`note-${p.key}`}>
                Что в файле «{p.file.name}»
              </label>
              <Input
                id={`note-${p.key}`}
                value={p.note}
                maxLength={DEAL_FILE_NOTE_MAX}
                placeholder="Подпись по желанию: например «Фото проёма в спальне»"
                disabled={uploading}
                aria-invalid={Boolean(p.error)}
                onChange={(e) => {
                  const note = e.target.value;
                  setQueue((q) => q.map((x) => (x.key === p.key ? { ...x, note, error: null } : x)));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void uploadAll();
                  }
                }}
              />
              {p.error ? (
                <p className="mt-1 text-sm text-danger" role="alert">
                  {p.error}
                </p>
              ) : null}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button loading={uploading} onClick={() => void uploadAll()}>
              {queue.length === 1 ? "Загрузить файл" : `Загрузить файлы (${queue.length})`}
            </Button>
            <Button variant="ghost" disabled={uploading} onClick={() => setQueue([])}>
              Отмена
            </Button>
          </div>
        </div>
      ) : null}

      {sorted.length ? (
        <ul className="divide-y divide-rule">
          {sorted.map((f, i) => {
            const view = dealFileView(f.mime);
            const canChange = canUpload && (f.uploadedBy === currentUserId || isAdmin);
            return (
              <li key={f.id} className="flex gap-3 p-4">
                <button
                  type="button"
                  onClick={() => setPreviewAt(i)}
                  className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md border border-rule bg-sunken text-xs font-bold text-muted transition-shadow hover:ring-2 hover:ring-accent"
                  aria-label={`Посмотреть: ${fileTitle(f)}`}
                >
                  {view === "image" ? (
                    // eslint-disable-next-line @next/next/no-img-element -- файл по временной ссылке хранилища, оптимизатор Next не нужен
                    <img src={fileUrl(f.id)} alt="" loading="lazy" className="size-full object-cover" />
                  ) : (
                    extLabel(f)
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  {editing?.id === f.id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="sr-only" htmlFor={`edit-${f.id}`}>
                        Что в файле
                      </label>
                      <Input
                        id={`edit-${f.id}`}
                        autoFocus
                        className="min-w-48 flex-1"
                        value={editing.note}
                        maxLength={DEAL_FILE_NOTE_MAX}
                        onChange={(e) => setEditing({ id: f.id, note: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveNote();
                          if (e.key === "Escape") setEditing(null);
                        }}
                      />
                      <Button size="sm" loading={pending} onClick={saveNote}>
                        Сохранить
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                        Отмена
                      </Button>
                    </div>
                  ) : (
                    <div className="whitespace-pre-wrap break-words text-sm font-semibold">
                      {f.kind === "contract" ? <Badge tone="accent" className="mr-1.5 align-middle">Договор</Badge> : null}
                      {f.kind === "receipt" ? <Badge tone="success" className="mr-1.5 align-middle">Чек</Badge> : null}
                      {f.kind === "door" ? <Badge className="mr-1.5 align-middle">Замер</Badge> : null}
                      {fileTitle(f)}
                    </div>
                  )}
                  <div className="mt-0.5 truncate text-xs text-subtle">
                    {/* без подписи имя файла уже стоит заголовком */}
                    {f.note ? `${f.filename ?? extLabel(f)} · ` : ""}
                    {formatFileSize(f.size)} · {f.uploaderName ?? "сотрудник"} · {when(f.createdAt)}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-sm">
                    <button type="button" onClick={() => setPreviewAt(i)} className="font-semibold text-accent hover:underline">
                      Посмотреть
                    </button>
                    <a href={fileUrl(f.id, true)} className="font-semibold text-accent hover:underline">
                      Скачать
                    </a>
                    {canChange && editing?.id !== f.id ? (
                      <>
                        <button type="button" className="text-muted hover:text-ink" onClick={() => setEditing({ id: f.id, note: f.note ?? "" })}>
                          {f.note ? "Изменить подпись" : "Добавить подпись"}
                        </button>
                        <button type="button" className="text-muted hover:text-danger" disabled={pending} onClick={() => remove(f)}>
                          Удалить
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : !queue.length ? (
        <div className="p-5 text-sm text-muted">
          {canUpload ? (
            <button type="button" onClick={() => inputRef.current?.click()} className="w-full rounded-md border border-dashed border-rule px-4 py-6 text-center hover:border-accent hover:text-ink">
              Перетащите сюда фото или документы — или нажмите, чтобы выбрать. До 20 МБ на файл.
            </button>
          ) : (
            "Файлов нет."
          )}
        </div>
      ) : null}
      {previewAt !== null && sorted[previewAt] ? (
        <FilePreview files={sorted} index={previewAt} onIndex={setPreviewAt} onClose={() => setPreviewAt(null)} title={fileTitle} />
      ) : null}
    </Card>
  );
}
