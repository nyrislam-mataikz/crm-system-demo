// Подписи звонков — одни и те же в ленте сделки, всплывающей карточке и аналитике.

export type CallLike = {
  direction: "in" | "out";
  status: "active" | "ended";
  result: "answered" | "missed" | "no_answer" | "busy" | "failed" | null;
  talkSeconds: number | null;
};

/** 75 → «1:15», 3725 → «1:02:05». */
export function formatDuration(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.floor(seconds ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export function callTitle(c: Pick<CallLike, "direction" | "result">): string {
  if (c.direction === "in") return c.result === "missed" ? "Пропущенный звонок" : "Входящий звонок";
  return "Исходящий звонок";
}

export function callOutcome(c: CallLike): string {
  if (c.status === "active") return "идёт сейчас";
  switch (c.result) {
    case "answered":
      return `разговор ${formatDuration(c.talkSeconds)}`;
    case "missed":
      return "никто не ответил";
    case "busy":
      return "занято";
    case "failed":
      return "не удалось соединить";
    default:
      return "не дозвонились";
  }
}

/** Неудачный звонок — подсветить. */
export function callFailed(c: Pick<CallLike, "result">): boolean {
  return c.result !== null && c.result !== "answered";
}

/** Итог звонка коротко, для журнала: «Разговор принят», «Пропущенный», «Не дозвонились». */
export function callResultShort(c: Pick<CallLike, "direction" | "result">): string {
  switch (c.result) {
    case "answered":
      return "Разговор принят";
    case "missed":
      return "Пропущенный";
    case "busy":
      return "Занято";
    case "failed":
      return "Не соединилось";
    case "no_answer":
      return "Не дозвонились";
    default:
      return "Идёт";
  }
}
