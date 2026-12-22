// Отчёты руководителей DEMO через ИИ (MCP, Streamable HTTP, без сессий).
// Доступ — по личному ключу руководителя (заголовок Authorization: Bearer … или адрес /mcp/<ключ>). Запросы к базе идут
// под ролью mcp_reader: она читает только представления схемы mcp (без телефонов, адресов и текстов переписки клиентов),
// писать не может. Каждый вызов инструмента пишется в app.mcp_audit. Ключи в журнал службы не пишутся.

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import pg from "pg";
import { z } from "zod";
import { checkSql } from "./sql.ts";

const PORT = Number(process.env.MCP_PORT ?? 3500);
const DB_URL = process.env.MCP_DATABASE_URL ?? "";
const MAX_ROWS = 2000;
const MAX_BODY = 256 * 1024;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

if (!/^postgres(ql)?:\/\/mcp_reader:/.test(DB_URL)) {
  console.error(JSON.stringify({ level: "error", event: "config", msg: "MCP_DATABASE_URL должен подключаться ролью mcp_reader" }));
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: DB_URL, max: 4, idleTimeoutMillis: 30_000, application_name: "demo-mcp" });

function log(level: "info" | "warn" | "error", event: string, extra: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ t: new Date().toISOString(), level, event, ...extra }));
}

// ── ключи ──

type Who = { tokenId: string; profileId: string; name: string };
const authCache = new Map<string, { who: Who; until: number }>();

async function authenticate(token: string): Promise<Who | null> {
  const hash = createHash("sha256").update(token).digest("hex");
  const cached = authCache.get(hash);
  if (cached && cached.until > Date.now()) return cached.who;
  const c = await pool.connect();
  try {
    await c.query("begin read write");
    const r = await c.query<{ token_id: string; profile_id: string; full_name: string }>("select * from mcp.auth($1)", [hash]);
    await c.query("commit");
    const row = r.rows[0];
    if (!row) {
      authCache.delete(hash);
      return null;
    }
    const who = { tokenId: row.token_id, profileId: row.profile_id, name: row.full_name };
    // отозванный ключ перестаёт работать не позже чем через минуту
    authCache.set(hash, { who, until: Date.now() + 60_000 });
    return who;
  } catch (err) {
    await c.query("rollback").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

async function audit(who: Who, tool: string, detail: string, rows: number | null, ms: number, ok: boolean): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("begin read write");
    await c.query("select mcp.log_call($1, $2, $3, $4, $5, $6)", [who.tokenId, tool, detail, rows, ms, ok]);
    await c.query("commit");
  } catch (err) {
    await c.query("rollback").catch(() => {});
    log("error", "audit_failed", { msg: err instanceof Error ? err.message : String(err) });
  } finally {
    c.release();
  }
}

// ── запросы: только чтение, ограничение времени и строк; после каждого — сброс настроек соединения ──

async function readOnly<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<pg.QueryResult<T>> {
  const c = await pool.connect();
  try {
    await c.query("begin read only");
    await c.query("set local statement_timeout = '15s'");
    await c.query("set local search_path = mcp, pg_catalog");
    const r = await c.query<T>(sql, params);
    await c.query("rollback");
    return r;
  } catch (err) {
    await c.query("rollback").catch(() => {});
    throw err;
  } finally {
    // запрос мог поменять настройки сессии (set_config): не переносим их на следующий
    await c.query("discard all").catch(() => {});
    c.release();
  }
}

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });

const INSTRUCTIONS = [
  "Данные CRM компании DEMO (двери, Казахстан) — только чтение, для отчётов руководителя.",
  "Сначала вызовите describe_data: там список представлений и столбцов с пояснениями. Затем query_sql (PostgreSQL, только SELECT/WITH).",
  "Время в базе — UTC (timestamptz). Для дней и часов по Алматы используйте (поле at time zone 'Asia/Almaty').",
  "Деньги — тенге (KZT). Сделки в архиве (archived) и слитые (merged) обычно не считают. Сделки до 22.10.2026 перенесены из amoCRM (imported_from_amo).",
  "Контакты клиентов (телефоны, адреса, почта) и тексты переписки недоступны намеренно.",
].join("\n");

