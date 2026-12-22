/**
 * Имитатор АТС Sipuni для разработки — без настоящей телефонии.
 *
 *   npm run sipuni:mock      → http://127.0.0.1:3399  (страница «АТС»: телефоны клиентов и сотрудников)
 *
 * Что делает:
 *  • шлёт в CRM события АТС как Sipuni («Отправка событий АТС»: GET с параметрами event=1/2/3/4) на адрес
 *    APP_ORIGIN/api/webhooks/sipuni/<SIPUNI_WEBHOOK_TOKEN> — тот же, что руководитель вставляет в кабинет Sipuni;
 *  • входящий звонок (звонит у всех сотрудников), ответ, сброс, пропущенный, исходящий с телефона менеджера;
 *  • «Фальшивый API Sipuni»: CRM в режиме разработки ходит сюда вместо sipuni.com (SIPUNI_MOCK_URL) — заказ звонка
 *    (callback/call_number, подпись проверяется) и список сотрудников (statistic/operators); записи разговоров (WAV).
 *
 * Только для своего компьютера: слушает 127.0.0.1 и отказывается работать с не-локальной CRM.
 */
import { createHash, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.SIPUNI_MOCK_PORT ?? 3399);
const CRM = (process.env.APP_ORIGIN ?? "http://localhost:3100").replace(/\/$/, "");
const CABINET = process.env.SIPUNI_USER ?? "";
const SECRET = process.env.SIPUNI_SECRET ?? "";
const TOKEN = process.env.SIPUNI_WEBHOOK_TOKEN ?? "";
const SELF = `http://127.0.0.1:${PORT}`;
const HERE = dirname(fileURLToPath(import.meta.url));
const LINE = "77000000001";

if (process.env.NODE_ENV === "production" || !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(CRM)) {
  console.error("Имитатор Sipuni работает только с локальной CRM (APP_ORIGIN=http://localhost:…).");
  process.exit(1);
}
if (!/^\d{4,10}$/.test(CABINET) || !/^[A-Za-z0-9]{16,128}$/.test(SECRET) || !/^[A-Za-z0-9_-]{32,128}$/.test(TOKEN)) {
  console.error("В .env.local нужны SIPUNI_USER, SIPUNI_SECRET и SIPUNI_WEBHOOK_TOKEN — см. docs/sipuni-setup.md.");
  process.exit(1);
}

// ── Состояние (в памяти) ──

type Employee = { ext: string; name: string };
type Client = { key: string; name: string; phone: string };
type Leg = "ringing" | "answered" | "ended";
type Call = {
  id: string;
  direction: "in" | "out";
  client: Client;
  legs: Record<string, Leg>;
  answeredBy: string | null;
  clientAnswered: boolean;
  startedAt: number;
  answeredAt: number | null;
  ended: boolean;
  result?: string;
  callbackId?: string;
  auto?: boolean;
};

const employees: Employee[] = [
  { ext: "201", name: "Менеджер 201" },
  { ext: "202", name: "Менеджер 202" },
];
const clients: Client[] = [
  { key: "aigerim", name: "Айгерим", phone: "87011234567" },
  { key: "damir", name: "Дамир", phone: "87051112233" },
];
const calls = new Map<string, Call>();
const log: { at: number; text: string; status?: number }[] = [];
const options = { autoCallback: true };

function note(text: string, status?: number) {
  log.unshift({ at: Date.now(), text, status });
  log.length = Math.min(log.length, 60);
  console.log(`[sipuni-mock] ${text}${status !== undefined ? ` → ${status}` : ""}`);
}

const now = () => Math.floor(Date.now() / 1000);
const login = (ext: string) => `${CABINET}${ext}`;
const newCallId = () => `${now()}.${randomInt(10_000, 99_999)}`;

// ── Запись разговора: короткий WAV-сигнал (8 кГц, 16 бит) ──

function toneWav(seconds = 2, hz = 440): Buffer {
  const rate = 8000;
  const samples = rate * seconds;
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 8000 * (i % 4000 < 3000 ? 1 : 0)), i * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

