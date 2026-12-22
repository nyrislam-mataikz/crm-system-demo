"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RTCSession } from "jssip/lib/RTCSession";
import type { Socket } from "jssip/lib/Socket";
import type { RTCSessionEvent, UA } from "jssip/lib/UA";
import { getJson } from "@/components/inbox/poll";
import { Icon } from "@/components/shell/icons";
import { buttonClass } from "@/components/ui/button";
import { formatDuration } from "@/lib/calls/format";
import { cn } from "@/lib/cn";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { withSipHostFix } from "@/lib/calls/sip-host-fix";
import { formatPhone, normalizePhone } from "@/lib/domain/phone";
import { setSoftphone } from "./softphone-store";
import { useDraggable } from "./use-draggable";

/**
 * Звонилка в CRM — как amoCall в amoCRM: звонки идут прямо из браузера, без приложений и трубок. Браузер подключается
 * к нашему шлюзу (Asterisk на сервере CRM, см. deploy/asterisk) и звонит через Sipuni от имени внутреннего номера
 * сотрудника — запись, статистика и события Sipuni остаются как раньше. Нужны наушники с микрофоном и Chrome/Edge/Яндекс.
 */

type Config =
  | { enabled: true; wsUrl: string; uri: string; password: string; ext: string; displayName: string }
  | { enabled: false; reason: string; ext?: string };
type Caller = { contactId: string; name: string; dealNumber: number | null; dealTitle: string | null };
type Conn = "off" | "connecting" | "ready" | "error";
type Call = {
  direction: "in" | "out";
  phone: string;
  state: "ringing" | "calling" | "talking" | "ended";
  startedAt: number;
  answeredAt: number | null;
  caller: Caller | null;
  muted: boolean;
  held: boolean;
  endReason: string | null;
};

const KEYS: [string, string][] = [
  ["1", ""],
  ["2", "ABC"],
  ["3", "DEF"],
  ["4", "GHI"],
  ["5", "JKL"],
  ["6", "MNO"],
  ["7", "PQRS"],
  ["8", "TUV"],
  ["9", "WXYZ"],
  ["*", ""],
  ["0", "+"],
  ["#", ""],
];

const END_REASON: Record<string, string> = {
  Busy: "Занято",
  Rejected: "Отклонён",
  "Request Timeout": "Не отвечает",
  "No Answer": "Не отвечает",
  Unavailable: "Абонент недоступен",
  "Not Found": "Номер не найден",
  "Address Incomplete": "Неполный номер",
  Canceled: "Звонок отменён",
  "User Denied Media Access": "Нет доступа к микрофону",
  "Connection Error": "Нет связи с телефонией",
  "WebRTC Error": "Ошибка звука",
};

