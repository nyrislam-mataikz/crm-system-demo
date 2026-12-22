import "server-only";
import { bizToday, toBizParts } from "@/lib/domain/dates";
import { measurementBadge, type MeasurementBadge } from "@/lib/domain/measurement";
import type { MeasurementDTO } from "@/lib/server/dal/measurements";
import type { MeasurementFormData } from "./measurement-form";
import type { MeasurementSheetData } from "./measurement-sheet";
import type { VisitInfo } from "./visit-card";
import type { DoorFileDTO } from "@/lib/server/deal-files";

// Замер из DAL → данные для карточки выезда, формы бланка и печатного вида.

export function visitInfo(m: MeasurementDTO): VisitInfo {
  return {
    dealNumber: m.dealNumber,
    scheduledStart: m.scheduledStart,
    durationMin: m.durationMin,
    instructions: m.instructions,
    lat: m.lat,
    lng: m.lng,
    customerName: m.header.customerName,
    customerPhone: m.header.customerPhone,
    city: m.header.city,
    address: m.header.address,
    measurerName: m.measurerName,
  };
}

export function formData(m: MeasurementDTO, doorFiles: DoorFileDTO[] = []): MeasurementFormData {
  return {
    doorFiles,
    id: m.id,
    version: m.version,
    dealNumber: m.dealNumber,
    header: {
      customerName: m.header.customerName,
      customerPhone: m.header.customerPhone,
      city: m.header.city,
      address: m.header.address,
      formDate: m.header.formDate,
      productionTermDays: m.header.productionTermDays,
      installationRequired: m.header.installationRequired,
      measurerNotes: m.header.measurerNotes,
    },
    doors: m.doors,
    visitDate: m.scheduledStart ? toBizParts(new Date(m.scheduledStart)).date : null,
  };
}

export function sheetData(m: MeasurementDTO): MeasurementSheetData {
  return {
    dealNumber: m.dealNumber,
    measurerName: m.measurerName,
    doneAt: m.doneAt ? toBizParts(new Date(m.doneAt)).date : null,
    header: m.header,
    doors: m.doors,
  };
}

export function badgeOf(m: Pick<MeasurementDTO, "status" | "dueOn" | "scheduledStart" | "durationMin">): MeasurementBadge {
  return measurementBadge({ status: m.status, dueOn: m.dueOn, start: m.scheduledStart, durationMin: m.durationMin }, bizToday());
}