// ── События в CRM (GET с параметрами, как Sipuni) ──

async function send(params: Record<string, string | number | undefined>): Promise<number> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries({ user_id: CABINET, ...params })) if (v !== undefined) qs.set(k, String(v));
  try {
    const res = await fetch(`${CRM}/api/webhooks/sipuni/${TOKEN}?${qs.toString()}`, { signal: AbortSignal.timeout(15_000) });
    return res.status;
  } catch {
    return 0;
  }
}

function recordLink(c: Call): string {
  const hash = createHash("md5").update(`${c.id}+${CABINET}+${SECRET}`).digest("hex");
  return `${SELF}/rec/${encodeURIComponent(c.id)}.wav?hash=${hash}&user=${CABINET}`;
}

async function incoming(client: Client): Promise<Call> {
  const c: Call = { id: newCallId(), direction: "in", client, legs: {}, answeredBy: null, clientAnswered: true, startedAt: now(), answeredAt: null, ended: false };
  calls.set(c.id, c);
  note(`${client.name} звонит в компанию`, await send({ event: 1, call_id: c.id, src_num: client.phone, src_type: 1, dst_num: LINE, dst_type: 1, timestamp: now(), treeName: "Входящие" }));
  for (const e of employees) {
    c.legs[e.ext] = "ringing";
    await send({ event: 1, call_id: c.id, is_inner_call: 1, src_num: client.phone, src_type: 1, dst_num: login(e.ext), dst_type: 2, short_dst_num: e.ext, timestamp: now() });
  }
  return c;
}

async function answer(c: Call, ext: string) {
  if (c.ended || c.answeredBy) return;
  c.answeredBy = ext;
  c.legs[ext] = "answered";
  if (!c.answeredAt && c.direction === "in") c.answeredAt = now();
  note(`ответил ${ext}`, await send({ event: 3, call_id: c.id, src_num: c.client.phone, src_type: 1, dst_num: login(ext), dst_type: 2, short_dst_num: ext, timestamp: now() }));
  for (const [other, state] of Object.entries(c.legs)) {
    if (other === ext || state !== "ringing") continue;
    c.legs[other] = "ended";
    await send({ event: 2, call_id: c.id, is_inner_call: 1, src_num: c.client.phone, src_type: 1, dst_num: login(other), dst_type: 2, short_dst_num: other, status: "CANCEL", timestamp: now() });
  }
  // звонок из CRM: менеджер взял трубку — АТС набирает клиента
  if (c.direction === "out" && c.callbackId) {
    await send({ event: 1, call_id: c.id, is_inner_call: 1, src_num: login(ext), src_type: 2, short_src_num: ext, dst_num: c.client.phone, dst_type: 1, timestamp: now() });
    note(`АТС набирает клиента ${c.client.name}`);
    if (c.auto) setTimeout(() => void clientAnswers(c), 1500);
  }
}

async function clientAnswers(c: Call) {
  if (c.ended || c.clientAnswered) return;
  c.clientAnswered = true;
  c.answeredAt = now();
  const ext = c.answeredBy ?? Object.keys(c.legs)[0] ?? "201";
  note(`${c.client.name} взял трубку`, await send({ event: 3, call_id: c.id, src_num: login(ext), src_type: 2, short_src_num: ext, dst_num: c.client.phone, dst_type: 1, timestamp: now() }));
  if (c.auto) setTimeout(() => void hangup(c, "ANSWER"), 4000);
}

