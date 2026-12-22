// Голосовое для WhatsApp: Wazzup отправляет его «голосовым» (с микрофоном и волной у клиента), только если файл —
// .ogg с кодеком Opus. Chrome, Edge и Яндекс Браузер записывают с микрофона Opus, но в обёртке WebM, поэтому
// перекладываем те же звуковые пакеты Opus из WebM в Ogg — без перекодирования, качество не меняется.
// Firefox пишет Ogg сам — ему это не нужно. Форматы: WebM/Matroska (EBML) и Ogg Opus (RFC 7845).

const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  Cluster: 0x1f43b675,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  Audio: 0xe1,
  Channels: 0x9f,
  BlockGroup: 0xa0,
  Block: 0xa1,
  SimpleBlock: 0xa3,
} as const;

// в них заходим внутрь (их размер бывает «неизвестен» — Chrome так пишет поток с микрофона)
const CONTAINERS = new Set<number>([ID.Segment, ID.Cluster, ID.Tracks, ID.TrackEntry, ID.Audio, ID.BlockGroup]);

export class VoiceFormatError extends Error {}

/** Число EBML переменной длины: длина — по старшему единичному биту первого байта. */
function vint(buf: Uint8Array, pos: number, keepMarker: boolean): { value: number; len: number; unknown: boolean } {
  const first = buf[pos];
  if (first === undefined || first === 0) throw new VoiceFormatError("broken_ebml");
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || pos + len > buf.length) throw new VoiceFormatError("broken_ebml");
  let value = keepMarker ? first : first & (0xff >> len);
  let allOnes = value === 0xff >> len;
  for (let i = 1; i < len; i++) {
    const b = buf[pos + i]!;
    value = value * 256 + b;
    if (b !== 0xff) allOnes = false;
  }
  return { value, len, unknown: !keepMarker && allOnes };
}

function readUint(buf: Uint8Array, from: number, size: number): number {
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + buf[from + i]!;
  return v;
}

type Track = { number: number; codec: string; codecPrivate: Uint8Array | null; channels: number };

/** Звуковые пакеты Opus и заголовок OpusHead из WebM. */
export function readWebmOpus(buf: Uint8Array): { head: Uint8Array | null; channels: number; packets: Uint8Array[] } {
  const tracks: Track[] = [];
  const blocks: { track: number; data: Uint8Array }[] = [];
  let track: Track | null = null;
  let pos = 0;
  while (pos < buf.length) {
    const id = vint(buf, pos, true);
    const size = vint(buf, pos + id.len, false);
    const start = pos + id.len + size.len;
    if (id.value === ID.TrackEntry) {
      track = { number: 0, codec: "", codecPrivate: null, channels: 1 };
      tracks.push(track);
    }
    if (CONTAINERS.has(id.value)) {
      pos = start; // внутрь: дети идут подряд
      continue;
    }
    if (size.unknown) throw new VoiceFormatError("unknown_size");
    const end = start + size.value;
    if (end > buf.length) break; // последний кусок записи оборван — берём то, что целое
    if (track && id.value === ID.TrackNumber) track.number = readUint(buf, start, size.value);
    else if (track && id.value === ID.CodecID) track.codec = String.fromCharCode(...buf.subarray(start, end));
    else if (track && id.value === ID.CodecPrivate) track.codecPrivate = buf.slice(start, end);
    else if (track && id.value === ID.Channels) track.channels = readUint(buf, start, size.value);
    else if (id.value === ID.SimpleBlock || id.value === ID.Block) {
      const tn = vint(buf, start, false);
      const flags = buf[start + tn.len + 2]!;
      if ((flags >> 1) & 0x03) throw new VoiceFormatError("laced_blocks"); // MediaRecorder так не пишет
      blocks.push({ track: tn.value, data: buf.slice(start + tn.len + 3, end) });
    }
    pos = end;
  }
  const opus = tracks.find((t) => t.codec === "A_OPUS");
  if (!opus) throw new VoiceFormatError("not_opus");
  const packets = blocks.filter((b) => b.track === opus.number && b.data.length > 0).map((b) => b.data);
  const head = opus.codecPrivate && ascii(opus.codecPrivate, 0, 8) === "OpusHead" ? opus.codecPrivate : null;
  return { head, channels: opus.channels, packets };
}

