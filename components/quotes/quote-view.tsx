"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendQuoteAction } from "@/app/(crm)/deals/quote-actions";
import { PdfViewer } from "@/components/deal/pdf-viewer";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { formatDateRu, formatDayMonth, toBizParts } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { QUOTE_UNIT_LABEL, lineView, quoteTitle } from "@/lib/domain/quotes";
import type { QuoteDTO } from "@/lib/server/dal/quotes";

export type QuoteThread = { id: string; label: string };

/** Готовое КП: позиции, итоги, PDF, отправка клиенту в чат и «Новая версия» (КП не редактируется — только новое). */
export function QuoteView({ quote, dealNumber, threads, canSend, canCreate }: { quote: QuoteDTO; dealNumber: number; threads: QuoteThread[]; canSend: boolean; canCreate: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [threadId, setThreadId] = useState(threads[0]?.id ?? "");
  const [sending, setSending] = useState(false);
  const title = quoteTitle(dealNumber, quote.seq);
  const created = toBizParts(new Date(quote.createdAt));
  const fileHref = `/api/deals/files/${quote.fileId}`;
  const hasDiscount = quote.discountAmount !== "0.00";

  async function send() {
    if (!threadId) return;
    setSending(true);
    const r = await sendQuoteAction({ quoteId: quote.id, threadId, clientMsgId: crypto.randomUUID() });
    setSending(false);
    if (!r.ok) {
      toast.show(r.message, "error");
      return;
    }
    if (r.data.status === "failed") toast.show(r.data.error ?? "Не удалось отправить.", "error");
    else toast.show(r.data.error ? r.data.error : "КП отправлено клиенту", r.data.error ? "error" : "success");
    router.refresh();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="space-y-4">
        <Card>
          <CardHeader
            eyebrow={`${formatDayMonth(created.date)}, ${created.time}${quote.creatorName ? ` · ${quote.creatorName}` : ""}`}
            title={title}
            actions={
              <>
                <a href={fileHref} target="_blank" rel="noopener" className={buttonClass("secondary", "sm")}>
                  Открыть PDF
                </a>
                <a href={`${fileHref}?download=1`} className={buttonClass("secondary", "sm")}>
                  Скачать
                </a>
              </>
            }
          />
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-eyebrow text-subtle">
                <tr>
                  <th className="px-5 py-2 font-semibold">№</th>
                  <th className="py-2 pr-4 font-semibold">Наименование</th>
                  <th className="py-2 pr-4 font-semibold">Размер</th>
                  <th className="py-2 pr-4 text-right font-semibold">Кол-во</th>
                  <th className="py-2 pr-4 text-right font-semibold">Цена</th>
                  <th className="py-2 pr-5 text-right font-semibold">Сумма</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {quote.lines.map((line, i) => {
                  const v = lineView(line);
                  return (
                    <tr key={i} className="align-top">
                      <td className="px-5 py-3 text-muted">{i + 1}</td>
                      <td className="py-3 pr-4">
                        <div className="font-semibold">{v.name}</div>
                        {v.details.length ? (
                          <ul className="mt-1 list-disc pl-4 text-xs text-muted">
                            {v.details.map((d, j) => (
                              <li key={j}>{d}</li>
                            ))}
                          </ul>
                        ) : null}
                      </td>
                      <td className="py-3 pr-4 text-muted">
                        {v.size ?? "—"}
                        {v.sizeNote ? <div className="text-xs text-subtle">{v.sizeNote}</div> : null}
                      </td>
                      <td className="py-3 pr-4 text-right tabular-nums">
                        {v.qty} <span className="text-subtle">{QUOTE_UNIT_LABEL[v.unit]}</span>
                      </td>
                      <td className="py-3 pr-4 text-right tabular-nums">{formatMoney(v.price, false)}</td>
                      <td className="py-3 pr-5 text-right font-semibold tabular-nums">{formatMoney(v.total, false)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-col items-end gap-1 border-t border-rule px-5 py-4 text-sm">
            <div className={hasDiscount ? "text-muted" : "font-semibold"}>
              Общая сумма: <span className="tabular-nums">{formatMoney(quote.subtotal)}</span>
            </div>
            {hasDiscount ? (
              <>
                <div className="text-muted">
                  Скидка {quote.discountPercent.replace(/\.00$/, "").replace(/(\.\d)0$/, "$1").replace(".", ",")} %: <span className="tabular-nums">− {formatMoney(quote.discountAmount)}</span>
                </div>
                <div className="font-display text-lg font-semibold">
                  Со скидкой: <span className="tabular-nums">{formatMoney(quote.total)}</span>
                </div>
              </>
            ) : null}
            {quote.validUntil ? <div className="text-xs text-subtle">Действует до {formatDateRu(quote.validUntil)}</div> : null}
            {quote.notes ? <p className="mt-2 max-w-prose self-start whitespace-pre-line text-muted">{quote.notes}</p> : null}
          </div>
        </Card>
        <Card>
          <CardHeader eyebrow="Как увидит клиент" title="PDF" />
          <div className="bg-sunken p-3">
            <PdfViewer src={`${fileHref}?view=pdf`} title={title} />
          </div>
        </Card>
      </div>
      <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
        <Card>
          <CardHeader eyebrow="Клиенту" title="Отправить в чат" />
          <div className="space-y-3 p-5">
            {quote.sentAt ? (
              <Badge tone="success">Отправлено {formatDayMonth(toBizParts(new Date(quote.sentAt)).date)}{quote.sendsCount > 1 ? ` · ${quote.sendsCount} раза` : ""}</Badge>
            ) : (
              <Badge>Ещё не отправлено</Badge>
            )}
            {!canSend ? (
              <p className="text-sm text-muted">Отправить КП может ответственный менеджер по сделке.</p>
            ) : threads.length === 0 ? (
              <p className="text-sm text-muted">У клиента пока нет переписки, куда отправить файл. Напишите ему первым из чата сделки — и отправьте КП оттуда.</p>
            ) : (
              <>
                {threads.length > 1 ? (
                  <Select value={threadId} onChange={(e) => setThreadId(e.target.value)} aria-label="Чат">
                    {threads.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <p className="text-sm text-muted">{threads[0]!.label}</p>
                )}
                <Button variant="wa" className="w-full" loading={sending} onClick={send}>
                  Отправить PDF клиенту
                </Button>
                <p className="text-xs text-subtle">Файл уйдёт в чат с подписью «Коммерческое предложение № {dealNumber}-{quote.seq}».</p>
              </>
            )}
          </div>
        </Card>
        <Card>
          <div className="space-y-2 p-5 text-sm">
            <p className="text-muted">КП не меняется: если цена или состав поменялись — составьте новое, оно получит следующий номер.</p>
            {canCreate ? (
              <Link href={`/deals/${dealNumber}/kp/new?from=${quote.id}`} className={buttonClass("secondary", "md", "w-full")}>
                Новая версия на основе этого
              </Link>
            ) : null}
            <Link href={`/deals/${dealNumber}`} className="block text-accent hover:underline">
              ← К сделке
            </Link>
          </div>
        </Card>
      </div>
    </div>
  );
}
