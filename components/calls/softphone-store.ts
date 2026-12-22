"use client";

import { useSyncExternalStore } from "react";

// Общее состояние звонилки для остальных частей CRM: кнопка «Позвонить» звонит прямо из браузера, когда звонилка готова,
// иначе — как раньше, через обратный звонок Sipuni на телефон менеджера.

// inCall — в звонилке идёт звонок (звонит, вызов или разговор): карточка звонка тогда не показывается отдельно,
// всё в одном окне звонилки.
type State = { ready: boolean; dial: ((phone: string, dealId?: string | null) => void) | null; inCall: boolean };

const INITIAL: State = { ready: false, dial: null, inCall: false };
let state: State = INITIAL;
const listeners = new Set<() => void>();

export function setSoftphone(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function useSoftphone(): State {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    // сервер и первая отрисовка в браузере — всегда «не готова», иначе кнопки разошлись бы при гидратации
    () => INITIAL,
  );
}
