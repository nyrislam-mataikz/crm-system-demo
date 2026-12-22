// Проверка живости для хостинга/мониторинга. Никаких данных и подробностей наружу.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
