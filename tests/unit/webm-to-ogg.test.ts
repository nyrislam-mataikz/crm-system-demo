import { describe, expect, it } from "vitest";
import { opusPacketSamples, readWebmOpus, VoiceFormatError, webmToOggOpus, writeOggOpus } from "@/lib/chat/webm-to-ogg";

// ── маленький WebM, как его пишет MediaRecorder: сегмент и кластер «неизвестного» размера ──
const UNKNOWN = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
function size(n: number): number[] {
  if (n < 0x7f) return [0x80 | n];
  if (n < 0x3fff) return [0x40 | (n >> 8), n & 0xff];
  return [0x20 | (n >> 16), (n >> 8) & 0xff, n & 0xff];
}
function el(id: number[], body: number[]): number[] {
  return [...id, ...size(body.length), ...body];
}
const str = (s: string) => [...s].map((c) => c.charCodeAt(0));
const HEAD = [...str("OpusHead"), 1, 1, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0]; // моно, задержка 312, 48 кГц

/** Пакет Opus: TOC 0xF8 — CELT FB 20 мс, один кадр (960 отсчётов). */
const packet = (fill: number, len = 40) => [0xf8, ...Array.from({ length: len - 1 }, () => fill)];

function webm(packets: number[][], opts: { lacing?: boolean; codec?: string } = {}): Uint8Array {
  const trackEntry = el([0xae], [
    ...el([0xd7], [1]),
    ...el([0x86], str(opts.codec ?? "A_OPUS")),
    ...el([0x63, 0xa2], HEAD),
    ...el([0xe1], [...el([0x9f], [1]), ...el([0xb5], [0x47, 0x3b, 0x80, 0x00])]),
  ]);
  const blocks = packets.flatMap((p, i) => el([0xa3], [0x81, 0x00, i * 20, opts.lacing ? 0x82 : 0x80, ...p]));
  return new Uint8Array([
    ...el([0x1a, 0x45, 0xdf, 0xa3], [...el([0x42, 0x82], str("webm"))]),
    0x18, 0x53, 0x80, 0x67, ...UNKNOWN,
    ...el([0x15, 0x49, 0xa9, 0x66], [...el([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40])]),
    ...el([0x16, 0x54, 0xae, 0x6b], trackEntry),
    0x1f, 0x43, 0xb6, 0x75, ...UNKNOWN,
    ...el([0xe7], [0]),
    ...blocks,
  ]);
}