async function hangup(c: Call, status?: string) {
  if (c.ended) return;
  c.ended = true;
  const answered = c.direction === "in" ? Boolean(c.answeredBy) : c.clientAnswered;
  const final = status ?? (answered ? "ANSWER" : "NOANSWER");
  c.result = final;
  const ext = c.answeredBy ?? Object.keys(c.legs)[0] ?? "201";
  const srcIsClient = c.direction === "in";
  for (const [leg, state] of Object.entries(c.legs)) {
    if (state === "ended") continue;
    c.legs[leg] = "ended";
    await send({
      event: 2,
      call_id: c.id,
      is_inner_call: 1,
      src_num: c.client.phone,
      src_type: 1,
      dst_num: login(leg),
      dst_type: 2,
      short_dst_num: leg,
      status: state === "answered" ? "ANSWER" : "NOANSWER",
      timestamp: now(),
    });
  }
  const s = await send({
    event: 2,
    call_id: c.id,
    src_num: srcIsClient ? c.client.phone : login(ext),
    src_type: srcIsClient ? 1 : 2,
    ...(srcIsClient ? {} : { short_src_num: ext }),
    dst_num: srcIsClient ? (c.answeredBy ? login(c.answeredBy) : LINE) : c.client.phone,
    dst_type: srcIsClient ? (c.answeredBy ? 2 : 1) : 1,
    ...(srcIsClient && c.answeredBy ? { short_dst_num: c.answeredBy } : {}),
    status: final,
    call_start_timestamp: c.startedAt,
    call_answer_timestamp: final === "ANSWER" ? (c.answeredAt ?? now()) : 0,
    ...(final === "ANSWER" ? { call_record_link: recordLink(c) } : {}),
    timestamp: now(),
  });
  note(`звонок завершён (${final})`, s);
}

async function outgoingFromPhone(ext: string, client: Client): Promise<Call> {
  const c: Call = { id: newCallId(), direction: "out", client, legs: {}, answeredBy: ext, clientAnswered: false, startedAt: now(), answeredAt: null, ended: false };
  calls.set(c.id, c);
  note(`${ext} звонит ${client.name} с телефона`, await send({ event: 1, call_id: c.id, src_num: login(ext), src_type: 2, short_src_num: ext, dst_num: client.phone, dst_type: 1, timestamp: now() }));
  return c;
}

// ── Фальшивый API Sipuni ──

function hashOk(values: string[], given: string | null): boolean {
  return createHash("md5").update([...values, SECRET].join("+")).digest("hex") === given;
}

