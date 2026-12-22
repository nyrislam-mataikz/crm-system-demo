#!/usr/bin/env node
// SIP-номера звонилки из CRM — помощник службы применения (deploy/bin/softphone-apply.sh, запуск от root).
//
// Файл номеров пишет процесс CRM (пользователь demo) в /var/lib/demo/softphone. Root читает его осторожно: не переходит
// по символическим ссылкам, читает только обычный файл до 64 КБ и никогда не выводит его содержимое (там пароли) — ни на
// экран, ни в status.json. status.json для CRM пишется через новый временный файл и переименование, а не поверх
// существующего: иначе подложенная ссылка заставила бы root писать в чужой файл.
//
//   node lines.mjs migrate  <старый sip.json> <accounts.json>   — один раз перенести номера из /etc/demo-crm/sip.json
//   node lines.mjs snapshot <accounts.json> <копия для root>     — проверить и скопировать; на экран — только sha256
//   node lines.mjs status   <status.json> <applied> <failed> <ошибка> — записать состояние регистраций для CRM
//
// Для проверки на компьютере разработчика: LINES_OWNER="uid:gid" (вместо пользователя demo), ASTERISK_CMD (вместо asterisk).
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fchownSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

const MAX = 65536;
const fail = (code) => {
  process.stderr.write(`${code}\n`);
  process.exit(2);
};

function owner() {
  const o = process.env.LINES_OWNER;
  if (o && /^\d+:\d+$/.test(o)) return o.split(":").map(Number);
  const line = readFileSync("/etc/passwd", "utf8")
    .split("\n")
    .find((l) => l.startsWith("demo:"));
  if (!line) fail("no_demo_user");
  const [, , uid, gid] = line.split(":");
  return [Number(uid), Number(gid)];
}

/** Записать файл для CRM: новый временный файл (O_EXCL, без ссылок) → владелец demo → переименование. */
function writeForCrm(path, body, mode) {
  const [uid, gid] = owner();
  const tmp = join(dirname(path), `.${randomBytes(8).toString("hex")}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
  try {
    fchownSync(fd, uid, gid);
    writeSync(fd, body);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, path);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* уже нет */
    }
    throw err;
  }
}

/** Прочитать файл номеров: только обычный файл, без перехода по ссылке, не больше 64 КБ. */
function readAccounts(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    fail("cannot_open");
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX) fail("bad_file");
    const buf = readFileSync(fd);
    if (buf.length > MAX) fail("bad_file");
    return buf;
  } finally {
    closeSync(fd);
  }
}

/** Минимальная проверка формы; логины и пароли посимвольно проверяет render.mjs. Ошибка — только код, без содержимого. */
function parseAccounts(buf) {
  let data;
  try {
    data = JSON.parse(buf.toString("utf8"));
  } catch {
    fail("bad_json");
  }
  if (!data || typeof data !== "object" || typeof data.server !== "string" || !data.accounts || typeof data.accounts !== "object" || Array.isArray(data.accounts)) {
    fail("bad_shape");
  }
  const accounts = {};
  for (const [ext, a] of Object.entries(data.accounts)) {
    if (!/^\d{3,5}$/.test(ext) || !a || typeof a.login !== "string" || typeof a.password !== "string") fail("bad_shape");
    accounts[ext] = { login: a.login, password: a.password };
  }
  return { server: data.server, accounts };
}

const [cmd, ...args] = process.argv.slice(2);

if (cmd === "snapshot") {
  const [src, dest] = args;
  const buf = readAccounts(src);
  const data = parseAccounts(buf);
  writeFileSync(dest, JSON.stringify(data), { mode: 0o600 });
  process.stdout.write(createHash("sha256").update(buf).digest("hex"));
} else if (cmd === "migrate") {
  const [legacy, dest] = args;
  try {
    lstatSync(dest);
    process.exit(0); // файл номеров уже есть — CRM ведёт номера сама
  } catch {
    /* нет — переносим */
  }
  let legacyBuf;
  try {
    legacyBuf = readFileSync(legacy);
  } catch {
    process.exit(0); // старого файла нет — номера добавят в CRM
  }
  const data = parseAccounts(legacyBuf);
  writeForCrm(dest, `${JSON.stringify({ ...data, updated_at: new Date().toISOString() }, null, 2)}\n`, 0o600);
  console.log(`номера перенесены: ${Object.keys(data.accounts).sort().join(", ") || "нет"}`);
} else if (cmd === "status") {
  const [path, applied = "", failed = "", error = ""] = args;
  const hex = (v) => (/^[0-9a-f]{64}$/.test(v) ? v : null);
  let registrations = "";
  let err = /^[a-z_]{1,40}$/.test(error) ? error : null;
  try {
    registrations = execFileSync(process.env.ASTERISK_CMD ?? "asterisk", ["-rx", "pjsip show registrations"], { timeout: 10_000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).slice(0, MAX);
  } catch {
    err ??= "asterisk_unavailable";
  }
  const body = `${JSON.stringify({ checked_at: new Date().toISOString(), applied_hash: hex(applied), failed_hash: hex(failed), error: err, registrations })}\n`;
  writeForCrm(path, body, 0o640);
} else {
  fail("usage: lines.mjs migrate|snapshot|status");
}
