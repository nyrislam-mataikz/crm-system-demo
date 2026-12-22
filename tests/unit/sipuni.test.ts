import { afterEach, describe, expect, it, vi } from "vitest";
import { callFailed, callOutcome, callTitle, formatDuration } from "@/lib/calls/format";
import { isAllowedRecordingHost, sniffAudio } from "@/lib/server/calls/recordings";
import { normalizeSipuniEvent, sipuniEventSchema, sipuniExt, sipuniHash, sipuniPhone } from "@/lib/sipuni/events";

describe("Sipuni: подпись запросов", () => {
  it("пример из документации (call_number): antiaon+phone+reverse+sipnumber+user+ключ → md5", () => {
    expect(sipuniHash(["0", "77011234567", "0", "201", "012345"], "f00dbabe0123456789abcdef01234567")).toBe("637138491258c2ab0a3b6e95cd9c4015");
  });
});

describe("Sipuni: номера", () => {
  it("номер клиента в E.164 из разных форматов АТС", () => {
    expect(sipuniPhone("87011234567")).toBe("+77011234567");
    expect(sipuniPhone("77011234567")).toBe("+77011234567");
    expect(sipuniPhone("+7 (701) 123-45-67")).toBe("+77011234567");
    expect(sipuniPhone("7011234567")).toBe("+77011234567");
    expect(sipuniPhone("87011234567_id123456")).toBe("+77011234567");
    expect(sipuniPhone("anonymous")).toBeNull();
    expect(sipuniPhone("201")).toBeNull();
  });

  it("внутренний номер: короткий или логин «кабинет + номер»", () => {
    expect(sipuniExt("201", "012345201", "012345")).toBe("201");
    expect(sipuniExt(undefined, "012345201", "012345")).toBe("201");
    expect(sipuniExt(undefined, "000987601", "012345")).toBeNull();
    expect(sipuniExt("abc", undefined, null)).toBeNull();
  });
});

describe("Sipuni: события АТС", () => {
  const base = { call_id: "1419783130.15593", timestamp: "1792569600" };

  it("начало входящего: клиент — звонящий, номер компании — куда звонили", () => {
    const e = normalizeSipuniEvent(sipuniEventSchema.parse({ ...base, event: "1", src_num: "87011234567", src_type: "1", dst_num: "77000000001", dst_type: "1" }), "012345");
    expect(e).toMatchObject({
      event: 1,
      ts: "2026-10-21T08:00:00.000Z",
      is_inner: false,
      src_type: 1,
      dst_type: 1,
      client_phone: "+77011234567",
      client_raw: "87011234567",
      line: "77000000001",
      short_dst: null,
    });
  });

  it("плечо на сотрудника: внутренний номер из короткого или полного", () => {
    const e = normalizeSipuniEvent(
      sipuniEventSchema.parse({ ...base, event: "1", is_inner_call: "1", src_num: "87011234567", src_type: "1", dst_num: "012345201", dst_type: "2" }),
      "012345",
    );
    expect(e.is_inner).toBe(true);
    expect(e.short_dst).toBe("201");
  });

  it("исходящий: клиент — тот, кому звонят; сотрудник — звонящий", () => {
    const e = normalizeSipuniEvent(
      sipuniEventSchema.parse({ ...base, event: "1", src_num: "012345201", src_type: "2", short_src_num: "201", dst_num: "77011234567", dst_type: "1" }),
      "012345",
    );
    expect(e.short_src).toBe("201");
    expect(e.client_phone).toBe("+77011234567");
    expect(e.line).toBeNull();
  });

  it("завершение: статус, время ответа, ссылка на запись; повтор того же события — тот же ключ", () => {
    const params = {
      ...base,
      event: "2",
      src_num: "87011234567",
      src_type: "1",
      dst_num: "012345201",
      dst_type: "2",
      status: "answer",
      call_start_timestamp: "1792569600",
      call_answer_timestamp: "1792569610",
      call_record_link: "https://sipuni.com/api/crm/record?id=1419783130.15593&hash=abc&user=012345",
    };
    const e = normalizeSipuniEvent(sipuniEventSchema.parse(params), "012345");
    expect(e.status).toBe("ANSWER");
    expect(e.answer_ts).toBe("2026-10-21T08:00:10.000Z");
    expect(e.record_link).toContain("sipuni.com/api/crm/record");
    // ссылка на запись (в ней ключ к файлу) в журнал событий не пишется
    expect(JSON.stringify(e.payload)).not.toContain("hash=");
    const again = normalizeSipuniEvent(sipuniEventSchema.parse({ ...params }), "012345");
    expect(again.dedupe_key).toBe(e.dedupe_key);
    expect(normalizeSipuniEvent(sipuniEventSchema.parse({ ...params, event: "4" }), "012345").dedupe_key).not.toBe(e.dedupe_key);
  });

  it("ответ не состоялся: время ответа 0 → нет", () => {
    const e = normalizeSipuniEvent(sipuniEventSchema.parse({ ...base, event: "2", status: "NOANSWER", call_answer_timestamp: "0" }), null);
    expect(e.answer_ts).toBeNull();
    expect(e.status).toBe("NOANSWER");
  });

  it("мусор отклоняется", () => {
    expect(sipuniEventSchema.safeParse({ ...base, event: "9" }).success).toBe(false);
    expect(sipuniEventSchema.safeParse({ ...base, event: "1", call_id: "../../etc" }).success).toBe(false);
    expect(sipuniEventSchema.safeParse({ event: "1", call_id: "1.2", timestamp: "now" }).success).toBe(false);
    const weird = normalizeSipuniEvent(sipuniEventSchema.parse({ ...base, event: "2", status: "<script>" }), null);
    expect(weird.status).toBeNull();
  });
});

