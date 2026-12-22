import "server-only";
import { sipuniExt } from "@/lib/sipuni/events";
import { cleanLine } from "@/lib/text";
import { coreEnv, sipuniConfig, sipuniWebhookToken } from "../env";
import { sipuniCall } from "./api";

// Подключение телефонии: адреса для кабинета Sipuni и проверка ключа. Ключ и секрет на экран не выводятся.

export function sipuniUrls(): { events: string; responsible: string } | null {
  const token = sipuniWebhookToken();
  if (!token) return null;
  const base = `${new URL(coreEnv().APP_ORIGIN).origin}/api/webhooks/sipuni/${token}`;
  return { events: base, responsible: `${base}/responsible` };
}

/** Адреса для показа на экране: секрет скрыт (целиком его копируют из настроек сервера). */
export function maskedSipuniUrls(): { events: string; responsible: string } | null {
  const urls = sipuniUrls();
  if (!urls) return null;
  const mask = (u: string) => u.replace(/\/[A-Za-z0-9_-]{32,128}(\/|$)/, "/••••••••$1");
  return { events: mask(urls.events), responsible: mask(urls.responsible) };
}

export type SipuniOperator = { ext: string | null; name: string };

/**
 * «Проверить подключение»: список сотрудников АТС (statistic/operators, CSV «Login;Name;…»).
 * Заодно подсказка, какие внутренние номера есть в Sipuni.
 */
export async function checkSipuni(): Promise<{ ok: true; operators: SipuniOperator[] } | { ok: false; message: string }> {
  const cfg = sipuniConfig();
  const res = await sipuniCall({ op: "operators", path: "statistic/operators", params: [] });
  if (!res.ok) {
    if (res.notConfigured) return { ok: false, message: "На сервере не заданы номер кабинета и ключ интеграции Sipuni (SIPUNI_USER, SIPUNI_SECRET)." };
    if (res.timeout || res.status === 0) return { ok: false, message: "Sipuni не ответил — проверьте связь сервера с интернетом." };
    return { ok: false, message: "Sipuni не принял ключ: проверьте номер кабинета и ключ интеграции, включена ли «Интеграция по API»." };
  }
  const lines = res.body.replace(/^﻿/, "").split(/\r?\n/).filter(Boolean);
  if (lines.length && !/;/.test(lines[0]!)) return { ok: false, message: "Sipuni ответил в непонятном формате — проверьте ключ интеграции." };
  const operators: SipuniOperator[] = [];
  for (const line of lines.slice(1, 201)) {
    const [login, name] = line.split(";");
    operators.push({ ext: sipuniExt(null, login?.trim(), cfg.user) ?? (login && /^\d{2,6}$/.test(login.trim()) ? login.trim() : null), name: cleanLine(name, 120) ?? "" });
  }
  return { ok: true, operators };
}
