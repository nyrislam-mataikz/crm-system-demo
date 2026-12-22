/**
 * Создание первого руководителя (один раз, локально, с секретным ключом).
 *   npx tsx scripts/create-admin.ts --email boss@demo-crm.example --name "Имя Фамилия"
 * Пароль вводится в терминале (не попадает в историю шелла и в логи).
 * После первого входа CRM потребует подключить приложение-аутентификатор (MFA).
 */
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { createClient } from "@supabase/supabase-js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("Нужны SUPABASE_URL и SUPABASE_SECRET_KEY в окружении (например, из .env.local).");

  const email = arg("email")?.trim().toLowerCase();
  const fullName = arg("name")?.trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Укажите --email");
  if (!fullName || fullName.length < 2) throw new Error("Укажите --name");

  const rl = createInterface({ input: stdin, output: stdout, terminal: true });
  const password = await rl.question("Пароль (≥10 символов, буквы и цифры): ");
  rl.close();
  if (password.length < 10 || password.length > 72 || !/\d/.test(password) || !/[A-Za-zА-Яа-яЁё]/.test(password)) {
    throw new Error("Пароль не подходит: 10–72 символа, буквы и цифры.");
  }

  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`Не удалось создать пользователя: ${error?.message ?? "нет данных"}`);

  const { error: pErr } = await admin.from("profiles").insert({ id: data.user.id, full_name: fullName, email, role: "admin" });
  if (pErr) {
    await admin.auth.admin.deleteUser(data.user.id);
    throw new Error(`Не удалось создать профиль: ${pErr.message}`);
  }
  console.log(`Руководитель создан: ${email}. Войдите в CRM и подключите приложение-аутентификатор.`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
