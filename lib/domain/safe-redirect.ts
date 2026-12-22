// Куда вернуть пользователя после входа. Принимаем только свои относительные пути из белого списка,
// иначе — открытый редирект (в шаблоне проходило «/\evil.com», браузер читает его как //evil.com).

const ALLOWED_PREFIXES = [
  "/deals",
  "/inbox",
  "/contacts",
  "/tasks",
  "/team",
  "/measurements",
  "/search",
  "/notifications",
  "/profile",
  "/admin",
  "/m",
  // разделы ERP (erp.demo-crm.example)
  "/kpi",
  "/my-plan",
  "/payroll",
  "/expenses",
  "/workshop",
];

const SAFE_PATH_RE = /^\/[A-Za-z0-9\-_/]*(\?[A-Za-z0-9\-_=&%.]*)?$/;

export function safeNext(next: string | null | undefined, fallback = "/"): string {
  if (!next) return fallback;
  let value: string;
  try {
    value = decodeURIComponent(next);
  } catch {
    return fallback;
  }
  if (value.length > 300) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return fallback;
  if (!SAFE_PATH_RE.test(value)) return fallback;
  if (value === "/") return "/";
  const path = value.split("?")[0] ?? "";
  const ok = ALLOWED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
  return ok ? value : fallback;
}
