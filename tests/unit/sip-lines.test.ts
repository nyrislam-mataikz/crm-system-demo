import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { lineState, parseRegistrations, validSipPassword } from "@/lib/sipuni/sip-lines";
import { removeSipLineSchema, saveSipLineSchema } from "@/lib/validation/calls";

vi.mock("server-only", () => ({}));
const { hasSipLine, listSipLines, removeSipLine, saveSipLine } = await import("@/lib/server/softphone-lines");

// SIP-номера звонилки: CRM пишет файл номеров, служба от root применяет его к Asterisk. Все данные — выдуманные.

const dir = mkdtempSync(join(tmpdir(), "demo-sip-lines-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const REGS = `
 <Registration/ServerURI..............................>  <Auth....................>  <Status.......>
==========================================================================================

 sipuni-201/sip:ats01.kz.sipuni.com                      sipuni-201-auth             Registered        (exp. 95s)
 sipuni-202/sip:ats01.kz.sipuni.com                      sipuni-202-auth             Rejected
 sipuni-204/sip:ats01.kz.sipuni.com                      sipuni-204-auth             Unregistered

Objects found: 3
`;

describe("SIP-номер: проверка ввода", () => {
  const ok = { ext: "204", login: "000000100009", password: "Fake-pass1" };

  it("правильный номер проходит; пробелы при вставке убираются", () => {
    const r = saveSipLineSchema.safeParse({ ext: " 204 ", login: "0000 0010 0009", password: " Fake-pass1 " });
    expect(r.success && r.data).toEqual(ok);
  });

  it("пароль с «;», «#», пробелом или переводом строки отклоняется — им можно было бы дописать строки в настройки шлюза", () => {
    for (const password of ["abc;def", "abc#def", "abc def", "abc\ndef", "abc\r\n[evil]", "ab", "x".repeat(65), "пароль12"]) {
      expect(saveSipLineSchema.safeParse({ ...ok, password }).success, password).toBe(false);
      expect(validSipPassword(password)).toBe(false);
    }
    expect(validSipPassword("A1!$%&()*+,-./:<=>?@[]^_`{|}~")).toBe(true);
  });

  it("внутренний номер — 3–5 цифр, логин — 6–20 цифр", () => {
    for (const ext of ["20", "123456", "20a", "", "../1"]) expect(saveSipLineSchema.safeParse({ ...ok, ext }).success, ext).toBe(false);
    for (const login of ["12345", "abc123456", "1".repeat(21)]) expect(saveSipLineSchema.safeParse({ ...ok, login }).success, login).toBe(false);
    expect(removeSipLineSchema.safeParse({ ext: "201" }).success).toBe(true);
    expect(removeSipLineSchema.safeParse({ ext: "201", extra: 1 }).success).toBe(false);
  });

  it("сервер — только имя хоста", () => {
    expect(saveSipLineSchema.safeParse({ ...ok, server: "ATS01.kz.sipuni.com" }).success).toBe(true);
    for (const server of ["ats01.kz.sipuni.com\nmatch=0.0.0.0", "ats01 kz", "http://x.kz", "localhost"]) {
      expect(saveSipLineSchema.safeParse({ ...ok, server }).success, server).toBe(false);
    }
  });

  it("лишние поля — ошибка", () => {
    expect(saveSipLineSchema.safeParse({ ...ok, role: "admin" }).success).toBe(false);
  });
});

describe("SIP-номер: состояние шлюза", () => {
  it("разбор pjsip show registrations", () => {
    expect(parseRegistrations(REGS)).toEqual({ "201": "registered", "202": "rejected", "204": "unregistered" });
    expect(parseRegistrations("No objects found.\n")).toEqual({});
  });

  it("применяется / не применилось / вход", () => {
    const status = { checkedAt: "2026-11-06T10:00:00Z", appliedHash: "a", failedHash: null, error: null, registrations: parseRegistrations(REGS) };
    expect(lineState("201", "a", status)).toBe("registered");
    expect(lineState("202", "a", status)).toBe("rejected");
    expect(lineState("205", "a", status)).toBe("unregistered");
    expect(lineState("201", "b", status)).toBe("pending");
    expect(lineState("201", "b", { ...status, failedHash: "b" })).toBe("failed");
    expect(lineState("201", "a", null)).toBe("unknown");
  });
});

