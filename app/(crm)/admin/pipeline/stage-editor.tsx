"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { StageDot } from "@/components/deals/bits";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { COLOR_KEYS, type ColorKey } from "@/lib/domain/stages";
import { addStageAction, archiveStageAction, moveStageOrderAction, updateStageAction } from "./actions";

const COLOR_LABEL: Record<ColorKey, string> = {
  slate: "Серый",
  blue: "Синий",
  sky: "Голубой",
  teal: "Бирюзовый",
  green: "Зелёный",
  lime: "Салатовый",
  amber: "Янтарный",
  orange: "Оранжевый",
  red: "Красный",
  violet: "Фиолетовый",
};

type Stage = { id: string; name: string; colorKey: ColorKey; kind: "open" | "won" | "lost"; isSystem: boolean; version: number };

type Result = { ok: true } | { ok: false; message: string };

function useRun() {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const run = (fn: () => Promise<Result>, ok?: string) =>
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) toast.show(r.message, "error");
      else {
        if (ok) toast.show(ok, "success");
        router.refresh();
      }
    });
  return { pending, run };
}

const asResult = (r: { ok: true } | { ok: false; message: string }): Result => (r.ok ? { ok: true } : { ok: false, message: r.message });

function StageRow({ stage, first, last }: { stage: Stage; first: boolean; last: boolean }) {
  const { pending, run } = useRun();
  const [name, setName] = useState(stage.name);
  const [color, setColor] = useState<ColorKey>(stage.colorKey);
  const dirty = name !== stage.name || color !== stage.colorKey;

  return (
    <li className="flex flex-wrap items-center gap-2 px-4 py-3">
      <StageDot colorKey={color} />
      <label className="sr-only" htmlFor={`st-${stage.id}`}>
        Название этапа
      </label>
      <Input id={`st-${stage.id}`} className="w-56 py-1.5" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
      <label className="sr-only" htmlFor={`sc-${stage.id}`}>
        Цвет
      </label>
      <Select id={`sc-${stage.id}`} inline className="py-1.5 text-sm" value={color} onChange={(e) => setColor(e.target.value as ColorKey)}>
        {COLOR_KEYS.map((c) => (
          <option key={c} value={c}>
            {COLOR_LABEL[c]}
          </option>
        ))}
      </Select>
      {stage.isSystem ? <Badge>Системный</Badge> : null}
      <div className="ml-auto flex items-center gap-1">
        {dirty ? (
          <Button size="sm" loading={pending} onClick={() => run(async () => asResult(await updateStageAction({ stageId: stage.id, version: stage.version, name, colorKey: color })), "Сохранено")}>
            Сохранить
          </Button>
        ) : null}
        {stage.kind === "open" ? (
          <>
            <Button size="sm" variant="ghost" disabled={pending || first} aria-label="Выше" onClick={() => run(async () => asResult(await moveStageOrderAction({ stageId: stage.id, direction: "up" })))}>
              ↑
            </Button>
            <Button size="sm" variant="ghost" disabled={pending || last} aria-label="Ниже" onClick={() => run(async () => asResult(await moveStageOrderAction({ stageId: stage.id, direction: "down" })))}>
              ↓
            </Button>
          </>
        ) : null}
        {!stage.isSystem ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => {
              if (!window.confirm(`Убрать этап «${stage.name}»? В нём не должно быть открытых сделок.`)) return;
              run(async () => asResult(await archiveStageAction({ stageId: stage.id, version: stage.version })), "Этап убран");
            }}
          >
            Убрать
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export function StageEditor({ stages }: { stages: Stage[] }) {
  const { pending, run } = useRun();
  const open = stages.filter((s) => s.kind === "open");
  const [newName, setNewName] = useState("");
  const [after, setAfter] = useState(open[open.length - 1]?.id ?? "");

  return (
    <>
      <ul className="divide-y divide-rule">
        {stages.map((s) => {
          const idx = open.findIndex((o) => o.id === s.id);
          return <StageRow key={s.id} stage={s} first={idx === 0} last={idx === open.length - 1} />;
        })}
      </ul>
      <form
        className="flex flex-wrap items-end gap-2 border-t border-rule p-4"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const r = await addStageAction({ name: newName, colorKey: "slate", afterStageId: after });
            if (r.ok) setNewName("");
            return asResult(r);
          }, "Этап добавлен");
        }}
      >
        <div>
          <label htmlFor="new-stage" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">
            Новый этап
          </label>
          <Input id="new-stage" className="w-56" value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={60} placeholder="Например: Доставка" />
        </div>
        <div>
          <label htmlFor="new-stage-after" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">
            После этапа
          </label>
          <Select id="new-stage-after" inline value={after} onChange={(e) => setAfter(e.target.value)}>
            {open.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" variant="secondary" disabled={!newName.trim()} loading={pending}>
          Добавить
        </Button>
      </form>
    </>
  );
}
