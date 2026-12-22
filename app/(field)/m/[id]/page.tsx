import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MeasurementForm } from "@/components/measurements/measurement-form";
import { MeasurementSheet } from "@/components/measurements/measurement-sheet";
import { badgeOf, formData, sheetData, visitInfo } from "@/components/measurements/view";
import { VisitCard } from "@/components/measurements/visit-card";
import { Card } from "@/components/ui/card";
import { canMeasurement } from "@/lib/domain/policy";
import { requireRole } from "@/lib/server/auth";
import { getMeasurement } from "@/lib/server/dal/measurements";
import { listDoorFiles } from "@/lib/server/deal-files";
import { AppError } from "@/lib/server/errors";

export const metadata: Metadata = { title: "Замер" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Выезд замерщика с телефона: адрес и звонок клиенту, затем бланк по дверям и «Замер выполнен». */
export default async function VisitPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireRole("measurer", "admin");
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

  return (
    <div className="space-y-4">
      <nav className="text-sm print:hidden">
        <Link href="/m" className="text-muted hover:text-ink">
          ← Мои замеры
        </Link>
      </nav>
      {m.status === "done" ? (
        <MeasurementSheet data={sheetData(m)} />
      ) : (
        <>
          <VisitCard v={visitInfo(m)} badge={badgeOf(m)} />
          {m.status === "scheduled" && canMeasurement(user, "edit_header", facts) ? (
            <MeasurementForm data={formData(m, await listDoorFiles(m.id))} canComplete={canMeasurement(user, "complete", facts)} layout="field" />
          ) : (
            <Card className="p-5 text-sm text-muted">
              {m.status === "pending" ? "Замерщик ещё не назначен." : `Замер отменён${m.cancelReason ? `: ${m.cancelReason}` : ""}.`}
            </Card>
          )}
        </>
      )}
    </div>
  );
}
