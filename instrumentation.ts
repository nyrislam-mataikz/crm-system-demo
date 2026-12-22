// Запуск сервера CRM: фоновая подстраховка очереди ответов ИИ-помощника — раз в 20 секунд процесс сам вызывает
// свой крон-маршрут (с секретом CRON_SECRET, только на 127.0.0.1). Основной запуск ответов — таймер при новом
// сообщении; этот опрос подхватывает задачи после перезапуска и повторы после сбоев.

export function register() {
  // только боевой сервер: в разработке порт другой (на 3000 у разработчика может быть чужое приложение)
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "production") return;
  const secret = process.env.CRON_SECRET ?? "";
  const port = process.env.PORT ?? "3000";
  if (secret.length < 32 || !/^\d{2,5}$/.test(port)) return;
  const g = globalThis as { __demoAiSweep?: ReturnType<typeof setInterval> };
  if (g.__demoAiSweep) return;
  g.__demoAiSweep = setInterval(() => {
    void fetch(`http://127.0.0.1:${port}/api/cron/ai-replies`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(110_000),
    }).catch(() => undefined);
  }, 20_000);
  g.__demoAiSweep.unref?.();
}
