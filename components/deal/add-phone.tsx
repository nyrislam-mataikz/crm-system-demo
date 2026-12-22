"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { mergeDealPhoneAction, previewDealMergeAction, type MergePreviewDTO } from "@/app/(crm)/deals/merge-actions";
import { Button } from "@/components/ui/button";
import { PhoneInput } from "@/components/ui/phone-input";
import { useToast } from "@/components/ui/toast";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { formatPhone } from "@/lib/domain/phone";

const BLOCKED: Record<string, string> = {
  payments: "есть оплаты",
  measurement: "есть замер",
  extra_orders: "есть дозаказ",
};

/** Вопрос для чужой сделки — дословно как просил заказчик. */
function foreignQuestion(ownerName: string | null): string {
  return `Данная сделка сейчас назначена на ${ownerName ?? "другого сотрудника"}. Вы точно уверены, что хотите объединить сделки?`;
}

/**
 * «+ Второй номер» в карточке сделки. Номера нет в CRM — он становится вторым номером клиента. Номер другого клиента —
 * его сделки объединяются с этой (окно показывает, какие и у кого они сейчас; чужую нужно подтвердить отдельно).
 */
export function AddPhone({ dealId, currentUserId }: { dealId: string; currentUserId: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [preview, setPreview] = useState<MergePreviewDTO | null>(null);
  const [pending, startTransition] = useTransition();

  function reset() {
    setOpen(false);
    setPhone("");
    setPreview(null);
  }

  function check() {
    startTransition(async () => {
      const r = await previewDealMergeAction({ dealId, phone });
      if (!r.ok) {
        toast.show(r.fieldErrors?.phone?.[0] ?? r.message, "error");
        return;
      }
      setPreview(r.data);
    });
  }

  function confirm(p: MergePreviewDTO) {
    if (p.kind === "merge") {
      for (const d of p.deals) {
        if (d.ownerId && d.ownerId !== currentUserId && !window.confirm(foreignQuestion(d.ownerName))) return;
      }
    }
    startTransition(async () => {
      const r = await mergeDealPhoneAction({
        dealId,
        phone: p.phone,
        expected: p.kind === "merge" ? p.deals.map((d) => ({ id: d.id, ownerId: d.ownerId })) : [],
      });
      if (!r.ok) {
        toast.show(r.message, "error");
        // сделки по номеру изменились — показать окно заново
        if (r.error === "conflict") {
          const again = await previewDealMergeAction({ dealId, phone: p.phone });
          if (again.ok) setPreview(again.data);
        }
        return;
      }
      toast.show(
        r.data.merged.length
          ? `Сделки объединены: ${r.data.merged.map((n) => formatDealNumber(n)).join(", ")} — теперь всё здесь`
          : r.data.kind === "merged"
            ? "Клиенты объединены — номер и переписка теперь здесь"
            : "Номер добавлен клиенту",
        "success",
      );
      reset();
      router.refresh();
    });
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-sm text-accent hover:underline">
        + Второй номер
      </button>
    );
  }

  return (
    <div className="w-full space-y-3 rounded-md border border-rule bg-canvas p-3">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          check();
        }}
      >
        <label htmlFor={`add-phone-${dealId}`} className="text-sm text-muted">
          Второй номер
        </label>
        <PhoneInput
          id={`add-phone-${dealId}`}
          value={phone}
          onChange={(v) => {
            setPhone(v);
            setPreview(null);
          }}
          autoFocus
          className="w-56"
        />
        <Button type="submit" size="sm" variant="secondary" loading={pending && !preview} disabled={phone.replace(/\D/g, "").length < 8}>
          Проверить
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={reset}>
          Отмена
        </Button>
      </form>

      {preview ? <PreviewBox preview={preview} currentUserId={currentUserId} pending={pending} onConfirm={() => confirm(preview)} /> : null}
    </div>
  );
}

function PreviewBox({ preview: p, currentUserId, pending, onConfirm }: { preview: MergePreviewDTO; currentUserId: string; pending: boolean; onConfirm: () => void }) {
  if (p.kind === "same") return <p className="text-sm text-muted">Этот номер уже есть у этого клиента.</p>;
  if (p.kind === "internal") return <p className="text-sm text-danger">Это номер сотрудника или из списка «Не клиенты» — добавить его клиенту нельзя.</p>;
  if (p.kind === "new") {
    return (
      <div className="space-y-2 text-sm">
        <p>Номера {formatPhone(p.phone)} в CRM нет — он станет вторым номером клиента. Сообщения и звонки с него будут попадать в эту сделку.</p>
        <Button size="sm" loading={pending} onClick={onConfirm}>
          Добавить номер
        </Button>
      </div>
    );
  }

  const blocked = p.deals.some((d) => d.blocked);
  const foreign = p.deals.filter((d) => d.ownerId && d.ownerId !== currentUserId);
  return (
    <div className="space-y-2 text-sm">
      <p>
        Номер {formatPhone(p.phone)} — у клиента <span className="font-semibold">«{p.contactName || "Без имени"}»</span>. Клиенты объединятся: его номер,
        переписка и звонки перейдут сюда.
      </p>
      {p.deals.length ? (
        <>
          <p className="text-muted">Его сделки объединятся с этой — заметки, задачи, файлы и переписка перейдут сюда, а сами сделки уйдут в архив:</p>
          <ul className="space-y-1">
            {p.deals.map((d) => (
              <li key={d.id} className="rounded-sm bg-sunken px-2.5 py-1.5">
                <span className="font-semibold">{formatDealNumber(d.number)}</span>
                {d.title ? ` «${d.title}»` : ""} · {d.stage} · {d.ownerId === currentUserId ? "ваша" : d.ownerName ? `ведёт ${d.ownerName}` : "без ответственного"}
                {d.blocked ? <span className="text-danger"> — {BLOCKED[d.blocked]}, объединить нельзя</span> : null}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-muted">Открытых сделок у него нет.</p>
      )}
      {p.closedCount ? <p className="text-muted">Закрытые сделки ({p.closedCount}) останутся как были.</p> : null}
      {foreign.map((d) => (
        <p key={d.id} className="rounded-sm border border-warning/40 bg-warning-soft px-2.5 py-1.5 text-warning">
          {foreignQuestion(d.ownerName)}
        </p>
      ))}
      {blocked ? (
        <p className="text-danger">Сделку с оплатой, замером или дозаказом объединить нельзя — обратитесь к руководителю.</p>
      ) : (
        <Button size="sm" variant={foreign.length ? "danger" : "primary"} loading={pending} onClick={onConfirm}>
          {p.deals.length ? "Объединить сделки" : "Объединить клиентов"}
        </Button>
      )}
    </div>
  );
}
