import type { Metadata } from "next";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { requireRole } from "@/lib/server/auth";
import { listPipelines, listStages } from "@/lib/server/dal/stages";
import { StageEditor } from "./stage-editor";

export const metadata: Metadata = { title: "Воронки" };

export default async function PipelinePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("admin");
  const raw = (await searchParams).pipeline;
  const pipelines = await listPipelines();
  const pipeline = pipelines.find((p) => p.code === raw) ?? pipelines.find((p) => p.isDefault) ?? pipelines[0];
  const stages = pipeline ? await listStages({ pipelineId: pipeline.id }) : [];
  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-5">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Управление</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Воронки</h1>
        <p className="mt-1 text-sm text-muted">
          {pipeline?.isDefault
            ? "Системные этапы («Новая заявка», «Предоплата получена», «Назначен замер», «Замер состоялся», «Успешно реализовано», «Закрыто и не реализовано») можно переименовать и перекрасить, но не убрать — на них работает автоматика и напоминания."
            : "Этапы цеха можно переименовывать, перекрашивать, добавлять и убирать. Сделку в цех переводят из карточки сделки — выбором этапа этой воронки."}
        </p>
      </div>
      {pipelines.length > 1 ? (
        <nav className="mb-4 flex gap-1" aria-label="Воронка">
          {pipelines.map((p) => (
            <Link
              key={p.id}
              href={p.isDefault ? "/admin/pipeline" : `/admin/pipeline?pipeline=${p.code}`}
              aria-current={p.id === pipeline?.id ? "page" : undefined}
              className={cn("rounded-pill px-3.5 py-1.5 text-sm font-medium", p.id === pipeline?.id ? "bg-inverse text-ink-inverse" : "text-muted hover:bg-sunken")}
            >
              {p.name}
            </Link>
          ))}
        </nav>
      ) : null}
      <Card>
        <StageEditor stages={stages.map((s) => ({ id: s.id, name: s.name, colorKey: s.colorKey, kind: s.kind, isSystem: s.isSystem, version: s.version }))} />
      </Card>
    </div>
  );
}