function buildServer(who: Who): McpServer {
  const server = new McpServer({ name: "demo-crm-reports", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "describe_data",
    {
      title: "Какие данные есть",
      description: "Список представлений для отчётов (сделки, оплаты, звонки, замеры, задачи, история этапов, переписки, сотрудники) со столбцами и пояснениями.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const started = Date.now();
      const r = await readOnly<{ view: string; view_comment: string | null; col: string; type: string; col_comment: string | null }>(
        `select c.relname as view, obj_description(c.oid, 'pg_class') as view_comment, a.attname as col,
                format_type(a.atttypid, a.atttypmod) as type, col_description(c.oid, a.attnum) as col_comment
         from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid
         where n.nspname = 'mcp' and c.relkind = 'v' and a.attnum > 0 and not a.attisdropped
         order by c.relname, a.attnum`,
      );
      const views = new Map<string, { comment: string | null; cols: string[] }>();
      for (const row of r.rows) {
        const v = views.get(row.view) ?? { comment: row.view_comment, cols: [] };
        v.cols.push(`${row.col} ${row.type}${row.col_comment ? ` — ${row.col_comment}` : ""}`);
        views.set(row.view, v);
      }
      const out = [...views.entries()].map(([name, v]) => `mcp.${name}\n  ${v.comment ?? ""}\n  столбцы: ${v.cols.join("; ")}`).join("\n\n");
      void audit(who, "describe_data", "", views.size, Date.now() - started, true);
      return text(`${INSTRUCTIONS}\n\n${out}`);
    },
  );

  server.registerTool(
    "query_sql",
    {
      title: "Запрос к отчётам",
      description: `Выполнить один запрос PostgreSQL только на чтение (SELECT или WITH … SELECT) к представлениям mcp.*. Не больше ${MAX_ROWS} строк и 15 секунд. Ответ — JSON: columns, rows, truncated.`,
      inputSchema: { sql: z.string().min(1).max(10_000).describe("Запрос SELECT/WITH к представлениям mcp.*") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ sql }) => {
      const started = Date.now();
      const checked = checkSql(sql);
      if (!checked.ok) {
        void audit(who, "query_sql", sql, null, 0, false);
        return { ...text(`Запрос не принят: ${checked.reason}`), isError: true };
      }
      try {
        const r = await readOnly(`select * from (${checked.sql}) as q limit ${MAX_ROWS + 1}`);
        const truncated = r.rows.length > MAX_ROWS;
        const rows = truncated ? r.rows.slice(0, MAX_ROWS) : r.rows;
        const columns = r.fields.map((f) => f.name);
        void audit(who, "query_sql", sql, rows.length, Date.now() - started, true);
        return text(JSON.stringify({ columns, rows: rows.map((row) => columns.map((col) => (row as Record<string, unknown>)[col])), truncated }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        void audit(who, "query_sql", sql, null, Date.now() - started, false);
        return { ...text(`Ошибка запроса: ${msg}`), isError: true };
      }
    },
  );

  return server;
}

// ── HTTP ──

const hits = new Map<string, { n: number; reset: number }>();
function limited(key: string, max: number): boolean {
  const now = Date.now();
  const h = hits.get(key);
  if (!h || h.reset < now) {
    hits.set(key, { n: 1, reset: now + 60_000 });
    return false;
  }
  h.n += 1;
  return h.n > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  for (const [k, v] of authCache) if (v.until < now) authCache.delete(k);
}, 60_000).unref();

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("too_large");
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
}

const http = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/health") return send(res, 200, { ok: true });
  const m = /^\/mcp(?:\/([^/]+))?\/?$/.exec(url.pathname);
  if (!m) return send(res, 404, { error: "not_found" });

  const ip = (req.headers["x-real-ip"] as string | undefined) ?? req.socket.remoteAddress ?? "?";
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
  const token = bearer ?? m[1] ?? "";
  if (limited(`ip:${ip}`, 120)) return send(res, 429, { error: "too_many_requests" });
  if (!TOKEN_RE.test(token)) {
    limited(`bad:${ip}`, 0);
    return send(res, 401, { error: "unauthorized" });
  }
  if ((hits.get(`bad:${ip}`)?.n ?? 0) > 20) return send(res, 429, { error: "too_many_requests" });

  let who: Who | null;
  try {
    who = await authenticate(token);
  } catch (err) {
    log("error", "auth_failed", { msg: err instanceof Error ? err.message : String(err) });
    return send(res, 503, { error: "unavailable" });
  }
  if (!who) {
    limited(`bad:${ip}`, 0);
    log("warn", "unauthorized", { ip });
    return send(res, 401, { error: "unauthorized" });
  }
  if (limited(`tok:${who.tokenId}`, 60)) return send(res, 429, { error: "too_many_requests" });

  let body: unknown;
  if (req.method === "POST") {
    try {
      body = await readBody(req);
    } catch {
      return send(res, 400, { error: "bad_request" });
    }
  }

  const server = buildServer(who);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (err) {
    log("error", "request_failed", { msg: err instanceof Error ? err.message : String(err) });
    if (!res.headersSent) send(res, 500, { error: "internal" });
  }
});

http.listen(PORT, "127.0.0.1", () => log("info", "listening", { port: PORT }));
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    http.close();
    void pool.end().finally(() => process.exit(0));
  });
}
