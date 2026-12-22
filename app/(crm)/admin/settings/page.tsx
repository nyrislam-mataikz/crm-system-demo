import type { Metadata } from "next";
import { requireRole } from "@/lib/server/auth";
import { getSettings } from "@/lib/server/dal/settings";
import { siteWebhookToken, siteWebhookUrl } from "@/lib/server/env";
import { SettingsForm } from "./settings-form";
import { SiteWebhookCard } from "./site-webhook";

export const metadata: Metadata = { title: "Настройки" };

export default async function SettingsPage() {
  const user = await requireRole("admin");
  const settings = await getSettings(user);
  const token = siteWebhookToken();
  // секрет на экран — только по кнопке «Показать полностью» (с записью в журнал)
  const masked = token ? siteWebhookUrl("••••••••") : null;
  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-5">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Управление</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Настройки компании</h1>
      </div>
      <SettingsForm settings={settings} />
      <div className="mt-4">
        <SiteWebhookCard masked={masked} />
      </div>
    </div>
  );
}