describe("SIP-номер: файл номеров CRM", () => {
  const file = join(dir, "crm", "accounts.json");
  execFileSync("mkdir", ["-p", join(dir, "crm")]);

  it("без настройки сервера номера не ведутся", async () => {
    expect(await listSipLines(null)).toEqual({ configured: false });
    expect(await hasSipLine("201", null)).toBeNull();
    await expect(saveSipLine({ ext: "201", login: "000000100003", password: "Fake-pass1" }, null)).rejects.toThrow();
  });

  it("первый номер требует сервер; добавить, заменить, удалить; пароль не виден в списке", async () => {
    await expect(saveSipLine({ ext: "201", login: "000000100003", password: "Fake-pass1" }, file)).rejects.toThrow(/сервер/i);
    expect(await saveSipLine({ ext: "201", login: "000000100003", password: "Fake-pass1", server: "ats01.kz.sipuni.com" }, file)).toEqual({ replaced: false });
    expect(await saveSipLine({ ext: "204", login: "000000100009", password: "Fake-pass2" }, file)).toEqual({ replaced: false });
    expect(await saveSipLine({ ext: "201", login: "000000100004", password: "Fake-pass3" }, file)).toEqual({ replaced: true });

    expect(statSync(file).mode & 0o777).toBe(0o600);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(stored.server).toBe("ats01.kz.sipuni.com");
    expect(stored.accounts["201"]).toEqual({ login: "000000100004", password: "Fake-pass3" });

    const view = await listSipLines(file);
    expect(view.configured && view.lines.map((l) => [l.ext, l.login, l.state])).toEqual([
      ["201", "000000100004", "unknown"],
      ["204", "000000100009", "unknown"],
    ]);
    expect(JSON.stringify(view)).not.toContain("Fake-pass");
    expect(await hasSipLine("204", file)).toBe(true);
    expect(await hasSipLine("202", file)).toBe(false);

    expect(await removeSipLine("204", file)).toEqual({ removed: true });
    expect(await removeSipLine("204", file)).toEqual({ removed: false });
    expect(await hasSipLine("204", file)).toBe(false);
  });

  it("одновременные сохранения не теряют номера", async () => {
    await Promise.all(["301", "302", "303", "304"].map((ext, i) => saveSipLine({ ext, login: `00000010000${i}`, password: `Fake-pass${i}` }, file)));
    const view = await listSipLines(file);
    expect(view.configured && view.lines.map((l) => l.ext)).toEqual(["201", "301", "302", "303", "304"]);
  });

  it("повреждённый файл — понятная ошибка без содержимого", async () => {
    const bad = join(dir, "crm", "bad.json");
    writeFileSync(bad, '{"server":"ats01.kz.sipuni.com","accounts":{"201":{"login":"1","password":"secret;x"}}}');
    await expect(listSipLines(bad)).rejects.toThrow("Файл SIP-номеров повреждён.");
  });
});

describe("SIP-номер: служба применения (lines.mjs)", () => {
  const work = join(dir, "root");
  execFileSync("mkdir", ["-p", work]);
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  const env = { ...process.env, LINES_OWNER: `${uid}:${gid}` };
  const run = (...args: string[]) => spawnSync(process.execPath, ["deploy/asterisk/lines.mjs", ...args], { env, encoding: "utf8" });
  const accounts = join(work, "accounts.json");

  it("перенос старого sip.json — один раз, права 600", () => {
    const legacy = join(work, "legacy.json");
    writeFileSync(legacy, JSON.stringify({ server: "ats01.kz.sipuni.com", accounts: { "201": { login: "000000100003", password: "Fake-pass1" } } }));
    expect(run("migrate", legacy, accounts).status).toBe(0);
    expect(JSON.parse(readFileSync(accounts, "utf8")).accounts["201"].login).toBe("000000100003");
    expect(statSync(accounts).mode & 0o777).toBe(0o600);
    writeFileSync(legacy, JSON.stringify({ server: "ats01.kz.sipuni.com", accounts: {} }));
    expect(run("migrate", legacy, accounts).status).toBe(0);
    expect(JSON.parse(readFileSync(accounts, "utf8")).accounts["201"]).toBeTruthy(); // не перезаписан
  });

  it("снимок: sha256 исходного файла, копия без лишнего; ссылки и мусор не читаются, содержимое не выводится", () => {
    const copy = join(work, "copy.json");
    const r = run("snapshot", accounts, copy);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(readFileSync(copy, "utf8"))).toEqual({ server: "ats01.kz.sipuni.com", accounts: { "201": { login: "000000100003", password: "Fake-pass1" } } });

    const link = join(work, "link.json");
    symlinkSync(accounts, link);
    const viaLink = run("snapshot", link, join(work, "copy2.json"));
    expect(viaLink.status).toBe(2);
    expect(existsSync(join(work, "copy2.json"))).toBe(false);

    const junk = join(work, "junk.json");
    writeFileSync(junk, "root:secret-content-from-shadow");
    const bad = run("snapshot", junk, join(work, "copy3.json"));
    expect(bad.status).toBe(2);
    expect(bad.stdout + bad.stderr).not.toContain("secret-content");
  });

  it("состояние для CRM: регистрации, хэши, ошибка; подложенная ссылка заменяется, а не перезаписывает чужой файл", () => {
    const fake = join(work, "fake-asterisk.sh");
    writeFileSync(fake, `#!/bin/sh\ncat <<'X'\n${REGS}\nX\n`);
    chmodSync(fake, 0o755);
    const victim = join(work, "victim.txt");
    writeFileSync(victim, "do not touch");
    const status = join(work, "status.json");
    symlinkSync(victim, status);
    const hash = "a".repeat(64);
    const r = spawnSync(process.execPath, ["deploy/asterisk/lines.mjs", "status", status, hash, "", "render_failed; rm -rf"], {
      env: { ...env, ASTERISK_CMD: fake },
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(readFileSync(victim, "utf8")).toBe("do not touch");
    const s = JSON.parse(readFileSync(status, "utf8"));
    expect(s.applied_hash).toBe(hash);
    expect(s.failed_hash).toBeNull();
    expect(s.error).toBeNull(); // только коды вида render_failed
    expect(parseRegistrations(s.registrations)).toEqual({ "201": "registered", "202": "rejected", "204": "unregistered" });
  });
});
