import "server-only";
import { createHmac } from "node:crypto";
import type { SessionUser } from "./auth";
import { myExtension } from "./dal/calls";
import { softphoneSecret, softphoneWsUrl } from "./env";
import { hasSipLine } from "./softphone-lines";

// Звонилка в CRM: браузер сотрудника подключается к нашему шлюзу (Asterisk) по WebSocket и звонит через Sipuni от имени
// своего внутреннего номера. Пароль браузера к шлюзу не хранится — он выводится из SOFTPHONE_SECRET и номера тем же
// способом, что в deploy/asterisk/render.mjs, и отдаётся только самому сотруднику после входа в CRM.

export type SoftphoneConfig =
  | { enabled: true; wsUrl: string; uri: string; password: string; ext: string; displayName: string }
  | { enabled: false; reason: "not_configured" | "no_extension" }
  /** у номера сотрудника нет SIP-линии в «Телефонии» — звонилка покажет подсказку, а не пропадёт молча */
  | { enabled: false; reason: "no_line"; ext: string };

export function webPassword(secret: string, ext: string): string {
  return createHmac("sha256", secret).update(`web-${ext}`).digest("base64url").slice(0, 32);
}

export async function softphoneConfig(user: SessionUser, requestId: string): Promise<SoftphoneConfig> {
  const secret = softphoneSecret();
  if (!secret) return { enabled: false, reason: "not_configured" };
  const ext = await myExtension(user, requestId);
  if (!ext || !/^\d{3,5}$/.test(ext)) return { enabled: false, reason: "no_extension" };
  if ((await hasSipLine(ext).catch(() => null)) === false) return { enabled: false, reason: "no_line", ext };
  const wsUrl = softphoneWsUrl();
  return { enabled: true, wsUrl, uri: `sip:web-${ext}@${new URL(wsUrl).hostname}`, password: webPassword(secret, ext), ext, displayName: user.fullName };
}
