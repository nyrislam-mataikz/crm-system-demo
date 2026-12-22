"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { cn } from "@/lib/cn";

// Голосовое и аудио в переписке — как в WhatsApp: круглая кнопка, волна с бегунком, время и скорость 1× / 1.5× / 2×.
// Файл качается, когда сообщение видно на экране (с домена CRM, ?view=audio): по нему рисуется волна, из него же
// и звук — второй раз не скачивается. Не получилось (старый браузер, большой файл) — играет как раньше, по ссылке.

const BARS = 36;
const SPEEDS = [1, 1.5, 2] as const;
const FLAT = Array.from({ length: BARS }, () => 0.18);

// одновременно играет одно сообщение
let playingNow: HTMLAudioElement | null = null;

function clock(sec: number): string {
  const s = Number.isFinite(sec) ? Math.max(0, Math.round(sec)) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Волна: громкость по кусочкам записи (0…1). */
async function analyse(bytes: ArrayBuffer): Promise<{ peaks: number[]; duration: number } | null> {
  try {
    const buf = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(bytes);
    const data = buf.getChannelData(0);
    const step = Math.max(1, Math.floor(data.length / BARS));
    const rms = Array.from({ length: BARS }, (_, i) => {
      const from = i * step;
      const to = Math.min(data.length, from + step);
      let sum = 0;
      for (let j = from; j < to; j++) sum += data[j]! * data[j]!;
      return Math.sqrt(sum / Math.max(1, to - from));
    });
    const max = Math.max(...rms, 1e-4);
    return { peaks: rms.map((v) => Math.max(0.12, Math.sqrt(v / max))), duration: buf.duration };
  } catch {
    return null;
  }
}

function PlayGlyph({ playing }: { playing: boolean }) {
  return playing ? (
    <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden="true">
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" className="ml-0.5 size-4" fill="currentColor" aria-hidden="true">
      <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z" />
    </svg>
  );
}

export function VoiceNote({ src, voice, out }: { src: string; /** голосовое (ogg/opus), а не аудиофайл */ voice: boolean; out: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const wantPlay = useRef(false);
  const [url, setUrl] = useState<string | null>(null);
  const [peaks, setPeaks] = useState<number[]>(FLAT);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [broken, setBroken] = useState(false);

  // качаем, когда сообщение показалось на экране
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let alive = true;
    let blobUrl: string | null = null;
    const load = async () => {
      try {
        const res = await fetch(`${src}?view=audio`);
        if (!res.ok) throw new Error(String(res.status));
        const bytes = await res.arrayBuffer();
        const info = await analyse(bytes.slice(0)); // decodeAudioData забирает буфер себе — отдаём копию
        if (!alive) return;
        blobUrl = URL.createObjectURL(new Blob([bytes], { type: res.headers.get("content-type") ?? "audio/ogg" }));
        if (info) {
          setPeaks(info.peaks);
          setDuration(info.duration);
        }
        setUrl(blobUrl);
      } catch {
        if (alive) setUrl(src); // по ссылке хранилища, без волны
      }
    };
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          void load();
        }
      },
      { rootMargin: "300px" },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [src]);

  // нажали «играть» до того, как файл скачался — играем, как только он готов
  useEffect(() => {
    const a = audio.current;
    if (!url || !a || !wantPlay.current) return;
    wantPlay.current = false;
    if (playingNow && playingNow !== a) playingNow.pause();
    playingNow = a;
    a.playbackRate = speed;
    void a.play().catch(() => setBroken(true));
  }, [url, speed]);

  function toggle() {
    const a = audio.current;
    if (!a || !url) {
      wantPlay.current = true;
      return;
    }
    if (!a.paused) {
      a.pause();
      return;
    }
    if (playingNow && playingNow !== a) playingNow.pause();
    playingNow = a;
    a.playbackRate = speed;
    void a.play().catch(() => setBroken(true));
  }

  function seek(e: PointerEvent<HTMLDivElement>) {
    const a = audio.current;
    if (!a || !duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    a.currentTime = ratio * duration;
    setTime(a.currentTime);
  }

  function nextSpeed() {
    const s = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!;
    setSpeed(s);
    if (audio.current) audio.current.playbackRate = s;
  }

  const progress = duration > 0 ? Math.min(1, time / duration) : 0;
  const started = playing || time > 0;

  return (
    <div ref={box} className="flex w-64 max-w-full items-center gap-2.5 py-0.5">
      {url ? (
        <audio
          ref={audio}
          src={url}
          preload="metadata"
          className="hidden"
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration((cur) => cur || d);
          }}
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={(e) => {
            setPlaying(false);
            setTime(0);
            e.currentTarget.currentTime = 0;
          }}
          onError={() => setBroken(true)}
        />
      ) : null}
      <button
        type="button"
        onClick={toggle}
        disabled={broken}
        className="inline-flex size-10 shrink-0 items-center justify-center rounded-pill bg-accent text-white shadow-sm transition hover:brightness-110 disabled:opacity-40"
        aria-label={playing ? "Пауза" : voice ? "Слушать голосовое" : "Слушать аудио"}
      >
        <PlayGlyph playing={playing} />
      </button>
      <div className="min-w-0 flex-1">
        <div
          className={cn("relative flex h-7 cursor-pointer touch-none items-center justify-between", !duration && "cursor-default")}
          onPointerDown={seek}
          role="slider"
          aria-label="Перемотка"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(time)}
          tabIndex={-1}
        >
          {peaks.map((h, i) => (
            <span
              key={i}
              className={cn("w-[3px] rounded-pill transition-colors", (i + 0.5) / BARS <= progress ? "bg-accent" : out ? "bg-ink/25" : "bg-ink/20")}
              style={{ height: `${Math.round(h * 100)}%` }}
            />
          ))}
          {/* бегунок */}
          <span
            className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-pill bg-accent shadow-sm"
            style={{ left: `${progress * 100}%` }}
            aria-hidden="true"
          />
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-subtle">
          {voice ? (
            <svg viewBox="0 0 24 24" className="size-3.5 text-accent" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-label="Голосовое">
              <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM19 11a7 7 0 0 1-14 0M12 18v3" />
            </svg>
          ) : null}
          <span className="tabular-nums">{broken ? "Не удалось открыть" : clock(started ? time : duration)}</span>
          {started ? (
            <button type="button" onClick={nextSpeed} className="ml-auto rounded-pill bg-ink/10 px-1.5 font-semibold text-ink hover:bg-ink/15" aria-label="Скорость">
              {speed}×
            </button>
          ) : null}
          <a href={`${src}?download=1`} className={cn("text-subtle hover:text-accent", !started && "ml-auto")} aria-label="Скачать" title="Скачать">
            <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
            </svg>
          </a>
        </div>
      </div>
    </div>
  );
}
