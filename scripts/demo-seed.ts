/**
 * DEMO CRM: заполнить локальную демо-базу тестовыми данными.
 *   npm run demo-seed
 * 1) создаёт 10 вымышленных сотрудников без паролей (в демо входят выбором сотрудника, DEMO_OPEN_LOGIN=on);
 * 2) запускает scripts/demo/seed.sql: клиенты, сделки за последние ~4 месяца, оплаты, замеры, цех, звонки, переписка WhatsApp,
 *    задачи, уведомления, чат команды, ERP (планы, оклады, авансы, расходы, станки, закрытые месяцы);
 * 3) подключает руководителю код входа и пишет ключ в .env.local (DEMO_ADMIN_TOTP_SECRET) — код подставляет сервер.
 * Только в пустую базу. По умолчанию — только локальная демо-база (Supabase на порту 56321); облачная (Supabase Cloud,
 * демо на Vercel) — явно: DEMO_SEED_REMOTE=yes, DEMO_DB_URL — прямое подключение к базе, DEMO_ENV_FILE — куда записать ключ кода.
 * Пересоздать с нуля: npx supabase db reset && npm run demo-seed
 * Данные написаны «на 21.12.2026»; при запуске в другой день все даты сдвигаются к сегодняшнему
 * (дни — на целые недели, чтобы не съехали выходные; месяцы планов и зарплат — на целые месяцы).
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { totpCode } from "../lib/demo/totp";

const url = process.env.SUPABASE_URL ?? "";
const key = process.env.SUPABASE_SECRET_KEY ?? "";
const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
const dbUrl = process.env.DEMO_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:56322/postgres";

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}
const remote = process.env.DEMO_SEED_REMOTE === "yes";
const envFile = process.env.DEMO_ENV_FILE ?? ".env.local";
if (remote) {
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url)) fail("DEMO_SEED_REMOTE: SUPABASE_URL должен быть адресом проекта https://<id>.supabase.co");
  if (!/^postgres(ql)?:\/\/\S+$/.test(dbUrl)) fail("DEMO_SEED_REMOTE: DEMO_DB_URL — строка подключения к облачной базе");
} else {
  if (url !== "http://127.0.0.1:56321") fail("demo-seed работает с локальной демо-базой: SUPABASE_URL=http://127.0.0.1:56321 в .env.local");
  if (!/^postgresql:\/\/postgres:postgres@127\.0\.0\.1:56322\/postgres$/.test(dbUrl)) fail("DEMO_DB_URL должен указывать на локальную демо-базу (порт 56322)");
}
if (!key || !publishableKey) fail("Нужны SUPABASE_SECRET_KEY и SUPABASE_PUBLISHABLE_KEY в .env.local (npx supabase status)");

type Staff = {
  email: string;
  name: string;
  role: "admin" | "manager" | "measurer";
  team?: "sales" | "workshop";
  ext?: string;
  phone: string;
  since: string;
  autoAssign?: boolean;
  reverse?: boolean;
};

// Все имена и номера вымышлены.
const STAFF: Staff[] = [
  { email: "admin@demo.local", name: "Арман Сейткали", role: "admin", phone: "+77000000010", since: "2026-08-20", reverse: true },
  { email: "alia@demo.local", name: "Алия Нурланова", role: "manager", team: "sales", ext: "201", phone: "+77000000011", since: "2026-08-25", autoAssign: true, reverse: true },
  { email: "dmitry@demo.local", name: "Дмитрий Ковалёв", role: "manager", team: "sales", ext: "202", phone: "+77000000012", since: "2026-08-25", autoAssign: true },
  { email: "zhanna@demo.local", name: "Жанна Абенова", role: "manager", team: "sales", ext: "203", phone: "+77000000013", since: "2026-08-25", autoAssign: true },
  { email: "timur@demo.local", name: "Тимур Есенов", role: "manager", team: "sales", ext: "204", phone: "+77000000014", since: "2026-09-29", autoAssign: true },
  { email: "maria@demo.local", name: "Мария Ли", role: "manager", team: "sales", ext: "205", phone: "+77000000015", since: "2026-08-25", autoAssign: true },
  { email: "sergey@demo.local", name: "Сергей Петренко", role: "manager", team: "workshop", phone: "+77000000016", since: "2026-08-25" },
  { email: "erbolat@demo.local", name: "Ерболат Касымов", role: "manager", team: "workshop", phone: "+77000000017", since: "2026-08-25" },
  { email: "nurzhan@demo.local", name: "Нуржан Ахметов", role: "measurer", phone: "+77000000018", since: "2026-08-25" },
  { email: "oleg@demo.local", name: "Олег Смирнов", role: "measurer", phone: "+77000000019", since: "2026-08-25" },
];

// День, на который написаны данные, и сдвиг к сегодняшнему дню (Алматы).
const AUTHORED = "2026-12-21";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Almaty" }).format(new Date());
const dayMs = 86_400_000;
const shiftDays = Math.floor((Date.parse(today) - Date.parse(AUTHORED)) / dayMs / 7) * 7;
const shiftMonths = (+today.slice(0, 4) - +AUTHORED.slice(0, 4)) * 12 + (+today.slice(5, 7) - +AUTHORED.slice(5, 7));

function shiftDate(ymd: string): string {
  const [y = 0, m = 1, d = 1] = ymd.split("-").map(Number);
  // первое число — это месяц (план, зарплата, начало периода): двигаем на целые месяцы
  const t = d === 1 ? Date.UTC(y, m - 1 + shiftMonths, 1) : Date.UTC(y, m - 1, d) + shiftDays * dayMs;
  return new Date(t).toISOString().slice(0, 10);
}
// даты в SQL записаны только литералами вида '2026-11-14' или '2026-11-14 18:00+05'
const shiftSql = (sql: string) => sql.replace(/'(\d{4}-\d{2}-\d{2})( [^']*)?'/g, (_m, ymd: string, rest?: string) => `'${shiftDate(ymd)}${rest ?? ""}'`);

const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

/** Записать (или заменить) строку NAME=value в DEMO_ENV_FILE (по умолчанию .env.local); права файла сохраняются. */
function setEnvLocal(name: string, value: string) {
  const path = envFile;
  const lines = readFileSync(path, "utf8").split("\n").filter((l) => !l.startsWith(`${name}=`));
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  writeFileSync(path, `${lines.join("\n")}\n${name}=${value}\n`);
}

