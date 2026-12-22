"use client";

import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";

// Карточка сделки: слева — данные и действия, справа — переписка. Кнопкой «Развернуть чат» переписка занимает
// 60% ширины экрана; выбор запоминается в этом браузере. Развёрнутый чат закреплён по высоте экрана и листается
// сам по себе, а шапка, блоки и история сделки уходят в левую колонку — страница не растягивается из-за чата.

const KEY = "demo.dealChatWide";
/** как `lg:` в Tailwind: на телефоне и планшете колонка одна — разворачивать нечего */
const LG = "(min-width: 64rem)";
const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  const mq = window.matchMedia(LG);
  mq.addEventListener("change", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
    mq.removeEventListener("change", cb);
  };
}

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1" && window.matchMedia(LG).matches;
  } catch {
    return false;
  }
}

function write(wide: boolean) {
  try {
    window.localStorage.setItem(KEY, wide ? "1" : "0");
  } catch {
    // приватный режим: просто не запоминаем
  }
  listeners.forEach((l) => l());
}

const WideContext = createContext<{ wide: boolean; setWide: (v: boolean) => void }>({ wide: false, setWide: () => undefined });

export function useChatWide() {
  return useContext(WideContext);
}

export function DealLayout({ header, main, chat, side }: { header: ReactNode; main: ReactNode; chat: ReactNode; side: ReactNode }) {
  // без чата (не подключён WhatsApp) разворачивать нечего
  const wide = useSyncExternalStore(subscribe, read, () => false) && Boolean(chat);
  return (
    <WideContext.Provider value={{ wide, setWide: write }}>
      {wide ? (
        <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-4">
          <div className="min-w-0">
            {header}
            <div className="space-y-4">
              {main}
              {side}
            </div>
          </div>
          <div className="sticky top-6 h-[calc(100dvh-3rem)] min-h-[480px] min-w-0">{chat}</div>
        </div>
      ) : (
        <div className="mx-auto max-w-6xl">
          {header}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0 space-y-4">{main}</div>
            <div className="min-w-0 space-y-4">
              {chat}
              {side}
            </div>
          </div>
        </div>
      )}
    </WideContext.Provider>
  );
}
