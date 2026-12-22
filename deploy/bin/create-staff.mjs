// Заводит сотрудников на сервере (как «Команда» → «Добавить»): учётка входа + профиль с ролью,
// временный пароль (при первом входе — обязательная смена). Список — JSON-строки в stdin:
//   {"email":"…","name":"…","role":"admin|manager|measurer","amo_user_id":123}
// Запуск на сервере: node /opt/demo/bin/create-staff.mjs < staff.ndjson   (читает /etc/demo-crm/env)
import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync("/etc/demo-crm/env", "utf8").split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const URL_ = env.SUPABASE_URL;
const H = { apikey: env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${env.SUPABASE_SECRET_KEY}`, "Content-Type": "application/json" };
const ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const temp = () => {
  let v = "";
  do v = Array.from({ length: 14 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  while (!/\d/.test(v) || !/[A-Za-z]/.test(v));
  return v;
};

const lines = readFileSync(0, "utf8").split("\n").filter((l) => l.trim());
for (const line of lines) {
  const s = JSON.parse(line);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.email) || !["admin", "manager", "measurer"].includes(s.role)) throw new Error(`неверная строка: ${line}`);
  const email = s.email.toLowerCase();
  const password = temp();
  const r = await fetch(`${URL_}/auth/v1/admin/users`, { method: "POST", headers: H, body: JSON.stringify({ email, password, email_confirm: true }) });
  const body = await r.json();
  if (!r.ok) {
    console.log(`${email}: не создан — ${body.msg ?? body.message ?? r.status}`);
    continue;
  }
  const p = await fetch(`${URL_}/rest/v1/profiles`, {
    method: "POST",
    headers: { ...H, Prefer: "return=minimal", "x-actor-kind": "system" },
    body: JSON.stringify({ id: body.id, full_name: s.name, email, role: s.role, must_change_password: true, amo_user_id: s.amo_user_id ?? null }),
  });
  if (!p.ok) {
    await fetch(`${URL_}/auth/v1/admin/users/${body.id}`, { method: "DELETE", headers: H });
    console.log(`${email}: профиль не создан — ${await p.text()}`);
    continue;
  }
  console.log(`${s.role}\t${email}\t${password}\t${s.name}`);
}