describe("записи разговоров", () => {
  it("скачиваем только с серверов Sipuni и только по https", () => {
    expect(isAllowedRecordingHost("https://sipuni.com/api/crm/record?id=1", null)).toBe(true);
    expect(isAllowedRecordingHost("https://records.sipuni.com/x.mp3", null)).toBe(true);
    expect(isAllowedRecordingHost("http://sipuni.com/api/crm/record", null)).toBe(false);
    expect(isAllowedRecordingHost("https://sipuni.com.evil.kz/x", null)).toBe(false);
    expect(isAllowedRecordingHost("https://169.254.169.254/latest", null)).toBe(false);
    expect(isAllowedRecordingHost("http://127.0.0.1:3399/rec/1.wav", "http://127.0.0.1:3399")).toBe(true);
  });

  it("тип записи — по содержимому", () => {
    expect(sniffAudio(new TextEncoder().encode("ID3\u0004rest"))?.ext).toBe("mp3");
    expect(sniffAudio(new Uint8Array([0xff, 0xfb, 0x90, 0x00]))?.ext).toBe("mp3");
    expect(sniffAudio(new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WAVEfmt "))?.ext).toBe("wav");
    expect(sniffAudio(new TextEncoder().encode("OggS"))?.ext).toBe("ogg");
    expect(sniffAudio(new TextEncoder().encode('{"error":"not ready"}'))).toBeNull();
  });
});

describe("подписи звонков", () => {
  it("длительность и итог", () => {
    expect(formatDuration(75)).toBe("1:15");
    expect(formatDuration(3725)).toBe("1:02:05");
    expect(formatDuration(null)).toBe("0:00");
    expect(callOutcome({ direction: "in", status: "ended", result: "answered", talkSeconds: 192 })).toBe("разговор 3:12");
    expect(callTitle({ direction: "in", result: "missed" })).toBe("Пропущенный звонок");
    expect(callOutcome({ direction: "out", status: "ended", result: "no_answer", talkSeconds: 0 })).toBe("не дозвонились");
    expect(callOutcome({ direction: "out", status: "active", result: null, talkSeconds: null })).toBe("идёт сейчас");
    expect(callFailed({ result: "busy" })).toBe(true);
    expect(callFailed({ result: null })).toBe(false);
  });
});

describe("Sipuni: настройки окружения", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function freshEnv() {
    vi.resetModules();
    return import("@/lib/server/env");
  }

  it("в боевой сборке имитатор игнорируется", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SIPUNI_MOCK_URL", "http://127.0.0.1:3399");
    const { sipuniConfig } = await freshEnv();
    expect(sipuniConfig().apiOrigin).toBe("https://sipuni.com");
    expect(sipuniConfig().mockOrigin).toBeNull();
  });

  it("кабинет и ключ — только вместе и в правильном формате", async () => {
    vi.stubEnv("SIPUNI_USER", "012345");
    vi.stubEnv("SIPUNI_SECRET", "short");
    expect((await freshEnv()).sipuniConfig().user).toBeNull();
    vi.stubEnv("SIPUNI_SECRET", "a".repeat(32));
    const cfg = (await freshEnv()).sipuniConfig();
    expect(cfg.user).toBe("012345");
    expect(cfg.secret).toBe("a".repeat(32));
  });

  it("без длинного секрета вебхук выключен", async () => {
    vi.stubEnv("SIPUNI_WEBHOOK_TOKEN", "short");
    expect((await freshEnv()).sipuniWebhookToken()).toBeNull();
    vi.stubEnv("SIPUNI_WEBHOOK_TOKEN", "b".repeat(40));
    expect((await freshEnv()).sipuniWebhookToken()).toBe("b".repeat(40));
  });
});
