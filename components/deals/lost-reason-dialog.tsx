"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select, Textarea } from "@/components/ui/field";

export type LostReasonOption = { id: string; name: string };

/** Перевод в «Отказ» требует причины — так видно, почему теряем клиентов. */
export function LostReasonDialog({
  open,
  reasons,
  onCancel,
  onConfirm,
  pending,
}: {
  open: boolean;
  reasons: LostReasonOption[];
  onCancel: () => void;
  onConfirm: (reasonId: string, comment: string) => void;
  pending?: boolean;
}) {
  const [reasonId, setReasonId] = useState("");
  const [comment, setComment] = useState("");

  return (
    <Dialog open={open} onClose={onCancel} title="Причина отказа">
      <Field label="Причина" htmlFor="lost-reason">
        <Select id="lost-reason" value={reasonId} onChange={(e) => setReasonId(e.target.value)} required>
          <option value="" disabled>
            Выберите причину
          </option>
          {reasons.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Комментарий (необязательно)" htmlFor="lost-comment">
        <Textarea id="lost-comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} rows={3} />
      </Field>
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={onCancel}>
          Отмена
        </Button>
        <Button variant="danger" className="flex-1" disabled={!reasonId} loading={pending} onClick={() => onConfirm(reasonId, comment)}>
          В отказ
        </Button>
      </div>
    </Dialog>
  );
}
