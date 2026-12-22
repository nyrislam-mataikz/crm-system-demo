"use client";

import { Button } from "@/components/ui/button";

// Пользователю — общий текст и код для обращения; подробности остаются в серверном логе.
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="flex min-h-[60dvh] items-center justify-center px-4">
      <div className="max-w-sm text-center">
        <h1 className="font-display text-xl font-semibold tracking-display">Что-то пошло не так</h1>
        <p className="mt-2 text-sm text-muted">Попробуйте ещё раз. Если ошибка повторяется — сообщите код руководителю.</p>
        {error.digest ? <p className="mt-2 font-mono text-xs text-subtle">Код: {error.digest}</p> : null}
        <Button className="mt-5" onClick={reset}>
          Повторить
        </Button>
      </div>
    </main>
  );
}
