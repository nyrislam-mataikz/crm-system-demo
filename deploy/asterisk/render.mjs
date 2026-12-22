#!/usr/bin/env node
// Настройки Asterisk для звонилки в CRM (WebRTC-шлюз браузер ⇄ Sipuni). Запускает служба применения номеров от root
// (deploy/bin/softphone-apply.sh): SIP_JSON — проверенная копия файла номеров, ASTERISK_DIR — папка для настроек.
// Секреты — только на сервере:
//   SIP_JSON — SIP-учётки сотрудников в Sipuni («Другое SIP устройство»): {"server", "accounts": {"201": {"login", "password"}}}.
//              Номера добавляет руководитель в CRM (Управление → Телефония) → /var/lib/demo/softphone/accounts.json.
//   /etc/demo-crm/env — SOFTPHONE_SECRET: из него выводятся пароли браузеров (CRM считает тот же пароль, см. lib/server/softphone.ts);
//              PUBLIC_IP — внешний адрес сервера (на нём SIP и голос)
// Что получается:
//   браузер сотрудника 201 → wss://crm.demo-crm.example/sip-ws (nginx пускает только с входом в CRM) → Asterisk, учётка web-201
//   Asterisk держит регистрацию в Sipuni под SIP-учёткой 201: входящие на 201 звонят в браузер, исходящие из браузера идут
//   в Sipuni от имени 201 — запись, статистика и события Sipuni такие же, как у приложения.
import { createHmac } from "node:crypto";
import { readFileSync, writeFileSync, chmodSync, chownSync } from "node:fs";

// для проверки на компьютере разработчика (Asterisk в Docker) пути и адреса можно переопределить
const OUT = process.env.ASTERISK_DIR ?? "/etc/asterisk";
// без значения по умолчанию: старый /etc/demo-crm/sip.json после переноса номеров в CRM устарел
const SIP_JSON = process.env.SIP_JSON;
if (!SIP_JSON) throw new Error("SIP_JSON не задан — запускайте через /opt/demo/bin/softphone-apply.sh");
const APP_ENV = process.env.APP_ENV ?? "/etc/demo-crm/env";
const HTTP_BIND = process.env.HTTP_BIND ?? "127.0.0.1";
const RTP_END = Number(process.env.RTP_END ?? 10999);
const ICE_HOST = process.env.ICE_HOST ?? ""; // «внутренний=>внешний» адрес для кандидатов ICE (только в Docker)
const SIP_PORT = 5070; // не 5060: меньше «сканеров»; брандмауэр пускает сюда только сервер Sipuni

const sip = JSON.parse(readFileSync(SIP_JSON, "utf8"));
const env = Object.fromEntries(
  readFileSync(APP_ENV, "utf8")
    .split("\n")
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
// внешний адрес сервера — из настроек сервера, не из кода: при переезде (24.11.2026) зашитый старый адрес не дал бы
// Asterisk даже открыть порт SIP
const PUBLIC_IP = process.env.PUBLIC_IP ?? env.PUBLIC_IP ?? "";
if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(PUBLIC_IP)) throw new Error("нет PUBLIC_IP (внешний адрес сервера) в /etc/demo-crm/env");
const secret = env.SOFTPHONE_SECRET;
if (!secret || secret.length < 32) throw new Error("нет SOFTPHONE_SECRET в /etc/demo-crm/env");
if (!/^[a-z0-9.-]+$/i.test(sip.server ?? "")) throw new Error("нет сервера Sipuni в файле номеров");

/** Пароль браузера для внутреннего номера — тот же расчёт, что в lib/server/softphone.ts. */
const webPassword = (ext) => createHmac("sha256", secret).update(`web-${ext}`).digest("base64url").slice(0, 32);