/** Номер для набора в Sipuni: «7XXXXXXXXXX» (как в обратном звонке), короткие внутренние номера — как есть. */
function dialable(raw: string): string | null {
  const t = raw.replace(/[^\d+*#]/g, "");
  if (/^\d{3,5}$/.test(t)) return t;
  const e164 = normalizePhone(t);
  return e164 ? e164.replace(/^\+/, "") : null;
}

const display = (phone: string) =>
  !/\d{3}/.test(phone) ? "Скрытый номер" : /^\d{3,5}$/.test(phone) ? `Внутренний ${phone}` : formatPhone(phone.startsWith("+") ? phone : `+${phone}`) || phone;

/** Звук входящего (два тона) и гудки исходящего — WebAudio, без файлов. */
function useTones() {
  const ctx = useRef<AudioContext | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stop = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);
  const beep = (freqs: number[], ms: number) => {
    const c = (ctx.current ??= new AudioContext());
    if (c.state === "suspended") void c.resume();
    const g = c.createGain();
    g.gain.value = 0.06;
    g.connect(c.destination);
    for (const f of freqs) {
      const o = c.createOscillator();
      o.frequency.value = f;
      o.connect(g);
      o.start();
      o.stop(c.currentTime + ms / 1000);
    }
  };
  const ring = useCallback(() => {
    stop();
    const once = () => {
      beep([660, 880], 350);
      setTimeout(() => beep([660, 880], 350), 450);
    };
    once();
    timer.current = setInterval(once, 2500);
  }, [stop]);
  const ringback = useCallback(() => {
    stop();
    beep([425], 1000);
    timer.current = setInterval(() => beep([425], 1000), 4000);
  }, [stop]);
  useEffect(() => () => stop(), [stop]);
  return { ring, ringback, stop };
}

function Glyph({ d, className }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
function CtlButton({ label, d, on, onClick }: { label: string; d: string; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      aria-label={label}
      title={label}
      className={cn("inline-flex size-10 shrink-0 items-center justify-center rounded-pill", on ? "bg-ink text-ink-inverse" : "bg-sunken text-ink hover:bg-rule")}
    >
      <Glyph d={d} className="size-[18px]" />
    </button>
  );
}
const MIC = "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3";
const MIC_OFF = "M2 2l20 20M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V5a3 3 0 0 0-5.94-.6M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23M12 19v3";
const PAUSE = "M10 4H6v16h4zM18 4h-4v16h4z";
const GRID = "M5 5h.01M12 5h.01M19 5h.01M5 12h.01M12 12h.01M19 12h.01M5 19h.01M12 19h.01M19 19h.01";
const BACK = "M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM18 9l-6 6M12 9l6 6";

type Perm = PermissionState | "unknown";

/** Разрешён ли микрофон: если браузер спросит только при «Ответить», звонок легко упустить — просим заранее. */
function useMicPermission(enabled: boolean) {
  const [state, setState] = useState<Perm>("unknown");
  useEffect(() => {
    if (!enabled || !navigator.permissions?.query) return;
    let alive = true;
    let status: PermissionStatus | null = null;
    navigator.permissions
      .query({ name: "microphone" as PermissionName })
      .then((st) => {
        if (!alive) return;
        status = st;
        setState(st.state);
        st.onchange = () => setState(st.state);
      })
      .catch(() => undefined); // браузер не умеет спрашивать о микрофоне заранее — узнаем при звонке
    return () => {
      alive = false;
      if (status) status.onchange = null;
    };
  }, [enabled]);
  const ask = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setState("granted");
    } catch {
      /* закрыли вопрос браузера или запретили — состояние обновит onchange */
    }
  }, []);
  return { state, ask };
}

