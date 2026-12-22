import type { Metadata, Viewport } from "next";
import { Manrope, Montserrat } from "next/font/google";
import { cookies } from "next/headers";
import "./globals.css";

// cyrillic-ext — казахские буквы ә ғ қ ң ө ұ ү һ і в именах клиентов
const manrope = Manrope({ subsets: ["latin", "cyrillic", "cyrillic-ext"], variable: "--font-manrope", display: "swap" });
const montserrat = Montserrat({ subsets: ["latin", "cyrillic", "cyrillic-ext"], variable: "--font-montserrat", display: "swap" });

export const metadata: Metadata = {
  title: { default: "DEMO CRM", template: "%s · DEMO CRM" },
  description: "DEMO CRM: заявки из WhatsApp, сделки, замеры",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0e0e10" },
  ],
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // тему рендерит сервер из cookie — без мигания и без inline-скрипта
  const theme = (await cookies()).get("theme")?.value === "dark" ? "dark" : "light";
  return (
    <html lang="ru" data-theme={theme} className={`${manrope.variable} ${montserrat.variable} h-full antialiased`}>
      <body className="min-h-dvh bg-canvas font-sans text-ink">{children}</body>
    </html>
  );
}
