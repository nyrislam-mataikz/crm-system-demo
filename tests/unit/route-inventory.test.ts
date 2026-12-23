import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Статическая инвентаризация точек входа: у каждого маршрута API есть проверка «кто пришёл»,
// каждое изменение данных из браузера идёт через defineAction. Новая точка входа без защиты
// уронит этот тест — её придётся либо защитить, либо осознанно внести в список исключений.

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const APP = join(ROOT, "app");

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

const files = walk(APP);
const rel = (f: string) => relative(ROOT, f);

/** Маршруты без сессии и без подписи — только проверка живости. */
const PUBLIC_ROUTES = new Set(["app/api/health/route.ts"]);

/** Действия с собственной защитой (форма входа, MFA, смена пароля, тема оформления). */
const RAW_ACTIONS = new Set([
  "loginAction",
  "demoLoginAction", // DEMO CRM: вход выбранным сотрудником, только при DEMO_OPEN_LOGIN=on
  "demoAccessAction", // DEMO CRM: общий код доступа к демо (лимит неудач по IP)
  "logoutAction",
  "startTotpEnrollAction",
  "confirmTotpEnrollAction",
  "verifyTotpAction",
  "changePasswordAction",
  "setThemeAction",
  "setSidebarAction",
  "setTaskDatesAction",
]);

describe("инвентаризация точек входа", () => {
  const routes = files.filter((f) => f.endsWith("/route.ts"));

  it("маршруты найдены", () => {
    expect(routes.length).toBeGreaterThan(3);
  });

  it("каждый маршрут API проверяет, кто пришёл", () => {
    const problems: string[] = [];
    for (const f of routes) {
      const name = rel(f);
      if (PUBLIC_ROUTES.has(name)) continue;
      const src = readFileSync(f, "utf8");
      const session = src.includes("requireActor(");
      // вебхуки без подписи (Wazzup, Sipuni, формы сайта, мост WhatsApp) — секрет в адресе или заголовке, сравнение за постоянное время
      const webhook = src.includes("safeEqual(") && /(wazzup|wa|sipuni|site)WebhookToken\(/.test(src);
      const cron = src.includes("bearer(") && src.includes("safeEqual(") && src.includes('optionalSecret("CRON_SECRET")');
      if (!session && !webhook && !cron) problems.push(`${name}: нет проверки сессии, подписи или секрета`);
      if (name.includes("/api/webhooks/") && !webhook) problems.push(`${name}: вебхук без проверки секрета`);
      if (name.includes("/api/cron/") && !cron) problems.push(`${name}: крон без секрета`);
    }
    expect(problems).toEqual([]);
  });

  it("POST/PUT/PATCH/DELETE с cookie-сессией проверяют Origin (защита от CSRF)", () => {
    const problems: string[] = [];
    for (const f of routes) {
      const src = readFileSync(f, "utf8");
      const mutating = /export\s+(async\s+)?function\s+(POST|PUT|PATCH|DELETE)\b/.test(src);
      if (mutating && src.includes("requireActor(") && !src.includes("assertSameOrigin(")) problems.push(rel(f));
    }
    expect(problems).toEqual([]);
  });

  it("GET-маршруты ничего не меняют (нет вызовов записи)", () => {
    const problems: string[] = [];
    for (const f of routes) {
      const src = readFileSync(f, "utf8");
      if (/export\s+(async\s+)?function\s+(POST|PUT|PATCH|DELETE)\b/.test(src)) continue;
      if (/\.(insert|update|upsert|delete)\(|\.rpc\(\s*["']svc_/.test(src)) problems.push(rel(f));
    }
    expect(problems).toEqual([]);
  });

  it("Server Actions — только через defineAction (кроме перечисленных исключений)", () => {
    const problems: string[] = [];
    for (const f of files.filter((x) => /\.(ts|tsx)$/.test(x))) {
      const src = readFileSync(f, "utf8");
      if (!/^\s*["']use server["'];?/m.test(src.split("\n").slice(0, 3).join("\n"))) continue;
      for (const m of src.matchAll(/^export\s+(?:async\s+)?(const|let|function)\s+(\w+)(.*)$/gm)) {
        const [, kind, name, rest] = m;
        if (kind === "function" ? !RAW_ACTIONS.has(name!) : !/=\s*defineAction\(/.test(rest!)) problems.push(`${rel(f)}: ${name}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
