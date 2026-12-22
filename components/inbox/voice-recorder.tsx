"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { webmToOggOpus } from "@/lib/chat/webm-to-ogg";
import { cn } from "@/lib/cn";

// Запись голосового в CRM. Клиенту оно приходит обычным голосовым WhatsApp (с микрофоном и волной): для этого
// файл должен быть .ogg с кодеком Opus. Firefox так и пишет; Chrome, Edge и Яндекс Браузер пишут Opus в WebM —
// перекладываем в Ogg без перекодирования (lib/chat/webm-to-ogg). Запись — только пока открыта эта полоска:
// отправить (➤ или Enter), удалить (корзина или Esc).

export const VOICE_MAX_SECONDS = 10 * 60;
const MIN_SECONDS = 1;
const TYPES = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus"];

export function canRecordVoice(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    TYPES.some((t) => MediaRecorder.isTypeSupported(t))
  );
}

function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

type Session = { recorder: MediaRecorder; stream: MediaStream; chunks: Blob[]; ctx: AudioContext | null; timer: ReturnType<typeof setInterval>; startedAt: number };

export function VoiceRecorder({ onDone, onCancel, onError }: { onDone: (file: File) => void; onCancel: () => void; onError: (message: string) => void }) {
  const session = useRef<Session | null>(null);
  const finishing = useRef(false);
  const [ready, setReady] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [levels, setLevels] = useState<number[]>([]);
  // обработчики родителя — через ref: запись не перезапускается, если они поменялись
  const handlers = useRef({ onDone, onCancel, onError });
  useEffect(() => {
    handlers.current = { onDone, onCancel, onError };
  }, [onDone, onCancel, onError]);

  const release = useCallback(() => {
    const s = session.current;
    if (!s) return;
    clearInterval(s.timer);
    s.stream.getTracks().forEach((t) => t.stop());
    void s.ctx?.close().catch(() => undefined);
    session.current = null;
  }, []);

  const finish = useCallback(
    async (send: boolean) => {
      const s = session.current;
      if (!s || finishing.current) {
        if (!s && !send) handlers.current.onCancel();
        return;
      }
      finishing.current = true;
      const seconds = (Date.now() - s.startedAt) / 1000;
      // последний кусок записи приходит до onstop
      await new Promise<void>((resolve) => {
        if (s.recorder.state === "inactive") return resolve();
        s.recorder.onstop = () => resolve();
        s.recorder.stop();
      });
      release();
      if (!send) return handlers.current.onCancel();
      if (seconds < MIN_SECONDS) return handlers.current.onError("Слишком короткая запись — говорите хотя бы секунду.");
      try {
        const type = s.recorder.mimeType;
        const raw = new Uint8Array(await new Blob(s.chunks, { type }).arrayBuffer());
        const ogg = type.startsWith("audio/ogg") ? raw : webmToOggOpus(raw);
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        handlers.current.onDone(new File([ogg as BlobPart], `voice-${stamp}.ogg`, { type: "audio/ogg" }));
      } catch {
        handlers.current.onError("Не удалось сохранить запись. Попробуйте ещё раз.");
      }
    },
    [release],
  );

  // запись начинается, как только полоска открылась
  useEffect(() => {
    let alive = true;
    void (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (err) {
        if (!alive) return;
        const denied = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");
        handlers.current.onError(
          denied
            ? "Браузер не даёт доступ к микрофону. Нажмите на значок замка слева от адреса сайта → «Микрофон» → «Разрешить»."
            : "Микрофон не найден. Подключите наушники с микрофоном.",
        );
        return;
      }
      if (!alive) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t))!;
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32_000 });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      // громкость — «живая» волна, как в WhatsApp при записи
      let ctx: AudioContext | null = null;
      let analyser: AnalyserNode | null = null;
      try {
        ctx = new AudioContext();
        analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(analyser);
      } catch {
        ctx = null;
      }
      const sample = new Uint8Array(512);
      const startedAt = Date.now();
      const timer = setInterval(() => {
        const sec = (Date.now() - startedAt) / 1000;
        setElapsed(sec);
        if (analyser) {
          analyser.getByteTimeDomainData(sample);
          let sum = 0;
          for (const v of sample) sum += ((v - 128) / 128) ** 2;
          const level = Math.min(1, Math.sqrt(sum / sample.length) * 5);
          setLevels((l) => [...l.slice(-47), level]);
        }
        if (sec >= VOICE_MAX_SECONDS) void finish(true);
      }, 100);
      session.current = { recorder, stream, chunks, ctx, timer, startedAt };
      recorder.start();
      setReady(true);
    })();
    return () => {
      alive = false;
      const s = session.current;
      if (s && s.recorder.state !== "inactive") s.recorder.stop();
      release();
    };
  }, [finish, release]);

  // Enter — отправить, Esc — удалить
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void finish(false);
      } else if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void finish(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [finish]);

  return (
    <div className="flex items-center gap-2" role="group" aria-label="Запись голосового">
      <button
        type="button"
        onClick={() => void finish(false)}
        className="inline-flex size-11 shrink-0 items-center justify-center rounded-pill text-danger hover:bg-danger-soft"
        aria-label="Удалить запись"
        title="Удалить запись (Esc)"
      >
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
        </svg>
      </button>
      <div className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md border border-rule bg-canvas px-3.5">
        <span className={cn("size-2.5 shrink-0 rounded-pill bg-danger", ready && "animate-pulse")} aria-hidden="true" />
        <span className="shrink-0 text-sm font-semibold tabular-nums" aria-live="off">
          {ready ? clock(elapsed) : "Микрофон…"}
        </span>
        <div className="flex h-6 min-w-0 flex-1 items-center justify-end gap-[2px] overflow-hidden" aria-hidden="true">
          {levels.map((l, i) => (
            <span key={i} className="w-[3px] shrink-0 rounded-pill bg-ink/40" style={{ height: `${Math.max(12, Math.round(l * 100))}%` }} />
          ))}
        </div>
      </div>
      <button
        type="button"
        onClick={() => void finish(true)}
        disabled={!ready}
        className="inline-flex size-11 shrink-0 items-center justify-center rounded-pill bg-accent text-white shadow-sm hover:brightness-110 disabled:opacity-50"
        aria-label="Отправить голосовое"
        title="Отправить (Enter)"
      >
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 12h14M13 6l6 6-6 6" />
        </svg>
      </button>
    </div>
  );
}
