import { NextResponse, type NextRequest } from "next/server";
import { erpRoute } from "@/lib/domain/erp-routing";
import { safeNext } from "@/lib/domain/safe-redirect";
import { SECTION_HEADER, waRoute } from "@/lib/domain/wa-routing";
import { coreEnv, erpHost, erpOrigin, isProd, softphoneWsUrl, storagePublicOrigin, waHost, waOrigin } from "@/lib/server/env";
import { refreshSession } from "@/lib/server/supabase/proxy-session";

// ⚠ proxy — не граница безопасности: каждая страница, Server Action и маршрут проверяют доступ сами.
// Здесь: обновление сессии (в т.ч. на prefetch), CSP с nonce, x-request-id, мягкий редирект на /login.

const PUBLIC_PAGES = new Set(["/login", "/privacy"]);

function isMachineEndpoint(pathname: string): boolean {
  // вебхуки и крон проверяют подпись/секрет сами; сессия им не нужна
  return pathname.startsWith("/api/webhooks/") || pathname.startsWith("/api/cron/") || pathname === "/api/health";
}

function buildCsp(nonce: string): string {
  const env = coreEnv();
  const storage = storagePublicOrigin();
  // повышать http→https имеет смысл только когда приложение само работает по https
  const httpsApp = env.APP_ORIGIN.startsWith("https://");
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isProd ? "" : " 'unsafe-eval'"}`,
    // В dev Turbopack вставляет CSS тегами <style> без nonce (горячая перезагрузка).
    // При наличии nonce браузер игнорирует 'unsafe-inline', поэтому в dev nonce в style-src не ставим.
    isProd ? `style-src 'self' 'nonce-${nonce}'` : "style-src 'self' 'unsafe-inline'",
    "style-src-attr 'unsafe-inline'",
    `img-src 'self' data: blob: ${storage}`,
    `media-src 'self' blob: ${storage}`,
    // браузер в Supabase не ходит — только картинки и записи по подписанным ссылкам
    // WebSocket звонилки (/sip-ws на этом же сайте) — явно: Safari не всегда считает wss «своим» по 'self'
    `connect-src 'self' ${new URL(softphoneWsUrl()).origin}${isProd ? "" : " ws: wss:"}`,
    "font-src 'self'",
    // просмотр PDF в CRM (PDF.js) рисует страницы в отдельном потоке
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(httpsApp ? ["upgrade-insecure-requests"] : []),
  ];
  return directives.join("; ");
}

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const requestId = crypto.randomUUID();

  if (isMachineEndpoint(pathname)) {
    const headers = new Headers(req.headers);
    headers.delete(SECTION_HEADER);
    headers.set("x-request-id", requestId);
    return NextResponse.next({ request: { headers } });
  }

  // ERP (erp.demo-crm.example) и WhatsApp для менеджеров (wa.demo-crm.example) — свои адреса этого же приложения: короткие
  // адреса ведут в раздел /erp или /wa; /erp/* и /wa на адресе CRM уходят на свой адрес. Без ERP_ORIGIN / WA_ORIGIN
  // раздел закрыт. Переход после Server Action (вход, MFA) Next отрисовывает внутренним запросом к самому себе: там Host —
  // localhost, а настоящий хост — в x-forwarded-host (его ставит nginx). Подделка заголовка безопасна: меняется лишь
  // раздел того же приложения для того же сотрудника.
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const crmOrigin = new URL(coreEnv().APP_ORIGIN).origin;
  const erp = erpRoute(host, pathname, erpHost(), erpOrigin(), crmOrigin);
  const route = erp.kind !== "pass" ? erp : waRoute(host, pathname, waHost(), waOrigin(), crmOrigin);
  if (route.kind === "not_found") return new NextResponse("Страница не найдена", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  if (route.kind === "redirect") return NextResponse.redirect(`${route.to}${search}`, 308);

  const { userId, applyCookies } = await refreshSession(req);

  // API для страниц (опрос чатов, файлы): маршруты сами отвечают 401; здесь только cookie и request-id
  if (pathname.startsWith("/api/")) {
    const headers = new Headers(req.headers);
    headers.delete(SECTION_HEADER);
    headers.set("x-request-id", requestId);
    return applyCookies(NextResponse.next({ request: { headers } }));
  }

  if (!userId && !PUBLIC_PAGES.has(pathname)) {
    const url = new URL("/login", req.url);
    const next = safeNext(`${pathname}${search}`, "");
    if (next && next !== "/") url.searchParams.set("next", next);
    return applyCookies(NextResponse.redirect(url));
  }

  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const csp = buildCsp(nonce);

  // headers берём ПОСЛЕ refreshSession: там в запрос уже записаны обновлённые cookie
  const headers = new Headers(req.headers);
  // раздел (wa / erp) выбирает только proxy по настоящему хосту: присланный браузером заголовок не доходит до правил rewrites
  headers.delete(SECTION_HEADER);
  if (route.kind === "rewrite") headers.set(SECTION_HEADER, erp.kind === "rewrite" ? "erp" : "wa");
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp); // из этого заголовка Next берёт nonce при рендере
  headers.set("x-request-id", requestId);

  // подмену адреса (wa: «/» → /wa, erp: «/kpi» → /erp/kpi) делает next.config.ts (rewrites по SECTION_HEADER),
  // а не NextResponse.rewrite — см. wa-routing.ts
  const res = applyCookies(NextResponse.next({ request: { headers } }));
  // Пока CSP не проверена на всех экранах, в бою её можно держать в режиме Report-Only (CSP_REPORT_ONLY=1)
  const cspHeader = process.env.CSP_REPORT_ONLY === "1" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
  res.headers.set(cspHeader, csp);
  res.headers.set("x-request-id", requestId);
  return res;
}

export const config = {
  // Включая /api и prefetch-запросы (иначе сессия на них не обновится); без статики.
  // Без /api/team/upload (файлы внутреннего чата до 40 МБ): proxy держал бы всё тело в памяти и обрезал его на
  // proxyClientMaxBodySize. Маршрут сам проверяет вход, Origin и размер; сессию обновляет опрос чата (раз в 4 с).
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|robots.txt|brand/|api/team/upload$).*)"],
};