function ascii(buf: Uint8Array, from: number, to: number): string {
  return String.fromCharCode(...buf.subarray(from, Math.min(to, buf.length)));
}

/** Сколько отсчётов (48 кГц) в пакете Opus — по его первому байту (TOC, RFC 6716 §3.1). */
export function opusPacketSamples(p: Uint8Array): number {
  const toc = p[0]!;
  const config = toc >> 3;
  const frame = config < 12 ? [480, 960, 1920, 2880][config & 3]! : config < 16 ? [480, 960][config & 1]! : [120, 240, 480, 960][config & 3]!;
  const code = toc & 3;
  const frames = code === 0 ? 1 : code === 3 ? (p[1] ?? 0) & 0x3f : 2;
  return frame * frames;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

function crc32(page: Uint8Array): number {
  let crc = 0;
  for (const b of page) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ b) & 0xff]!) >>> 0;
  return crc;
}

function oggPage(packets: Uint8Array[], granule: number, serial: number, seq: number, flags: number): Uint8Array {
  const lacing: number[] = [];
  for (const p of packets) {
    for (let n = p.length; ; n -= 255) {
      lacing.push(Math.min(n, 255));
      if (n < 255) break;
    }
  }
  const bodyLen = packets.reduce((s, p) => s + p.length, 0);
  const page = new Uint8Array(27 + lacing.length + bodyLen);
  const view = new DataView(page.buffer);
  page.set([0x4f, 0x67, 0x67, 0x53], 0); // OggS
  page[4] = 0;
  page[5] = flags;
  view.setUint32(6, granule % 0x100000000, true);
  view.setUint32(10, Math.floor(granule / 0x100000000), true);
  view.setUint32(14, serial, true);
  view.setUint32(18, seq, true);
  page[26] = lacing.length;
  page.set(lacing, 27);
  let at = 27 + lacing.length;
  for (const p of packets) {
    page.set(p, at);
    at += p.length;
  }
  view.setUint32(22, crc32(page), true);
  return page;
}

function opusHead(channels: number): Uint8Array {
  const h = new Uint8Array(19);
  const v = new DataView(h.buffer);
  h.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0); // OpusHead
  h[8] = 1;
  h[9] = channels;
  v.setUint16(10, 312, true); // задержка кодера libopus при 48 кГц
  v.setUint32(12, 48000, true);
  return h;
}

function opusTags(): Uint8Array {
  const vendor = new TextEncoder().encode("DEMO CRM");
  const t = new Uint8Array(8 + 4 + vendor.length + 4);
  const v = new DataView(t.buffer);
  t.set(new TextEncoder().encode("OpusTags"), 0);
  v.setUint32(8, vendor.length, true);
  t.set(vendor, 12);
  v.setUint32(12 + vendor.length, 0, true);
  return t;
}

/** Ogg Opus из пакетов: страница заголовка, страница тегов, звук страницами по ~1 с. */
export function writeOggOpus(packets: Uint8Array[], head: Uint8Array | null, channels: number, serial = (Math.random() * 0x100000000) >>> 0): Uint8Array {
  if (!packets.length) throw new VoiceFormatError("empty");
  const pages: Uint8Array[] = [oggPage([head ?? opusHead(channels)], 0, serial, 0, 0x02), oggPage([opusTags()], 0, serial, 1, 0)];
  let granule = 0;
  let batch: Uint8Array[] = [];
  let segments = 0;
  let batchSamples = 0;
  const flush = (last: boolean) => {
    pages.push(oggPage(batch, granule, serial, pages.length, last ? 0x04 : 0));
    batch = [];
    segments = 0;
    batchSamples = 0;
  };
  for (const [i, p] of packets.entries()) {
    const need = Math.floor(p.length / 255) + 1;
    if (batch.length && (segments + need > 255 || batchSamples >= 48000)) flush(false);
    batch.push(p);
    segments += need;
    const n = opusPacketSamples(p);
    granule += n;
    batchSamples += n;
    if (i === packets.length - 1) flush(true);
  }
  const out = new Uint8Array(pages.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of pages) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** WebM (Opus) → Ogg Opus. */
export function webmToOggOpus(webm: Uint8Array): Uint8Array {
  const { head, channels, packets } = readWebmOpus(webm);
  return writeOggOpus(packets, head, channels);
}
