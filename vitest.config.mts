import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      // в тестах модуль-маркер не нужен: он только запрещает импорт в клиентский код
      "server-only": fileURLToPath(new URL("./tests/stubs/server-only.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // часовой пояс машины не должен влиять на бизнес-даты: всё считаем по Алматы явно
    env: { TZ: "UTC" },
  },
});
