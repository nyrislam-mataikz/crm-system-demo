// Проверка запроса от ИИ до базы. Главная защита — сама база: роль mcp_reader читает только представления mcp и не
// может писать, транзакция только на чтение, 15 секунд. Здесь — отсечь очевидное: несколько команд, комментарии
// (в них прячут лишнее), не-SELECT.

export type SqlCheck = { ok: true; sql: string } | { ok: false; reason: string };

export function checkSql(input: string): SqlCheck {
  const sql = input.trim().replace(/;\s*$/, "").trim();
  if (!sql) return { ok: false, reason: "пустой запрос" };
  if (sql.length > 10_000) return { ok: false, reason: "слишком длинный запрос" };
  if (sql.includes(";")) return { ok: false, reason: "только один запрос, без «;» внутри" };
  if (sql.includes("--") || sql.includes("/*")) return { ok: false, reason: "без комментариев в запросе" };
  if (!/^(select|with)\b/i.test(sql)) return { ok: false, reason: "только SELECT или WITH … SELECT" };
  return { ok: true, sql };
}