// ── разбор Ogg для проверки ──
type Page = { flags: number; granule: number; serial: number; seq: number; packets: Uint8Array[]; crcOk: boolean };
function crc32(b: Uint8Array): number {
  let crc = 0;
  for (const x of b) {
    crc ^= x << 24;
    for (let j = 0; j < 8; j++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
    crc >>>= 0;
  }
  return crc;
}
function pages(ogg: Uint8Array): Page[] {
  const out: Page[] = [];
  let pos = 0;
  while (pos < ogg.length) {
    const v = new DataView(ogg.buffer, ogg.byteOffset + pos);
    expect(String.fromCharCode(...ogg.subarray(pos, pos + 4))).toBe("OggS");
    const n = ogg[pos + 26]!;
    const lacing = [...ogg.subarray(pos + 27, pos + 27 + n)];
    const len = 27 + n + lacing.reduce((a, b) => a + b, 0);
    const copy = ogg.slice(pos, pos + len);
    copy.fill(0, 22, 26);
    const packets: Uint8Array[] = [];
    let at = pos + 27 + n;
    let cur = 0;
    for (const l of lacing) {
      cur += l;
      if (l < 255) {
        packets.push(ogg.slice(at, at + cur));
        at += cur;
        cur = 0;
      }
    }
    out.push({ flags: ogg[pos + 5]!, granule: v.getUint32(6, true) + v.getUint32(10, true) * 2 ** 32, serial: v.getUint32(14, true), seq: v.getUint32(18, true), packets, crcOk: crc32(copy) === v.getUint32(22, true) });
    pos += len;
  }
  return out;
}

describe("голосовое: WebM → Ogg Opus", () => {
  it("достаёт пакеты Opus и заголовок из записи MediaRecorder", () => {
    const r = readWebmOpus(webm([packet(1), packet(2), packet(3)]));
    expect(r.packets.map((p) => p[1])).toEqual([1, 2, 3]);
    expect(String.fromCharCode(...r.head!.subarray(0, 8))).toBe("OpusHead");
    expect(r.channels).toBe(1);
  });

  it("собирает правильный Ogg: заголовок, теги, звук, контрольные суммы, длительность", () => {
    const ogg = webmToOggOpus(webm([packet(1), packet(2), packet(3)]));
    const ps = pages(ogg);
    expect(ps.every((p) => p.crcOk)).toBe(true);
    expect(ps[0]!.flags).toBe(0x02); // начало потока
    expect(String.fromCharCode(...ps[0]!.packets[0]!.subarray(0, 8))).toBe("OpusHead");
    expect(String.fromCharCode(...ps[1]!.packets[0]!.subarray(0, 8))).toBe("OpusTags");
    expect(ps.at(-1)!.flags & 0x04).toBe(0x04); // конец потока
    expect(ps.at(-1)!.granule).toBe(3 * 960);
    expect(ps.map((p) => p.seq)).toEqual(ps.map((_, i) => i));
    expect(new Set(ps.map((p) => p.serial)).size).toBe(1);
    expect(ps.slice(2).flatMap((p) => p.packets).map((p) => p[1])).toEqual([1, 2, 3]);
  });

  it("длинная запись — страницами по ~1 с, пакеты длиннее 255 байт не теряются", () => {
    const many = Array.from({ length: 120 }, (_, i) => packet(i % 250, i === 7 ? 600 : 80));
    const ps = pages(writeOggOpus(many.map((p) => new Uint8Array(p)), null, 1, 42));
    const audio = ps.slice(2);
    expect(audio.length).toBe(3); // 50 + 50 + 20 пакетов по 20 мс
    expect(audio.map((p) => p.granule)).toEqual([50 * 960, 100 * 960, 120 * 960]);
    expect(audio.flatMap((p) => p.packets).map((p) => p.length)).toEqual(many.map((p) => p.length));
    expect(ps.every((p) => p.crcOk && p.serial === 42)).toBe(true);
  });

  it("длительность пакета по TOC", () => {
    expect(opusPacketSamples(new Uint8Array([0xf8]))).toBe(960); // CELT 20 мс
    expect(opusPacketSamples(new Uint8Array([0x08 | 0x01]))).toBe(1920); // SILK NB 20 мс, два кадра
    expect(opusPacketSamples(new Uint8Array([0x18 | 0x03, 3]))).toBe(3 * 2880); // SILK 60 мс × 3
    expect(opusPacketSamples(new Uint8Array([0x70]))).toBe(480); // гибрид 10 мс
  });

  it("не Opus, склейка кадров и пустая запись — понятная ошибка", () => {
    expect(() => webmToOggOpus(webm([packet(1)], { codec: "A_VORBIS" }))).toThrow(VoiceFormatError);
    expect(() => webmToOggOpus(webm([packet(1)], { lacing: true }))).toThrow(VoiceFormatError);
    expect(() => webmToOggOpus(webm([]))).toThrow(VoiceFormatError);
    expect(() => webmToOggOpus(new Uint8Array([0, 1, 2]))).toThrow(VoiceFormatError);
  });

  it("оборванный последний кусок записи не ломает файл", () => {
    const full = webm([packet(1), packet(2), packet(3)]);
    const ps = pages(webmToOggOpus(full.subarray(0, full.length - 5)));
    expect(ps.slice(2).flatMap((p) => p.packets).length).toBe(2);
  });
});
