import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { SIP_EXT_RE, SIP_LOGIN_RE, SIP_SERVER_RE, lineState, parseRegistrations, validSipPassword, type ApplyStatus, type LineState } from "@/lib/sipuni/sip-lines";
import { softphoneLinesFile } from "./env";
import { AppError } from "./errors";

// SIP-номера звонилки: руководитель добавляет их в «Телефонии», CRM пишет файл (только владелец процесса CRM, права 600),
// служба demo-softphone (root) замечает изменение, пересобирает настройки Asterisk и пишет рядом status.json —
// вошёл ли каждый номер в Sipuni. Пароли из файла никуда не уходят: ни в браузер, ни в логи, ни в журнал действий.

const accountSchema = z.object({ login: z.string().regex(SIP_LOGIN_RE), password: z.string().refine(validSipPassword) });
const storeSchema = z.object({
  server: z.string().regex(SIP_SERVER_RE).nullable().optional(),
  accounts: z.record(z.string().regex(SIP_EXT_RE), accountSchema),
  updated_at: z.string().optional(),
});
type Store = { server: string | null; accounts: Record<string, { login: string; password: string }> };

const statusSchema = z.object({
  checked_at: z.string(),
  applied_hash: z.string().nullable(),
  failed_hash: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  registrations: z.string().max(65536),
});

const MAX_BYTES = 65536;

async function readRaw(path: string): Promise<Buffer | null> {
  try {
    const buf = await readFile(path);
    if (buf.length > MAX_BYTES) throw new AppError("internal", "Файл SIP-номеров слишком большой.");
    return buf;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

async function readStore(path: string): Promise<{ store: Store; hash: string | null }> {
  const raw = await readRaw(path);
  if (!raw) return { store: { server: null, accounts: {} }, hash: null };
  let json: unknown;
  try {
    json = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new AppError("internal", "Файл SIP-номеров повреждён.");
  }
  const parsed = storeSchema.safeParse(json);
  // в сообщении — ни содержимого, ни подробностей zod: там могли бы оказаться пароли
  if (!parsed.success) throw new AppError("internal", "Файл SIP-номеров повреждён.");
  return { store: { server: parsed.data.server ?? null, accounts: parsed.data.accounts }, hash: sha256(raw) };
}

/** Запись целиком через временный файл и переименование: служба применения никогда не увидит половину файла. */
async function writeStore(path: string, store: Store): Promise<void> {
  const sorted = Object.fromEntries(Object.entries(store.accounts).sort(([a], [b]) => a.localeCompare(b)));
  const body = `${JSON.stringify({ server: store.server, accounts: sorted, updated_at: new Date().toISOString() }, null, 2)}\n`;
  const tmp = join(dirname(path), `.accounts.${randomUUID()}.tmp`);
  try {
    await writeFile(tmp, body, { mode: 0o600, flag: "wx" });
    await rename(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

// CRM — один процесс: двое руководителей, сохраняющих номера одновременно, не затрут изменения друг друга
let queue: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

function requireFile(file: string | null): string {
  if (!file) throw new AppError("guard", "На этом сервере номера звонилки не настраиваются из CRM.");
  return file;
}

async function readStatus(file: string): Promise<ApplyStatus | null> {
  const raw = await readRaw(join(dirname(file), "status.json")).catch(() => null);
  if (!raw) return null;
  try {
    const s = statusSchema.parse(JSON.parse(raw.toString("utf8")));
    return {
      checkedAt: s.checked_at,
      appliedHash: s.applied_hash || null,
      failedHash: s.failed_hash || null,
      error: s.error || null,
      registrations: parseRegistrations(s.registrations),
    };
  } catch {
    return null;
  }
}

export type SipLineDTO = { ext: string; login: string; state: LineState };
export type SipLinesView =
  | { configured: false }
  | { configured: true; server: string | null; lines: SipLineDTO[]; checkedAt: string | null; error: string | null };

/** Номера для экрана руководителя — без паролей. */
export async function listSipLines(file: string | null = softphoneLinesFile()): Promise<SipLinesView> {
  if (!file) return { configured: false };
  const [{ store, hash }, status] = await Promise.all([readStore(file), readStatus(file)]);
  const lines = Object.entries(store.accounts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ext, a]) => ({ ext, login: a.login, state: lineState(ext, hash, status) }));
  return { configured: true, server: store.server, lines, checkedAt: status?.checkedAt ?? null, error: status?.error ?? null };
}

/** Добавить номер или заменить логин и пароль существующего. Адрес сервера задаётся один раз — с первым номером. */
export async function saveSipLine(
  input: { ext: string; login: string; password: string; server?: string },
  file: string | null = softphoneLinesFile(),
): Promise<{ replaced: boolean }> {
  const path = requireFile(file);
  return locked(async () => {
    const { store } = await readStore(path);
    const server = store.server ?? input.server ?? null;
    if (!server) throw new AppError("invalid", "Укажите адрес сервера Sipuni.");
    const replaced = input.ext in store.accounts;
    await writeStore(path, { server, accounts: { ...store.accounts, [input.ext]: { login: input.login, password: input.password } } });
    return { replaced };
  });
}

export async function removeSipLine(ext: string, file: string | null = softphoneLinesFile()): Promise<{ removed: boolean }> {
  const path = requireFile(file);
  return locked(async () => {
    const { store } = await readStore(path);
    if (!(ext in store.accounts)) return { removed: false };
    const accounts = Object.fromEntries(Object.entries(store.accounts).filter(([e]) => e !== ext));
    await writeStore(path, { server: store.server, accounts });
    return { removed: true };
  });
}

/** Есть ли у внутреннего номера SIP-линия. null — номера на этом сервере не ведутся из CRM (проверка не нужна). */
export async function hasSipLine(ext: string, file: string | null = softphoneLinesFile()): Promise<boolean | null> {
  if (!file) return null;
  const { store } = await readStore(file);
  return ext in store.accounts;
}
