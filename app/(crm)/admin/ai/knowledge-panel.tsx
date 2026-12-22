"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Eyebrow, Input, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { KB_ENTRY_MAX, KB_TOTAL_MAX } from "@/lib/ai/prompt";
import type { AiKnowledgeDTO } from "@/lib/server/dal/ai";
import { addKnowledgeAction, deleteKnowledgeAction, updateKnowledgeAction } from "./actions";

type Draft = { id: string | null; version: number; title: string; content: string };

const CONTENT_PLACEHOLDER = `Например, «Цены»:
Скрытая дверь под покраску 800×2100 — от 120 000 ₸.
Шпон — от 180 000 ₸. Точная цена — после бесплатного замера.

Или «Шоурум и график»: адрес, часы работы, как проехать.`;

/** База знаний ИИ: записи «заголовок — текст» (цены, адрес, сроки, гарантия, частые вопросы). Целиком идёт в запрос к модели. */
export function KnowledgePanel({ items }: { items: AiKnowledgeDTO[] }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [edit, setEdit] = useState<Draft | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const total = items.reduce((s, i) => s + i.title.length + i.content.length, 0);

  function save() {
    if (!edit) return;
    if (!edit.title.trim() || !edit.content.trim()) {
      toast.show("Заполните заголовок и текст", "error");
      return;
    }
    startTransition(async () => {
      const r = edit.id
        ? await updateKnowledgeAction({ id: edit.id, version: edit.version, title: edit.title, content: edit.content })
        : await addKnowledgeAction({ title: edit.title, content: edit.content });
      if (!r.ok) {
        toast.show(r.error === "conflict" ? "Запись только что изменили — обновите страницу" : r.message, "error");
        return;
      }
      setEdit(null);
      router.refresh();
    });
  }

  function remove(id: string) {
    startTransition(async () => {
      const r = await deleteKnowledgeAction({ id });
      setConfirmDelete(null);
      if (!r.ok) {
        toast.show(r.message, "error");
        return;
      }
      router.refresh();
    });
  }

  const editor = edit ? (
    <div className="space-y-3 bg-sunken/50 p-5">
      <div>
        <Eyebrow htmlFor="kb-title">Заголовок</Eyebrow>
        <Input id="kb-title" maxLength={200} autoFocus={!edit.id} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} placeholder="Цены, Шоурум, Сроки, Гарантия…" />
      </div>
      <div>
        <Eyebrow htmlFor="kb-content">Текст</Eyebrow>
        <Textarea id="kb-content" rows={8} maxLength={KB_ENTRY_MAX} value={edit.content} onChange={(e) => setEdit({ ...edit, content: e.target.value })} placeholder={CONTENT_PLACEHOLDER} className="text-sm" />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={save} loading={pending}>
          {edit.id ? "Сохранить" : "Добавить"}
        </Button>
        <Button variant="ghost" disabled={pending} onClick={() => setEdit(null)}>
          Отмена
        </Button>
      </div>
    </div>
  ) : null;

  return (
    <Card>
      <CardHeader
        eyebrow="База знаний"
        title={items.length ? `Что знает ИИ · ${items.length}` : "Что знает ИИ"}
        actions={
          !edit ? (
            <Button size="sm" variant="secondary" onClick={() => setEdit({ id: null, version: 0, title: "", content: "" })}>
              + Запись
            </Button>
          ) : null
        }
      />
      {edit && !edit.id ? editor : null}
      {items.length ? (
        <ul className="divide-y divide-rule">
          {items.map((i) =>
            edit?.id === i.id ? (
              <li key={i.id}>{editor}</li>
            ) : (
              <li key={i.id} className="flex items-start gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{i.title}</div>
                  <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words text-sm text-muted">{i.content}</p>
                </div>
                {!edit ? (
                  <div className="flex shrink-0 gap-3 text-sm">
                    <button type="button" className="text-muted hover:text-ink" onClick={() => setEdit({ id: i.id, version: i.version, title: i.title, content: i.content })}>
                      Изменить
                    </button>
                    {confirmDelete === i.id ? (
                      <>
                        <button type="button" className="font-semibold text-danger" disabled={pending} onClick={() => remove(i.id)}>
                          Точно убрать?
                        </button>
                        <button type="button" className="text-muted hover:text-ink" onClick={() => setConfirmDelete(null)}>
                          Нет
                        </button>
                      </>
                    ) : (
                      <button type="button" className="text-muted hover:text-danger" onClick={() => setConfirmDelete(i.id)}>
                        Убрать
                      </button>
                    )}
                  </div>
                ) : null}
              </li>
            ),
          )}
        </ul>
      ) : !edit ? (
        <p className="p-5 text-sm text-subtle">Пусто. Добавьте цены, адрес шоурума, сроки изготовления, гарантию, ответы на частые вопросы — ИИ будет опираться только на это и на инструкцию.</p>
      ) : null}
      {items.length ? (
        <p className={total > KB_TOTAL_MAX ? "border-t border-rule px-5 py-2.5 text-xs text-danger" : "border-t border-rule px-5 py-2.5 text-xs text-subtle"}>
          Объём: {total.toLocaleString("ru-RU")} из {KB_TOTAL_MAX.toLocaleString("ru-RU")} символов
          {total > KB_TOTAL_MAX ? " — последние записи не поместятся в запрос, сократите базу" : ""}
        </p>
      ) : null}
    </Card>
  );
}
