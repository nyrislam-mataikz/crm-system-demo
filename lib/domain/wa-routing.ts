// WhatsApp для менеджеров живёт на отдельном адресе (wa.demo-crm.example), но это тот же сервер: «/» с этого хоста
// показывает раздел /wa (адрес в браузере остаётся коротким: «/?t=…» → app/(wa)/wa).
// Чистая функция — проверяется тестами без Next. Устроено так же, как ERP (erp.demo-crm.example).

/**
 * Служебный заголовок «какой раздел показать». Ставит только proxy.ts (входящий от браузера он всегда стирает), а саму
 * подмену адреса делает правило rewrites в next.config.ts. NextResponse.rewrite из proxy не годится: на сервере Next
 * слушает 127.0.0.1, а адрес запроса в proxy сам превращает в «localhost» — такой rewrite он считает внешним и
 * пытается открыть сам себя по https → 500 (так было на wa.demo-crm.example 18.11).
 */
export const SECTION_HEADER = "x-demo-section";
/** Правила next.config.ts: значение заголовка → раздел. Держится рядом с waRoute — тест сверяет их между собой. */
export const SECTION_REWRITES = [{ section: "wa", source: "/", destination: "/wa" }] as const;

export type WaRoute =
  | { kind: "pass" }
  /** хост WhatsApp: показать раздел /wa под адресом «/» */
  | { kind: "rewrite"; to: string }
  /** страница CRM на хосте WhatsApp (сделка, профиль) — открыть на адресе CRM; /wa на адресе CRM — на адрес WhatsApp */
  | { kind: "redirect"; to: string }
  /** /wa без настроенного адреса или двойной префикс на самом хосте WhatsApp — страницы нет */
  | { kind: "not_found" };

/** Общие с CRM адреса: вход, MFA, политика, API, статика — на хосте WhatsApp остаются как есть. */
const SHARED_PREFIXES = ["/login", "/privacy", "/api", "/_next"];

const startsWithAny = (pathname: string, prefixes: readonly string[]) => prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
const isWaPath = (pathname: string) => pathname === "/wa" || pathname.startsWith("/wa/");

/**
 * host — настоящий хост запроса (x-forwarded-host или Host, с портом); wa — хост из WA_ORIGIN (null — раздел выключен);
 * waOrigin — полный адрес раздела; crmOrigin — адрес CRM (туда уходят ссылки на сделки и профиль).
 */
export function waRoute(host: string | null, pathname: string, wa: string | null, waOrigin: string | null, crmOrigin: string): WaRoute {
  const onWaHost = wa !== null && host !== null && host.toLowerCase() === wa.toLowerCase();
  if (onWaHost) {
    if (startsWithAny(pathname, SHARED_PREFIXES)) return { kind: "pass" };
    if (pathname === "/") return { kind: "rewrite", to: "/wa" };
    if (isWaPath(pathname)) return { kind: "not_found" };
    return { kind: "redirect", to: `${crmOrigin}${pathname}` };
  }
  if (isWaPath(pathname)) {
    if (!waOrigin) return { kind: "not_found" };
    return { kind: "redirect", to: `${waOrigin}/` };
  }
  return { kind: "pass" };
}
