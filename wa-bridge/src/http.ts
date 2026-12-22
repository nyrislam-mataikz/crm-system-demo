import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { cfg } from "./config.ts";
import { mediaTokenOk } from "./ids.ts";
import { errorFields, log } from "./log.ts";
import type { Media } from "./media.ts";
import type { Outbox } from "./outbox.ts";
import { BridgeError, type SendRequest, type WaBridge } from "./wa.ts";

// Управление мостом — только с этого сервера (127.0.0.1) и только с секретом:
//   GET  /status               состояние, QR-код (пока не отсканирован), очередь
//   POST /send                 отправить сообщение клиенту
//   POST /logout               отвязать устройство от WhatsApp (снова понадобится QR)
//   POST /reconnect            переподключиться
//   GET  /media/<uuid>?t=<подпись>   файл из сообщения (подпись считается из секрета)

const MAX_BODY = 1024 * 1024;

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" });
  res.end(text);
}

function authorized(req: IncomingMessage): boolean {
  const m = /^Bearer\s+(\S{1,512})$/i.exec(req.headers.authorization ?? "");
  if (!m) return false;
  const a = createHash("sha256").update(m[1]!).digest();
  const b = createHash("sha256").update(cfg.secret).digest();
  return timingSafeEqual(a, b);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).byteLength;
    if (size > MAX_BODY) throw new BridgeError("bad_request", "Слишком большой запрос");
    chunks.push(chunk as Buffer);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BridgeError("bad_request", "Неверный JSON");
  }
}

function parseSend(body: unknown): SendRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const type = b.type;
  if (type !== "text" && type !== "image" && type !== "video" && type !== "audio" && type !== "document") throw new BridgeError("bad_request", "Неверный тип");
  if (typeof b.chat_id !== "string") throw new BridgeError("bad_request", "Нет номера");
  const media = b.media as Record<string, unknown> | undefined;
  return {
    chat_id: b.chat_id,
    type,
    text: typeof b.text === "string" ? b.text.slice(0, 20_000) : undefined,
    media:
      media && typeof media.url === "string" && typeof media.mime === "string"
        ? { url: media.url, mime: media.mime.slice(0, 100), filename: typeof media.filename === "string" ? media.filename.slice(0, 200) : null }
        : undefined,
    quoted_id: typeof b.quoted_id === "string" && /^[0-9a-f-]{36}$/.test(b.quoted_id) ? b.quoted_id : null,
  };
}

export function startHttp(bridge: WaBridge, media: Media, outbox: Outbox): void {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      const m = /^\/media\/([0-9a-f-]{36})$/.exec(url.pathname);
      if (req.method === "GET" && m) {
        const token = url.searchParams.get("t") ?? "";
        if (!/^[0-9a-f]{32}$/.test(token) || !mediaTokenOk(cfg.secret, m[1]!, token)) return json(res, 404, { error: "not_found" });
        const file = await media.get(m[1]!);
        if ("error" in file) return json(res, file.error === "unavailable" ? 503 : file.error === "too_large" ? 413 : 404, { error: file.error });
        res.writeHead(200, {
          "Content-Type": file.mime,
          "Content-Length": file.bytes.byteLength,
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(file.bytes);
      }

      if (!authorized(req)) return json(res, 401, { error: "unauthorized" });

      if (req.method === "GET" && url.pathname === "/status") {
        return json(res, 200, { ...bridge.status(), outbox: { pending: outbox.length, last_delivered_at: outbox.lastDeliveredAt?.toISOString() ?? null, last_error: outbox.lastError } });
      }
      if (req.method === "POST" && url.pathname === "/send") {
        const r = await bridge.send(parseSend(await readJson(req)));
        return json(res, 200, r);
      }
      if (req.method === "POST" && url.pathname === "/logout") {
        await bridge.logout();
        return json(res, 200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/reconnect") {
        bridge.reconnect();
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: "not_found" });
    } catch (err) {
      if (err instanceof BridgeError) {
        const status = err.code === "not_connected" ? 503 : err.code === "bad_contact" ? 422 : err.code === "send_failed" ? 502 : 400;
        return json(res, status, { error: err.code, message: err.message });
      }
      log.error("http_failed", { path: url.pathname, ...errorFields(err) });
      return json(res, 500, { error: "internal" });
    }
  });
  server.requestTimeout = 120_000;
  server.listen(cfg.port, cfg.host, () => log.info("http_listening", { host: cfg.host, port: cfg.port }));
}
