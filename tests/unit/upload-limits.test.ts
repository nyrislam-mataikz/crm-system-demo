import { describe, expect, it } from "vitest";
import { OUTBOUND_FILE_MAX_BYTES } from "@/lib/chat/limits";
import { DEAL_FILE_MAX_BYTES } from "@/lib/domain/deal-files";
import nextConfig, { UPLOAD_BODY_MAX } from "@/next.config";

// proxy.ts видит каждый запрос /api: если его лимит меньше лимита маршрута, тело обрезается и загрузка падает
// с «Failed to parse body as FormData» (так было 18.11 с файлом сделки больше 10 МБ)
describe("лимит тела запроса в proxy", () => {
  it("включён в next.config", () => {
    expect(nextConfig.experimental?.proxyClientMaxBodySize).toBe(UPLOAD_BODY_MAX);
  });
  it("не меньше самого большого файла с запасом на поля формы", () => {
    // маршруты файлов сделки и замера принимают файл + до 128 КБ служебных полей
    expect(UPLOAD_BODY_MAX).toBeGreaterThanOrEqual(DEAL_FILE_MAX_BYTES + 128 * 1024);
    expect(UPLOAD_BODY_MAX).toBeGreaterThanOrEqual(OUTBOUND_FILE_MAX_BYTES + 128 * 1024);
  });
  it("не больше, чем пропускает nginx (21 МБ)", () => {
    expect(UPLOAD_BODY_MAX).toBeLessThanOrEqual(21 * 1024 * 1024);
  });
});
