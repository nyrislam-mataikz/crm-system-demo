// Журнал службы — строки JSON в stdout (journald). Содержимое сообщений и номера клиентов сюда не попадают.

type Fields = Record<string, unknown>;

function line(level: "info" | "warn" | "error", event: string, fields?: Fields): void {
  const out = JSON.stringify({ t: new Date().toISOString(), level, event, ...(fields ?? {}) });
  if (level === "error") process.stderr.write(out + "\n");
  else process.stdout.write(out + "\n");
}

export function errorFields(err: unknown): Fields {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    const status = (err as { output?: { statusCode?: unknown } }).output?.statusCode;
    return { error: err.name, message: err.message.slice(0, 300), ...(code !== undefined ? { code: String(code) } : {}), ...(status !== undefined ? { status } : {}) };
  }
  return { error: String(err).slice(0, 300) };
}

export const log = {
  info: (event: string, fields?: Fields) => line("info", event, fields),
  warn: (event: string, fields?: Fields) => line("warn", event, fields),
  error: (event: string, fields?: Fields) => line("error", event, fields),
};
