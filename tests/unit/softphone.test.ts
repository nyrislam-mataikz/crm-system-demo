import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { webPassword } = await import("@/lib/server/softphone");

// Звонилка: пароль браузера к шлюзу считают и CRM (lib/server/softphone.ts), и генератор настроек Asterisk
// (deploy/asterisk/render.mjs). Разойдутся — звонилка молча перестанет входить, поэтому проверяем на настоящем генераторе.

const dir = mkdtempSync(join(tmpdir(), "demo-asterisk-"));
const secret = "a".repeat(40);
writeFileSync(join(dir, "app.env"), `SOFTPHONE_SECRET=${secret}\nPUBLIC_IP=203.0.113.10\n`);
writeFileSync(
  join(dir, "sip.json"),
  JSON.stringify({ server: "ats01.kz.sipuni.com", accounts: { "201": { login: "012345100003", password: "Pa55word" }, "202": { login: "012345100006", password: "Xy7pass1" } } }),
);
execFileSync(process.execPath, ["deploy/asterisk/render.mjs"], {
  env: { ...process.env, ASTERISK_DIR: dir, SIP_JSON: join(dir, "sip.json"), APP_ENV: join(dir, "app.env") },
  stdio: "pipe",
});
const pjsip = readFileSync(join(dir, "pjsip.conf"), "utf8");
const dialplan = readFileSync(join(dir, "extensions.conf"), "utf8");
const modules = readFileSync(join(dir, "modules.conf"), "utf8");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("звонилка: шлюз Asterisk", () => {
  it("пароль браузера в Asterisk = пароль, который CRM отдаёт сотруднику", () => {
    for (const ext of ["201", "202"]) {
      const block = pjsip.split(`[web-${ext}]\ntype=auth`)[1] ?? "";
      expect(block).toContain(`password=${webPassword(secret, ext)}`);
    }
    expect(webPassword(secret, "201")).not.toBe(webPassword(secret, "202"));
    expect(webPassword(secret, "201")).toHaveLength(32);
  });

  it("регистрацию в Sipuni шлюз не бросает после сбоя связи (20.11: встала на 40 часов)", () => {
    expect(pjsip.match(/max_retries=1000000/g)?.length).toBe(2);
    expect(pjsip.match(/auth_rejection_permanent=no/g)?.length).toBe(2);
    expect(pjsip.match(/fatal_retry_interval=120/g)?.length).toBe(2);
    // проверка раз в 3 минуты перезапускает регистрацию, если номер не вошёл
    expect(readFileSync("deploy/bin/softphone-apply.sh", "utf8")).toContain("pjsip send register *all");
  });

  it("каждый сотрудник звонит в Sipuni под своей учёткой", () => {
    expect(pjsip).toContain("client_uri=sip:012345100003@ats01.kz.sipuni.com");
    expect(dialplan).toContain("Dial(PJSIP/${EXTEN}@sipuni-${EXT},90,b(qos-callee^s^1))");
    expect(dialplan).toContain("exten => 012345100003,1,Set(CHANNEL(hangup_handler_push)=qos,s,1)");
    expect(dialplan).toContain("Dial(${PJSIP_DIAL_CONTACTS(web-201)},55,b(qos-callee^s^1))");
  });

  it("браузеры — только WebRTC через WebSocket на 127.0.0.1, входящие SIP — только от сервера Sipuni", () => {
    // WebSocket принимает только HTTP-сервер на 127.0.0.1 (за nginx с проверкой входа)…
    expect(readFileSync(join(dir, "http.conf"), "utf8")).toMatch(/bindaddr=127\.0\.0\.1\nbindport=8088/);
    // …а голос звонков из браузера слушает внешний адрес: с 127.0.0.1 браузер не получал ответов ICE и звука не было
    expect(pjsip).toMatch(/\[transport-ws\]\ntype=transport\nprotocol=ws\nbind=0\.0\.0\.0:8088/);
    expect(pjsip).toMatch(/\[sipuni-in\]\ntype=identify\nendpoint=sipuni-in\nmatch=ats01\.kz\.sipuni\.com/);
    expect(pjsip.match(/webrtc=yes/g)?.length).toBe(2);
    // из контекста Sipuni нельзя позвонить наружу — только в браузер сотрудника
    const fromSipuni = dialplan.split("[from-sipuni]")[1] ?? "";
    expect(fromSipuni).not.toContain("@sipuni-");
  });

  it("каждый звонок пишет в журнал качество звука обоих плеч, без номеров клиентов", () => {
    expect(dialplan).toContain("Log(NOTICE,QOS ${CHANNEL(name)} ${RTPAUDIOQOS})");
    expect(pjsip.match(/rtp_timeout=60/g)?.length).toBe(4); // 2 учётки Sipuni + 2 браузера
  });

  it("лишние драйверы и порты выключены, AMI и ARI тоже", () => {
    for (const m of ["chan_sip.so", "chan_iax2.so", "pbx_dundi.so"]) expect(modules).toContain(`noload => ${m}`);
    expect(readFileSync(join(dir, "manager.conf"), "utf8")).toContain("enabled=no");
    expect(readFileSync(join(dir, "ari.conf"), "utf8")).toContain("enabled=no");
  });

  it("неверная учётка Sipuni не попадает в настройки", () => {
    writeFileSync(join(dir, "bad.json"), JSON.stringify({ server: "ats01.kz.sipuni.com", accounts: { "201": { login: "012345100003", password: "bad;pass\n[x]" } } }));
    expect(() =>
      execFileSync(process.execPath, ["deploy/asterisk/render.mjs"], {
        env: { ...process.env, ASTERISK_DIR: dir, SIP_JSON: join(dir, "bad.json"), APP_ENV: join(dir, "app.env") },
        stdio: "pipe",
      }),
    ).toThrow();
  });
});
