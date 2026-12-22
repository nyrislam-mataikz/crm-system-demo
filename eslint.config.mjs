import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Supabase SDK — только на сервере. Браузер не получает ни ключей, ни клиента базы.
const supabaseOnlyOnServer = {
  files: ["**/*.{ts,tsx}"],
  ignores: ["lib/server/**", "scripts/**", "tests/**", "proxy.ts"],
  rules: {
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            group: ["@supabase/*"],
            message: "Supabase используется только в lib/server/** (данные идут через DAL и Server Actions).",
          },
        ],
      },
    ],
  },
};

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  supabaseOnlyOnServer,
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "supabase/**", "coverage/**", "wa-bridge/node_modules/**"]),
]);
