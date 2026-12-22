// ERP живёт на отдельном адресе (erp.demo-crm.example), но это тот же сервер: запросы с хоста ERP показывают раздел /erp
// (адрес в браузере остаётся коротким: /kpi → app/(erp)/erp/kpi). Подмену делает правило next.config.ts по заголовку
// раздела, который ставит proxy.ts (почему не NextResponse.rewrite — см. SECTION_HEADER в wa-routing.ts).
// Чистая функция — проверяется тестами без Next.

/** Правило next.config.ts для раздела erp: любой адрес → /erp/…; совпадает с «to» у erpRoute (сверяет тест). */
export const ERP_SECTION_REWRITES = [{ section: "erp", source: "/:path*", destination: "/erp/:path*" }] as const;

export type ErpRoute =
  | { kind: "pass" }
  /** хост ERP: показать страницу раздела /erp под коротким адресом */
  | { kind: "rewrite"; to: string }
  /** /erp/* на адресе CRM: отправить на адрес ERP */
  | { kind: "redirect"; to: string }
  /** /erp/* без настроенной ERP или на самом хосте ERP (двойной префикс) — страницы нет */
  | { kind: "not_found" };

/** Общие с CRM страницы: вход, MFA, API — на хосте ERP остаются как есть. */
const SHARED_PREFIXES = ["/login", "/privacy", "/api", "/_next"];
/** Страницы в оболочке CRM (профиль, уведомления): на хосте ERP отправляем на адрес CRM — там их меню работает. */
const CRM_SHELL_PREFIXES = ["/profile", "/notifications"];

const startsWithAny = (pathname: string, prefixes: readonly string[]) => prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));

function isShared(pathname: string): boolean {
  return startsWithAny(pathname, SHARED_PREFIXES);
}

function isErpPath(pathname: string): boolean {
  return pathname === "/erp" || pathname.startsWith("/erp/");
}

/**
 * host — заголовок Host запроса (с портом); erp — хост ERP из ERP_ORIGIN (null — ERP выключена);
 * erpOrigin — полный адрес ERP для редиректа; crmOrigin — адрес CRM (профиль и уведомления ведут туда).
 */
export function erpRoute(host: string | null, pathname: string, erp: string | null, erpOrigin: string | null, crmOrigin: string | null = null): ErpRoute {
  const onErpHost = erp !== null && host !== null && host.toLowerCase() === erp.toLowerCase();
  if (onErpHost) {
    if (isShared(pathname)) return { kind: "pass" };
    if (crmOrigin && startsWithAny(pathname, CRM_SHELL_PREFIXES)) return { kind: "redirect", to: `${crmOrigin}${pathname}` };
    if (isErpPath(pathname)) return { kind: "not_found" };
    return { kind: "rewrite", to: pathname === "/" ? "/erp" : `/erp${pathname}` };
  }
  if (isErpPath(pathname)) {
    if (!erpOrigin) return { kind: "not_found" };
    const rest = pathname === "/erp" ? "/" : pathname.slice("/erp".length);
    return { kind: "redirect", to: `${erpOrigin}${rest}` };
  }
  return { kind: "pass" };
}
