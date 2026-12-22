import type { NextConfig } from "next";
import { ERP_SECTION_REWRITES } from "./lib/domain/erp-routing";
import { SECTION_HEADER, SECTION_REWRITES } from "./lib/domain/wa-routing";

/**
 * Сколько тела запроса пропускает proxy.ts. По умолчанию Next берёт 10 МБ и молча обрезает остальное — загрузка файла
 * сделки или фото замера на 10–20 МБ падала с ошибкой (18.11). Самый большой разрешённый файл — 20 МБ
 * (DEAL_FILE_MAX_BYTES) + служебные поля формы. nginx пропускает 21 МБ. Тест сверяет с лимитами маршрутов.
 */
export const UPLOAD_BODY_MAX = 20 * 1024 * 1024 + 256 * 1024;

// HSTS — только когда приложение действительно работает по https (локальная боевая сборка по http не ломается).
const httpsApp = (process.env.APP_ORIGIN ?? "").startsWith("https://");

// Заголовки безопасности для всех ответов.
// CSP страниц выставляет proxy.ts (nonce на каждый запрос) — здесь её не дублируем,
// иначе два заголовка CSP пересекутся и nonce перестанет работать.
const securityHeaders = [
  ...(httpsApp ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "same-origin" },
  {
    key: "Permissions-Policy",
    // микрофон — только самому сайту: звонилка в CRM
    value: "camera=(), microphone=(self), geolocation=(), payment=(), usb=(), browsing-topics=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];

const nextConfig: NextConfig = {
  turbopack: {
    root: __dirname,
  },
  // самостоятельная сборка — чтобы переезд на VPS в РК не требовал переделок
  output: "standalone",
  // шрифты PDF коммерческого предложения читаются с диска — в самостоятельную сборку они сами не попадают
  outputFileTracingIncludes: { "/deals/[number]/kp/new": ["./lib/server/quotes/fonts/*.ttf", "./lib/server/quotes/assets/*"] },
  // pdfmake подключается как обычный пакет Node (не собирается в бандл): он читает свои файлы с диска, как в тестах
  serverExternalPackages: ["pdfmake"],
  // только для разработки: открыть локальную CRM с телефона по Wi-Fi (http://<IP компьютера>:3200). Без этого Next
  // не отдаёт телефону свои скрипты — страница приходит, а интерфейс (например, 3D-эскиз двери) не оживает.
  allowedDevOrigins: ["192.168.*.*", "erp.localhost", "wa.localhost"],
  // демо показывают с экрана: значок Next.js в углу (режим разработки) перекрывал профиль в меню
  devIndicators: false,
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: {
    // переходы между разделами (например, «Продажи» ↔ «Цех», назад к сделкам) 30 с берутся из памяти браузера;
    // после любого изменения (router.refresh / revalidatePath) данные обновляются сразу
    staleTimes: { dynamic: 30, static: 180 },
    proxyClientMaxBodySize: UPLOAD_BODY_MAX,
  },
  async rewrites() {
    // wa.demo-crm.example: «/» → раздел /wa; erp.demo-crm.example: «/kpi» → /erp/kpi. Заголовок ставит proxy.ts по настоящему
    // хосту (см. lib/domain/wa-routing.ts)
    return {
      beforeFiles: [...SECTION_REWRITES, ...ERP_SECTION_REWRITES].map((r) => ({ source: r.source, has: [{ type: "header" as const, key: SECTION_HEADER, value: r.section }], destination: r.destination })),
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        // API отвечает только данными: ничего не исполняется и не кэшируется
        source: "/api/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
    ];
  },
};

export default nextConfig;
