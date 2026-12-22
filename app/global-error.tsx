"use client";

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  return (
    <html lang="ru">
      <body style={{ fontFamily: "system-ui, sans-serif", padding: 32, textAlign: "center" }}>
        <h1 style={{ fontSize: 20 }}>Что-то пошло не так</h1>
        <p style={{ color: "#56565b" }}>Обновите страницу. Если ошибка повторяется — сообщите код руководителю.</p>
        {error.digest ? <p style={{ fontFamily: "monospace", fontSize: 12, color: "#67676d" }}>Код: {error.digest}</p> : null}
      </body>
    </html>
  );
}
