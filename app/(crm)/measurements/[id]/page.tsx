import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MeasurementForm } from "@/components/measurements/measurement-form";
import { MeasurementSheet } from "@/components/measurements/measurement-sheet";
import { badgeOf, formData, sheetData, visitInfo } from "@/components/measurements/view";
import { VisitCard } from "@/components/measurements/visit-card";
import { Card } from "@/components/ui/card";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { canMeasurement } from "@/lib/domain/policy";
import { requireRole } from "@/lib/server/auth";
import { getMeasurement } from "@/lib/server/dal/measurements";
import { listDoorFiles } from "@/lib/server/deal-files";
import { AppError } from "@/lib/server/errors";

export const metadata: Metadata = { title: "Бланк замера" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function MeasurementPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireRole("admin", "manager");
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  let m;
  try {
    m = await getMeasurement(user, id);
  } catch (err) {
    if (err instanceof AppError && (err.code === "not_found" || err.code === "forbidden")) notFound();
    throw err;
  }
  const facts = { measurer_id: m.measurerId, status: m.status };
  const dealHref = m.dealNumber ? `/deals/${m.dealNumber}` : undefined;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <nav className="flex flex-wrap gap-x-4 text-sm print:hidden">
        <Link href="/measurements" className="text-muted hover:text-ink">
          ← Замеры
        </Link>
        {dealHref ? (
          <Link href={dealHref} className="text-muted hover:text-ink">
            Сделка {formatDealNumber(m.dealNumber ?? 0)}
          </Link>
        ) : null}
      </nav>

      {m.status === "done" ? (
        <MeasurementSheet data={sheetData(m)} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
          <div className="min-w-0 lg:order-2 lg:sticky lg:top-8">
            <VisitCard v={visitInfo(m)} badge={badgeOf(m)} dealHref={dealHref} />
          </div>
          <div className="min-w-0 lg:order-1">
            {m.status === "scheduled" && canMeasurement(user, "edit_header", facts) ? (
              <MeasurementForm data={formData(m, await listDoorFiles(m.id))} canComplete={canMeasurement(user, "complete", facts)} />
            ) : (
              <Card className="p-5 text-sm">
                {m.status === "pending" ? (
                  <p>
                    Замерщик ещё не назначен.{" "}
                    {dealHref ? (
                      <Link href={dealHref} className="text-accent hover:underline">
                        Назначить в карточке сделки →
                      </Link>
                    ) : null}
                  </p>
                ) : (
                  <p className="text-muted">Замер отменён{m.cancelReason ? `: ${m.cancelReason}` : ""}.</p>
                )}
              </Card>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