const exts = Object.keys(sip.accounts).filter((e) => /^\d{3,5}$/.test(e)).sort();
for (const e of exts) {
  const a = sip.accounts[e];
  if (!/^\d{6,20}$/.test(a.login) || !/^[\x21-\x7e]{4,64}$/.test(a.password) || /[;#\n]/.test(a.password)) throw new Error(`учётка ${e}: неверный логин или пароль`);
}

const files = {};

files["http.conf"] = `; только для nginx на этом же сервере: WebSocket звонилки идёт через https://demo-crm.example/sip-ws
[general]
enabled=yes
bindaddr=${HTTP_BIND}
bindport=8088
`;

files["rtp.conf"] = `[general]
rtpstart=10000
rtpend=${RTP_END}
icesupport=yes
strictrtp=yes
${ICE_HOST ? `\n[ice_host_candidates]\n${ICE_HOST}\n` : ""}`;

let pjsip = `; Сгенерировано deploy/asterisk/render.mjs — вручную не править
[global]
type=global
user_agent=DEMO CRM
endpoint_identifier_order=ip,username

; WebSocket слушает HTTP-сервер Asterisk (http.conf, только 127.0.0.1) — свой порт этот транспорт не открывает.
; bind здесь — адрес, к которому Asterisk привязывает ГОЛОС (RTP) звонков из браузера: при 127.0.0.1 голосовые порты
; открывались только внутри сервера, браузер не получал ответов на проверку связи (ICE) и звук не шёл ни в одну сторону.
[transport-ws]
type=transport
protocol=ws
bind=0.0.0.0:8088

[transport-udp]
type=transport
protocol=udp
bind=${PUBLIC_IP}:${SIP_PORT}
external_media_address=${PUBLIC_IP}
external_signaling_address=${PUBLIC_IP}

; входящие от Sipuni узнаём по адресу сервера АТС
[sipuni-in]
type=endpoint
transport=transport-udp
context=from-sipuni
disallow=all
allow=alaw,ulaw
direct_media=no
rtp_symmetric=yes
force_rport=yes
rewrite_contact=yes

[sipuni-in]
type=identify
endpoint=sipuni-in
match=${sip.server}
`;

for (const e of exts) {
  const a = sip.accounts[e];
  pjsip += `
; ── ${e} ──
[sipuni-${e}-auth]
type=auth
auth_type=userpass
username=${a.login}
password=${a.password}

[sipuni-${e}]
type=registration
transport=transport-udp
outbound_auth=sipuni-${e}-auth
server_uri=sip:${sip.server}
client_uri=sip:${a.login}@${sip.server}
contact_user=${a.login}
; Регистрацию не бросаем никогда: по умолчанию Asterisk после 10 неудачных попыток (5 минут) останавливается навсегда.
; 20.11 сервер хостинга подвисал, Sipuni час отвечал 408 — регистрация встала, и звонки из CRM не шли 40 часов.
retry_interval=30
forbidden_retry_interval=300
fatal_retry_interval=120
max_retries=1000000
auth_rejection_permanent=no
expiration=120

[sipuni-${e}]
type=aor
contact=sip:${sip.server}

[sipuni-${e}]
type=endpoint
transport=transport-udp
context=from-sipuni
disallow=all
allow=alaw,ulaw
outbound_auth=sipuni-${e}-auth
aors=sipuni-${e}
from_user=${a.login}
from_domain=${sip.server}
direct_media=no
rtp_symmetric=yes
force_rport=yes
rewrite_contact=yes
rtp_timeout=60
rtp_timeout_hold=900

[web-${e}]
type=auth
auth_type=userpass
username=web-${e}
password=${webPassword(e)}

[web-${e}]
type=aor
; до 5 вкладок CRM одного сотрудника: входящий звонит во все; закрытые вкладки убираются проверкой связи
max_contacts=5
remove_existing=yes
remove_unavailable=yes
qualify_frequency=25

[web-${e}]
type=endpoint
transport=transport-ws
context=from-browser
disallow=all
allow=alaw,ulaw
webrtc=yes
dtls_auto_generate_cert=yes
; закрытая вкладка или пропавший интернет: звонок без звука 60 с завершается, а не висит
rtp_timeout=60
rtp_timeout_hold=900
auth=web-${e}
aors=web-${e}
callerid=${e} <${e}>
`;
}
files["pjsip.conf"] = pjsip;

let ext = `; Сгенерировано deploy/asterisk/render.mjs — вручную не править
[general]
static=yes
writeprotect=yes

; из браузера сотрудника: 9999 — проверка связи (эхо), остальное — в Sipuni от имени этого сотрудника
[from-browser]
exten => 9999,1,Set(CHANNEL(hangup_handler_push)=qos,s,1)
 same => n,Answer()
 same => n,Wait(0.5)
 same => n,Echo()
 same => n,Hangup()
exten => _+X.,1,Goto(\${EXTEN:1},1)
exten => _X.,1,Set(EXT=\${CUT(CHANNEL(endpoint),-,2)})
 same => n,GotoIf($[\${LEN(\${EXTEN})} > 15]?deny)
 same => n,Set(CHANNEL(hangup_handler_push)=qos,s,1)
 same => n,Dial(PJSIP/\${EXTEN}@sipuni-\${EXT},90,b(qos-callee^s^1))
 same => n,Hangup()
 same => n(deny),Hangup(21)

; от Sipuni: звонок на SIP-учётку сотрудника звонит в его браузер
[from-sipuni]
`;
for (const e of exts) {
  ext += `exten => ${sip.accounts[e].login},1,Set(CHANNEL(hangup_handler_push)=qos,s,1)\n same => n,Dial(\${PJSIP_DIAL_CONTACTS(web-${e})},55,b(qos-callee^s^1))\n same => n,Hangup()\n`;
}
ext += `exten => _X.,1,Hangup(1)
exten => s,1,Hangup(1)

; качество звука каждого плеча звонка — в журнал (/var/log/asterisk/messages.log, строка «QOS»): сколько пакетов
; пришло и ушло, потери, задержка. По ним видно, на каком участке пропал голос. Номеров клиентов в строке нет.
[qos-callee]
exten => s,1,Set(CHANNEL(hangup_handler_push)=qos,s,1)
 same => n,Return()

[qos]
exten => s,1,Log(NOTICE,QOS \${CHANNEL(name)} \${RTPAUDIOQOS})
 same => n,Return()
`;
files["extensions.conf"] = ext;

// Лишние драйверы выключены: устаревший chan_sip перехватывал бы WebSocket и открыл бы порт 5060, IAX2/Skinny/MGCP/DUNDi
// открывают свои порты. Остаётся только PJSIP.
files["modules.conf"] = `[modules]
autoload=yes
noload => chan_sip.so
noload => chan_iax2.so
noload => chan_skinny.so
noload => chan_mgcp.so
noload => chan_unistim.so
noload => chan_ooh323.so
noload => pbx_dundi.so
noload => res_xmpp.so
noload => chan_motif.so
noload => res_phoneprov.so
noload => res_pjsip_phoneprov_provider.so
noload => cdr_radius.so
noload => cel_radius.so
`;

// AMI и ARI не нужны — выключены явно
files["manager.conf"] = "[general]\nenabled=no\n";
files["ari.conf"] = "[general]\nenabled=no\n";

for (const [name, content] of Object.entries(files)) {
  const p = `${OUT}/${name}`;
  writeFileSync(p, content, { mode: 0o640 });
  chmodSync(p, 0o640);
  try {
    // группа asterisk читает, остальные — нет (в pjsip.conf пароли)
    const gid = Number(readFileSync("/etc/group", "utf8").split("\n").find((l) => l.startsWith("asterisk:"))?.split(":")[2]);
    if (Number.isInteger(gid)) chownSync(p, 0, gid);
  } catch {
    /* группы asterisk ещё нет — файл остаётся root:root */
  }
}
console.log(`asterisk: ${Object.keys(files).length} файлов, учётки ${exts.join(", ")}`);