/**
 * Код входа руководителя (второй фактор) подключается по-настоящему, как с телефона, но ключ остаётся у сервера:
 * при входе из демо-списка сервер сам вводит код, и сессия руководителя полноценная (aal2) — права не ослаблены.
 */
async function connectAdminCode(adminId: string, adminEmail: string) {
  const { data: old } = await db.auth.admin.mfa.listFactors({ userId: adminId });
  for (const f of old?.factors ?? []) await db.auth.admin.mfa.deleteFactor({ id: f.id, userId: adminId });
  const { data: link, error: linkErr } = await db.auth.admin.generateLink({ type: "magiclink", email: adminEmail });
  if (linkErr || !link.properties?.hashed_token) throw linkErr ?? new Error("generateLink: нет токена");
  const as = createClient(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: otpErr } = await as.auth.verifyOtp({ type: "magiclink", token_hash: link.properties.hashed_token });
  if (otpErr) throw otpErr;
  const { data: en, error: enErr } = await as.auth.mfa.enroll({ factorType: "totp", issuer: "DEMO CRM", friendlyName: "DEMO CRM (код подставляет сервер)" });
  if (enErr || !en) throw enErr ?? new Error("mfa.enroll");
  const { error: vErr } = await as.auth.mfa.challengeAndVerify({ factorId: en.id, code: totpCode(en.totp.secret) });
  if (vErr) throw vErr;
  await as.auth.signOut({ scope: "local" });
  setEnvLocal("DEMO_ADMIN_TOTP_SECRET", en.totp.secret);
}

async function main() {
  const { count, error: cErr } = await db.from("deals").select("id", { count: "exact", head: true });
  if (cErr) throw cErr;
  if (count) fail("В демо-базе уже есть сделки. Пересоздать с нуля: npx supabase db reset && npm run demo-seed");

  const { data: list, error: lErr } = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (lErr) throw lErr;
  let adminId = "";
  for (const s of STAFF) {
    const existing = list.users.find((u) => u.email === s.email);
    let id: string;
    if (existing) {
      id = existing.id;
    } else {
      // без пароля: войти можно только из демо-списка на странице входа
      const { data, error } = await db.auth.admin.createUser({ email: s.email, email_confirm: true });
      if (error || !data.user) throw error ?? new Error("createUser");
      id = data.user.id;
    }
    const { error: pErr } = await db.from("profiles").upsert({
      id,
      email: s.email,
      full_name: s.name,
      role: s.role,
      team: s.team ?? "sales",
      sipuni_ext: s.ext ?? null,
      phone_e164: s.phone,
      active: true,
      must_change_password: false,
      auto_assign: s.autoAssign ?? false,
      can_reverse_payments: s.reverse ?? false,
      created_at: `${shiftDate(s.since)}T10:00:00+05:00`,
    });
    if (pErr) throw pErr;
    if (s.role === "admin") adminId = id;
  }
  console.log(`Сотрудники: ${STAFF.length}. Заполняю данные${shiftDays || shiftMonths ? ` (даты сдвинуты к ${today})` : ""}…`);

  const sql = shiftSql(readFileSync("scripts/demo/seed.sql", "utf8"));
  const r = spawnSync("psql", [dbUrl, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], { input: sql, stdio: ["pipe", "inherit", "inherit"] });
  if (r.error) fail(`Не удалось запустить psql: ${r.error.message}`);
  if (r.status !== 0) fail("Заполнение остановлено с ошибкой (см. выше). База не изменена: всё выполняется одной транзакцией.");

  await connectAdminCode(adminId, "admin@demo.local");

  if (remote) {
    console.log(`\nГотово. Ключ кода руководителя записан в ${envFile} (DEMO_ADMIN_TOTP_SECRET) — перенесите его в переменные окружения хостинга.`);
    return;
  }
  console.log("\nГотово. Вход в DEMO CRM: http://localhost:3200 — выберите сотрудника, пароль и код с телефона не нужны.");
  if (process.env.DEMO_OPEN_LOGIN !== "on") console.log("Внимание: в .env.local нет DEMO_OPEN_LOGIN=on — будет обычный вход по паролю.");
  console.log("Если сервер (npm run dev) уже запущен — перезапустите его: ключ входа руководителя обновился в .env.local.");
}

main().catch((e: unknown) => fail(e instanceof Error ? e.message : JSON.stringify(e)));
