import "server-only";
import { headers } from "next/headers";
import { erpHost } from "./env";

/**
 * Запрос пришёл с адреса ERP (erp.demo-crm.example)? Нужен общим страницам (вход, код подтверждения), чтобы подписать их
 * «ERP», а не «CRM». Хост — из x-forwarded-host (nginx ставит его сам) или Host; подмена меняет только подпись.
 */
export async function isErpRequest(): Promise<boolean> {
  const erp = erpHost();
  if (!erp) return false;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  return host !== null && host.toLowerCase() === erp.toLowerCase();
}
