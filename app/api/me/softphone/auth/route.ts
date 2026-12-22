import { requireActor } from "@/lib/server/auth";

// Проверка для nginx (auth_request) перед WebSocket звонилки /sip-ws: пускаем только вошедших руководителей и менеджеров.
// Пароль SIP при этом всё равно проверяет сам шлюз — это второй замок.

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireActor(["admin", "manager"]);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  } catch {
    return new Response(null, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
}