async function readBody(req: IncomingMessage, max = 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new Error("too_large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function apiCallback(req: IncomingMessage, res: ServerResponse) {
  const f = new URLSearchParams(await readBody(req));
  const values = ["antiaon", "phone", "reverse", "sipnumber", "user"].map((k) => f.get(k) ?? "");
  if (f.get("user") !== CABINET || !hashOk(values, f.get("hash"))) return json(res, 200, { success: false, message: "Wrong hash" });
  const ext = f.get("sipnumber") ?? "";
  if (!employees.some((e) => e.ext === ext)) return json(res, 200, { success: false, message: "Unknown sipnumber" });
  const phone = f.get("phone") ?? "";
  const client = clients.find((c) => c.phone.replace(/^8/, "7") === phone) ?? { key: `c${phone}`, name: `+${phone}`, phone };
  const orderId = String(randomInt(100_000, 999_999));
  json(res, 200, { success: true, id: orderId });
  // как Sipuni: сначала звонит телефон менеджера
  const c: Call = {
    id: newCallId(),
    direction: "out",
    client,
    legs: { [ext]: "ringing" },
    answeredBy: null,
    clientAnswered: false,
    startedAt: now(),
    answeredAt: null,
    ended: false,
    callbackId: orderId,
    auto: options.autoCallback,
  };
  calls.set(c.id, c);
  setTimeout(async () => {
    note(
      `заказ звонка из CRM: звонит телефон ${ext}`,
      await send({ event: 1, call_id: c.id, is_inner_call: 1, src_num: LINE, src_type: 1, dst_num: login(ext), dst_type: 2, short_dst_num: ext, callbackId: orderId, timestamp: now() }),
    );
    if (c.auto) setTimeout(() => void answer(c, ext), 1500);
  }, 300);
}

async function apiOperators(req: IncomingMessage, res: ServerResponse) {
  const f = new URLSearchParams(await readBody(req));
  if (f.get("user") !== CABINET || !hashOk([CABINET], f.get("hash"))) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Wrong hash");
  }
  res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8" });
  res.end(`﻿Login;Name;Status;Call state\n${employees.map((e) => `${login(e.ext)};${e.name};online;idle`).join("\n")}\n`);
}

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", SELF);
  const p = url.pathname;

  if (req.method === "GET" && p === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'" });
    return res.end(readFileSync(join(HERE, "page.html")));
  }
  if (req.method === "GET" && p === "/app.js") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
    return res.end(readFileSync(join(HERE, "app.js")));
  }
  if (req.method === "GET" && p === "/__sim/state") {
    return json(res, 200, { crm: CRM, employees, clients, calls: [...calls.values()].slice(-15).reverse(), log, options });
  }
  const rec = /^\/rec\/([0-9A-Za-z._-]{1,64})\.wav$/.exec(p);
  if (req.method === "GET" && rec) {
    const c = calls.get(decodeURIComponent(rec[1]!));
    const hash = c ? createHash("md5").update(`${c.id}+${CABINET}+${SECRET}`).digest("hex") : "";
    if (!c || url.searchParams.get("hash") !== hash) return json(res, 404, { error: "not_found" });
    const wav = toneWav();
    res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length });
    return res.end(wav);
  }
  if (req.method === "POST" && p === "/api/callback/call_number") return apiCallback(req, res);
  if (req.method === "POST" && p === "/api/statistic/operators") return apiOperators(req, res);

  if (req.method === "POST" && p.startsWith("/__sim/")) {
    const b = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
    const client = clients.find((c) => c.key === b.client);
    const call = typeof b.call === "string" ? calls.get(b.call) : undefined;
    switch (p) {
      case "/__sim/incoming":
        if (!client) return json(res, 404, {});
        return json(res, 200, { call: (await incoming(client)).id });
      case "/__sim/answer":
        if (!call) return json(res, 404, {});
        await answer(call, String(b.ext ?? employees[0]!.ext));
        return json(res, 200, { ok: true });
      case "/__sim/client-answer":
        if (!call) return json(res, 404, {});
        await clientAnswers(call);
        return json(res, 200, { ok: true });
      case "/__sim/hangup":
        if (!call) return json(res, 404, {});
        await hangup(call, typeof b.status === "string" ? b.status : undefined);
        return json(res, 200, { ok: true, result: call.result });
      case "/__sim/outgoing":
        if (!client) return json(res, 404, {});
        return json(res, 200, { call: (await outgoingFromPhone(String(b.ext ?? "201"), client)).id });
      case "/__sim/new-client": {
        // незнакомый CRM номер — каждый раз новый
        const c: Client = { key: `n${Date.now()}`, name: "Новый номер", phone: "8707" + String(randomInt(1_000_000, 9_999_999)) };
        clients.push(c);
        return json(res, 200, { client: c.key });
      }
      case "/__sim/options":
        if (typeof b.autoCallback === "boolean") options.autoCallback = b.autoCallback;
        return json(res, 200, options);
      case "/__sim/bad-token": {
        const r = await fetch(`${CRM}/api/webhooks/sipuni/${"x".repeat(48)}?event=1&call_id=1.1&timestamp=${now()}`).then((x) => x.status).catch(() => 0);
        note("подделка: неверный секрет в адресе", r);
        return json(res, 200, { status: r });
      }
    }
    return json(res, 404, { error: "unknown" });
  }
  json(res, 404, { error: "not_found" });
}

createServer((req, res) => {
  route(req, res).catch((err: unknown) => {
    console.error("[sipuni-mock] ошибка:", err instanceof Error ? err.message : err);
    if (!res.headersSent) json(res, 500, { error: "mock_failed" });
  });
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Имитатор Sipuni: ${SELF}  (CRM: ${CRM})`);
  console.log("Откройте страницу имитатора в браузере — это «АТС»: телефоны клиентов и сотрудников.");
});
