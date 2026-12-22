import { sipuniPhone } from "@/lib/sipuni/events";
import { responsibleForPhone } from "@/lib/server/dal/calls";
import { sipuniWebhookToken } from "@/lib/server/env";
import { errorFields, log } from "@/lib/server/log";
import { safeEqual } from "@/lib/server/request";

// «Звонок на ответственного менеджера»: функция схемы Sipuni «HTTP-запрос» спрашивает CRM, кому звонить
// (GET ?fromnum=…&tonum=…). Ответ {"choice":1,"number":"<внутренний>","name":"<что показать на телефоне>"} — звонок идёт
// ответственному за открытую сделку клиента; {"choice":0} — по обычной схеме. Только чтение; защита — секрет в адресе.

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request, ctx: RouteContext<"/api/webhooks/sipuni/[token]/responsible">) {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const secret = sipuniWebhookToken();
  const { token } = await ctx.params;
  if (!secret || !safeEqual(token, secret)) return json({ choice: 0 }, secret ? 404 : 500);

  const phone = sipuniPhone(new URL(req.url).searchParams.get("fromnum"));
  if (!phone) return json({ choice: 0 });
  try {
    const r = await responsibleForPhone(phone, requestId);
    if (!r) return json({ choice: 0 });
    // на экране телефона менеджера — имя клиента и номер сделки
    const name = `${r.clientName || "Клиент"} · №${r.dealNumber}`.slice(0, 60);
    return json({ choice: 1, number: r.ext, name });
  } catch (err) {
    log.error("sipuni_responsible_failed", { request_id: requestId, ...errorFields(err) });
    // что бы ни случилось — звонок не должен потеряться: обычная схема
    return json({ choice: 0 });
  }
}