export function Softphone() {
  const [config, setConfig] = useState<Config | null>(null);
  const [conn, setConn] = useState<Conn>("connecting");
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState("");
  const [call, setCall] = useState<Call | null>(null);
  const [keypad, setKeypad] = useState(false);
  const [micDenied, setMicDenied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const ua = useRef<UA | null>(null);
  const session = useRef<RTCSession | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const tones = useTones();
  const { stop: stopTones, ring, ringback } = tones;
  const { ref: dragRef, style: dragStyle, dragging, handleProps: dragHandle } = useDraggable<HTMLElement>();
  const mic = useMicPermission(Boolean(config?.enabled));
  const [notif, setNotif] = useState<NotificationPermission | "unsupported">(() =>
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported",
  );

  // доступ звонилки — только если у сотрудника есть внутренний номер и шлюз настроен
  useEffect(() => {
    let alive = true;
    getJson<Config>("/api/me/softphone")
      .then((c) => alive && setConfig(c))
      .catch(() => alive && setConfig({ enabled: false, reason: "error" }));
    return () => {
      alive = false;
    };
  }, []);

  const lookup = useCallback(async (phone: string) => {
    try {
      const r = await getJson<{ caller: Caller | null }>(`/api/calls/lookup?phone=${encodeURIComponent(phone)}`);
      setCall((c) => (c && c.phone === phone ? { ...c, caller: r.caller } : c));
    } catch {
      /* без карточки клиента звонок всё равно идёт */
    }
  }, []);

  const finish = useCallback(
    (reason: string | null) => {
      stopTones();
      session.current = null;
      setKeypad(false);
      setCall((c) => (c ? { ...c, state: "ended", endReason: reason } : c));
      setTimeout(() => setCall((c) => (c?.state === "ended" ? null : c)), 3500);
    },
    [stopTones],
  );

  const attach = useCallback(
    (s: RTCSession) => {
      session.current = s;
      // Не ждём полного сбора сетевых адресов: при медленном или закрытом STUN звонок висел на «Вызов…» десятки секунд.
      // Шлюзу с публичным адресом хватает первого адреса браузера — остальное браузер договорит сам (ICE).
      let iceSent = false;
      let iceTimer: ReturnType<typeof setTimeout> | null = null;
      s.on("icecandidate", (e) => {
        const go = () => {
          if (iceSent) return;
          iceSent = true;
          if (iceTimer) clearTimeout(iceTimer);
          e.ready();
        };
        if (e.candidate.type === "srflx") go();
        else iceTimer ??= setTimeout(go, 700);
      });
      const playRemote = () => {
        const pc = s.connection;
        if (!pc || !audio.current) return;
        const stream = new MediaStream();
        pc.getReceivers().forEach((r) => r.track && stream.addTrack(r.track));
        audio.current.srcObject = stream;
        void audio.current.play().catch(() => undefined);
      };
      s.on("peerconnection", (e) => e.peerconnection.addEventListener("track", playRemote));
      s.on("progress", () => {
        if (s.direction === "outgoing") ringback();
      });
      s.on("accepted", () => {
        stopTones();
        playRemote();
        setCall((c) => (c ? { ...c, state: "talking", answeredAt: Date.now() } : c));
      });
      s.on("confirmed", playRemote);
      s.on("hold", () => setCall((c) => (c ? { ...c, held: true } : c)));
      s.on("unhold", () => setCall((c) => (c ? { ...c, held: false } : c)));
      s.on("ended", () => finish(null));
      s.on("failed", (e) => {
        if (e.cause === "User Denied Media Access") setMicDenied(true);
        finish(END_REASON[e.cause] ?? (e.originator === "local" ? null : "Звонок не состоялся"));
      });
    },
    [finish, ringback, stopTones],
  );

  // подключение к шлюзу (JsSIP грузится только тем, у кого звонилка включена)
  useEffect(() => {
    if (!config?.enabled) return;
    let stopped = false;
    void (async () => {
      const { default: JsSIP } = await import("jssip");
      if (stopped) return;
      // имя сервера телефонии из одних цифр JsSIP не принимает — без обёртки входящие не звонили (см. sip-host-fix)
      // (в типах JsSIP обработчики сокета описаны методами, на деле это свойства — отсюда приведение)
      const socket = withSipHostFix(new JsSIP.WebSocketInterface(config.wsUrl)) as unknown as Socket;
      const agent = new JsSIP.UA({
        sockets: [socket],
        uri: config.uri,
        // постоянное имя в Contact (как в uri): входящий, адресованный любой вкладке сотрудника, браузер принимает
        contact_uri: `sip:web-${config.ext}@${Math.random().toString(36).slice(2, 10)}.invalid;transport=ws`,
        password: config.password,
        display_name: config.displayName,
        register: true,
        register_expires: 300,
        session_timers: false,
        connection_recovery_min_interval: 2,
        connection_recovery_max_interval: 30,
      });
      agent.on("registered", () => setConn("ready"));
      agent.on("unregistered", () => setConn("connecting"));
      agent.on("registrationFailed", () => setConn("error"));
      agent.on("disconnected", () => setConn("error"));
      agent.on("newRTCSession", (e: RTCSessionEvent) => {
        const s = e.session as RTCSession;
        if (s.direction !== "incoming") return;
        // второй входящий во время разговора — «занято»
        if (session.current) {
          s.terminate({ status_code: 486, reason_phrase: "Busy Here" });
          return;
        }
        const phone = s.remote_identity.uri.user ?? "";
        attach(s);
        setCall({ direction: "in", phone, state: "ringing", startedAt: Date.now(), answeredAt: null, caller: null, muted: false, held: false, endReason: null });
        setOpen(true);
        ring();
        if (/^\+?\d{6,15}$/.test(phone)) void lookup(phone.startsWith("+") ? phone : `+${phone}`);
      });
      agent.start();
      ua.current = agent;
    })().catch((err: unknown) => {
      console.error("softphone:", err);
      setConn("error");
    });
    return () => {
      stopped = true;
      ua.current?.stop();
      ua.current = null;
      setConn("off");
    };
  }, [config, attach, lookup, ring]);

  const dial = useCallback(
    (raw: string) => {
      const agent = ua.current;
      const target = dialable(raw);
      if (!agent || !target || session.current) return;
      setOpen(true);
      setMicDenied(false);
      setCall({ direction: "out", phone: target, state: "calling", startedAt: Date.now(), answeredAt: null, caller: null, muted: false, held: false, endReason: null });
      void lookup(/^\d{3,5}$/.test(target) ? target : `+${target}`);
      const s = agent.call(`sip:${target}@${new URL(config && config.enabled ? config.wsUrl : "wss://x").hostname}`, {
        mediaConstraints: { audio: true, video: false },
        pcConfig: { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] },
      });
      attach(s);
    },
    [attach, config, lookup],
  );

  // кнопка «Позвонить» в сделке, клиенте и чате звонит через звонилку, когда она готова;
  // пока в углу стоит кнопка звонилки (и «не подключена» тоже), карточки звонков поднимаются над ней
  const noLine = config?.enabled === false && config.reason === "no_line";
  useEffect(() => {
    setSoftphone({ ready: conn === "ready", dial: conn === "ready" ? (p) => dial(p) : null });
    if (conn === "ready" || noLine) document.documentElement.dataset.softphone = "1";
    else delete document.documentElement.dataset.softphone;
    return () => setSoftphone({ ready: false, dial: null });
  }, [conn, dial, noLine]);

  // пока в звонилке звонок — отдельная карточка звонка не нужна (всё в одном окне)
  const live = Boolean(call && call.state !== "ended");
  useEffect(() => {
    setSoftphone({ inCall: live });
    return () => setSoftphone({ inCall: false });
  }, [live]);

  // секундомер разговора
  useEffect(() => {
    if (!call || call.state === "ended") return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [call]);

  const answer = useCallback(() => {
    const s = session.current;
    if (!s || s.isEstablished() || s.isEnded()) return;
    stopTones();
    setMicDenied(false);
    try {
      s.answer({ mediaConstraints: { audio: true, video: false }, pcConfig: { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] } });
    } catch {
      /* двойное нажатие «Ответить» — звонок уже принимается */
    }
  }, [stopTones]);

  // входящий, а вкладка CRM в фоне: мигает заголовок вкладки, и (если разрешено) уведомление — по нажатию звонок принимается
  const ringingIn = call?.state === "ringing" && call.direction === "in";
  const callerName = useRef("");
  const shownName = call?.caller?.name ?? (call ? display(call.phone) : "");
  useEffect(() => {
    callerName.current = shownName;
  }, [shownName]);
  useEffect(() => {
    if (!ringingIn) return;
    const original = document.title;
    let flip = false;
    const flash = setInterval(() => {
      flip = !flip;
      document.title = flip ? "📞 Входящий звонок" : original;
    }, 1000);
    let note: Notification | null = null;
    // чуть ждём: за это время находится клиент — в уведомлении будет имя, а не только номер
    const show = setTimeout(() => {
      if (!("Notification" in window) || Notification.permission !== "granted") return;
      if (document.visibilityState === "visible" && document.hasFocus()) return;
      note = new Notification("Входящий звонок", { body: `${callerName.current}\nНажмите, чтобы ответить`, tag: "demo-call", requireInteraction: true });
      note.onclick = () => {
        window.focus();
        setOpen(true);
        answer();
        note?.close();
      };
    }, 700);
    return () => {
      clearInterval(flash);
      clearTimeout(show);
      note?.close();
      document.title = original;
    };
  }, [ringingIn, answer]);
  const hangup = () => {
    stopTones();
    try {
      session.current?.terminate();
    } catch {
      finish(null);
    }
  };
  const toggleMute = () => {
    const s = session.current;
    if (!s || !call) return;
    if (call.muted) s.unmute({ audio: true });
    else s.mute({ audio: true });
    setCall({ ...call, muted: !call.muted });
  };
  const toggleHold = () => {
    const s = session.current;
    if (!s || !call) return;
    if (call.held) s.unhold();
    else s.hold();
  };
  const press = (k: string) => {
    if (call && call.state === "talking") session.current?.sendDTMF(k);
    else setNumber((n) => (n + k).slice(0, 20));
  };

  if (noLine && config.ext) return <NoLine ext={config.ext} open={open} onToggle={() => setOpen((o) => !o)} />;
  if (!config?.enabled) return null;

  const status =
    conn === "ready"
      ? { dot: "bg-success", text: `Готов · ${config.ext}` }
      : conn === "connecting"
        ? { dot: "bg-warning animate-pulse", text: "Подключение…" }
        : { dot: "bg-danger", text: "Нет связи с телефонией" };
  const name = shownName;
  const callTitle = !call
    ? status.text
    : call.state === "ringing"
      ? "Входящий звонок"
      : call.state === "calling"
        ? "Вызов…"
        : call.state === "talking"
          ? call.held
            ? "На удержании"
            : "Разговор"
          : (call.endReason ?? "Звонок завершён");
  const callDot = !call
    ? status.dot
    : call.state === "talking"
      ? "bg-success"
      : call.state === "ended"
        ? "bg-rule-strong"
        : "bg-accent";
  const askNotif = () => {
    void Notification.requestPermission().then(setNotif);
  };
  const setupMic = mic.state === "prompt" || mic.state === "denied";

  return (
    <>
      <audio ref={audio} autoPlay className="hidden" />

      {/* кнопка звонилки */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={live ? "Открыть звонок" : "Телефон"}
        className={cn(
          "fixed bottom-20 right-4 z-40 inline-flex size-14 items-center justify-center rounded-pill shadow-lg transition-transform hover:scale-105 lg:bottom-6 lg:right-6",
          live ? "bg-success text-white" : "bg-ink text-ink-inverse",
          call?.state === "ringing" && "animate-bounce",
        )}
      >
        <Icon name="phone" className="size-6" />
        <span className={cn("absolute right-1 top-1 size-3 rounded-pill border-2 border-canvas", conn === "ready" && setupMic ? "bg-warning" : status.dot)} />
      </button>

      {open ? (
        <section
          ref={dragRef}
          style={dragStyle}
          aria-label="Телефон"
          className={cn(
            "fixed inset-x-2 bottom-36 z-40 overflow-hidden rounded-xl border border-rule bg-raised shadow-xl sm:inset-x-auto sm:right-4 lg:bottom-24 lg:right-6",
            call ? "sm:w-[300px]" : "sm:w-[340px]",
            dragging && "select-none shadow-2xl",
          )}
        >
          {/* шапка — за неё окно перетаскивается */}
          <header
            {...dragHandle}
            className={cn("flex touch-none items-center gap-2 border-b border-rule py-1.5 pl-3 pr-1.5 sm:cursor-grab", dragging && "sm:cursor-grabbing")}
          >
            <span className={cn("relative inline-flex size-2 shrink-0 rounded-pill", callDot)} aria-hidden="true">
              {call?.state === "ringing" ? <span className="absolute inset-0 animate-ping rounded-pill bg-accent opacity-60" /> : null}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-muted">{callTitle}</span>
            {call?.state === "talking" ? (
              <span className="text-xs font-semibold tabular-nums text-success">{formatDuration((now - (call.answeredAt ?? now)) / 1000)}</span>
            ) : null}
            <span className="hidden select-none px-0.5 text-subtle sm:inline" aria-hidden="true">
              ⠿
            </span>
            <button type="button" onClick={() => setOpen(false)} className="inline-flex size-7 items-center justify-center rounded-pill text-muted hover:bg-sunken" aria-label="Свернуть">
              ✕
            </button>
          </header>

          {call ? (
            <div className="p-3">
              <div className="flex items-center gap-3">
                <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-pill bg-accent-soft font-display text-base font-semibold text-accent" aria-hidden="true">
                  {call.caller?.name ? call.caller.name.slice(0, 1).toUpperCase() : <Icon name="phone" className="size-[18px]" />}
                </span>
                <div className="min-w-0 flex-1 leading-snug">
                  <div className="truncate font-semibold">{name}</div>
                  {call.caller?.name ? <div className="truncate text-xs text-muted">{display(call.phone)}</div> : null}
                  {call.caller?.dealNumber ? (
                    <Link href={`/deals/${call.caller.dealNumber}`} className="block truncate text-xs font-semibold text-accent hover:underline">
                      Сделка {formatDealNumber(call.caller.dealNumber)}
                      {call.caller.dealTitle ? <span className="font-normal text-muted"> · {call.caller.dealTitle}</span> : null}
                    </Link>
                  ) : call.caller ? (
                    <Link href={`/contacts/${call.caller.contactId}`} className="block text-xs font-semibold text-accent hover:underline">
                      Карточка клиента
                    </Link>
                  ) : call.direction === "in" ? (
                    <div className="text-xs text-subtle">Новый номер</div>
                  ) : null}
                </div>
              </div>
              {micDenied || (call.state === "ringing" && mic.state === "denied") ? (
                <p className="mt-2 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
                  Браузер не даёт доступ к микрофону. Нажмите на значок замка слева от адреса сайта → «Микрофон» → «Разрешить» и повторите.
                </p>
              ) : null}

              {call.state === "ringing" ? (
                <>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={hangup}
                      className="inline-flex h-11 items-center justify-center gap-2 rounded-pill bg-danger text-sm font-semibold text-white shadow-sm hover:brightness-110"
                    >
                      <Icon name="phone" className="size-[18px] rotate-[135deg]" />
                      Отклонить
                    </button>
                    <button
                      type="button"
                      onClick={answer}
                      className="inline-flex h-11 items-center justify-center gap-2 rounded-pill bg-success text-sm font-semibold text-white shadow-sm ring-4 ring-success/25 hover:brightness-110"
                    >
                      <Icon name="phone" className="size-[18px] motion-safe:animate-bounce" />
                      Ответить
                    </button>
                  </div>
                  {mic.state === "prompt" ? (
                    <p className="mt-2 text-center text-xs text-muted">После «Ответить» браузер спросит про микрофон — нажмите «Разрешить».</p>
                  ) : null}
                </>
              ) : call.state !== "ended" ? (
                <>
                  <div className="mt-3 flex items-center gap-2">
                    {call.state === "talking" ? (
                      <>
                        <CtlButton label={call.muted ? "Включить микрофон" : "Выключить микрофон"} d={call.muted ? MIC_OFF : MIC} on={call.muted} onClick={toggleMute} />
                        <CtlButton label={call.held ? "Снять с удержания" : "Удержание"} d={PAUSE} on={call.held} onClick={toggleHold} />
                        <CtlButton label="Клавиши" d={GRID} on={keypad} onClick={() => setKeypad((k) => !k)} />
                      </>
                    ) : null}
                    <button
                      type="button"
                      onClick={hangup}
                      className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-pill bg-danger text-sm font-semibold text-white shadow-sm hover:brightness-110"
                    >
                      <Icon name="phone" className="size-[18px] rotate-[135deg]" />
                      {call.state === "calling" ? "Отменить" : "Завершить"}
                    </button>
                  </div>
                  {call.state === "talking" && keypad ? (
                    <div className="mx-auto mt-3 grid w-52 grid-cols-3 gap-1.5">
                      {KEYS.map(([k]) => (
                        <button key={k} type="button" onClick={() => press(k)} className="h-9 rounded-pill bg-sunken font-semibold hover:bg-rule">
                          {k}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : (
            <form
              className="px-5 pb-5 pt-4"
              onSubmit={(e) => {
                e.preventDefault();
                dial(number);
              }}
            >
              <div className="flex items-center gap-2 border-b border-rule pb-2">
                <input
                  value={number}
                  onChange={(e) => setNumber(e.target.value.replace(/[^\d+*# ()-]/g, "").slice(0, 24))}
                  inputMode="tel"
                  autoComplete="off"
                  placeholder="Номер или внутренний"
                  aria-label="Номер телефона"
                  className="min-w-0 flex-1 bg-transparent py-1.5 text-center font-display text-2xl font-semibold tracking-display tabular-nums placeholder:text-base placeholder:font-sans placeholder:font-normal placeholder:text-subtle focus:outline-none"
                />
                {number ? (
                  <button type="button" onClick={() => setNumber((n) => n.slice(0, -1))} className="inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken" aria-label="Стереть">
                    <Glyph d={BACK} className="size-5" />
                  </button>
                ) : null}
              </div>
              <div className="mx-auto mt-4 grid w-64 grid-cols-3 gap-x-4 gap-y-3">
                {KEYS.map(([k, sub]) => (
                  <button
                    key={k}
                    type="button"
                    aria-label={k}
                    onClick={() => press(k)}
                    className="flex h-14 flex-col items-center justify-center rounded-pill bg-sunken leading-none transition-colors hover:bg-rule active:scale-95"
                  >
                    <span className="text-xl font-semibold">{k}</span>
                    {sub ? <span className="mt-0.5 text-[9px] font-semibold tracking-widest text-subtle">{sub}</span> : null}
                  </button>
                ))}
              </div>
              <button
                type="submit"
                disabled={conn !== "ready" || !dialable(number)}
                className="mx-auto mt-4 flex size-14 items-center justify-center rounded-pill bg-success text-white shadow-md transition-[filter,opacity] hover:brightness-110 disabled:opacity-40"
                aria-label="Позвонить"
              >
                <Icon name="phone" className="size-6" />
              </button>
              {conn === "error" ? <p className="mt-3 text-center text-xs text-danger">Нет связи с телефонией. Переподключаемся автоматически…</p> : null}

              {/* подготовка: чтобы входящий принимался одним нажатием и был виден, когда CRM в фоне */}
              {conn === "ready" && (setupMic || notif === "default") ? (
                <div className="mt-4 space-y-2 rounded-md bg-sunken p-3 text-xs">
                  {mic.state === "prompt" ? (
                    <div className="flex items-center gap-2">
                      <span className="flex-1 text-muted">Разрешите микрофон заранее — тогда звонок принимается одним нажатием.</span>
                      <button type="button" onClick={() => void mic.ask()} className={buttonClass("secondary", "sm", "shrink-0")}>
                        Разрешить
                      </button>
                    </div>
                  ) : mic.state === "denied" ? (
                    <p className="text-danger">Микрофон запрещён: звонки не будут слышны. Нажмите на значок замка слева от адреса сайта → «Микрофон» → «Разрешить».</p>
                  ) : null}
                  {notif === "default" ? (
                    <div className="flex items-center gap-2">
                      <span className="flex-1 text-muted">Показывать входящий звонок, даже когда вкладка CRM свёрнута.</span>
                      <button type="button" onClick={askNotif} className={buttonClass("secondary", "sm", "shrink-0")}>
                        Включить
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </form>
          )}
        </section>
      ) : null}
    </>
  );
}

/** Внутренний номер у сотрудника есть, а SIP-линию для него ещё не добавили: кнопка остаётся, но объясняет, что сделать. */
function NoLine({ ext, open, onToggle }: { ext: string; open: boolean; onToggle: () => void }) {
  return (
    <>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-label="Телефон не подключён"
        className="fixed bottom-20 right-4 z-40 inline-flex size-14 items-center justify-center rounded-pill border border-rule bg-raised text-muted shadow-lg lg:bottom-6 lg:right-6"
      >
        <Icon name="phone" className="size-6" />
        <span className="absolute right-1 top-1 size-3 rounded-pill border-2 border-canvas bg-warning" />
      </button>
      {open ? (
        <section
          aria-label="Телефон"
          className="fixed inset-x-2 bottom-36 z-40 rounded-xl border border-rule bg-raised p-4 text-sm shadow-xl sm:inset-x-auto sm:right-4 sm:w-[300px] lg:bottom-24 lg:right-6"
        >
          <div className="font-semibold">Звонилка не подключена</div>
          <p className="mt-1 text-muted">
            Для вашего внутреннего номера {ext} ещё не добавлен SIP-номер. Попросите руководителя добавить его: Управление → Телефония → «Номера для звонков
            из CRM».
          </p>
        </section>
      ) : null}
    </>
  );
}
