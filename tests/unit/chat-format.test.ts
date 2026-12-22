import { describe, expect, it } from "vitest";
import { dayLabel, displayName, fileSize, initials, linkify, shortWhen, waitingLabel } from "@/components/inbox/format";

describe("подписи переписки", () => {
  const now = new Date("2026-10-21T12:00:00Z"); // 17:00 по Алматы

  it("день сообщения — по Алматы", () => {
    expect(dayLabel("2026-10-21T00:30:00Z", now)).toBe("Сегодня"); // 05:30 по Алматы
    expect(dayLabel("2026-10-20T19:30:00Z", now)).toBe("Сегодня"); // 00:30 по Алматы 21.10
    expect(dayLabel("2026-10-20T18:30:00Z", now)).toBe("Вчера"); // 23:30 по Алматы 20.10
    expect(dayLabel("2026-10-20T10:00:00Z", now)).toBe("Вчера");
    expect(dayLabel("2026-10-15T10:00:00Z", now)).toBe("15.10.2026");
  });

  it("время в списке чатов", () => {
    expect(shortWhen("2026-10-21T06:05:00Z", now)).toBe("11:05");
    expect(shortWhen("2026-10-20T06:05:00Z", now)).toBe("вчера");
    expect(shortWhen("2026-10-01T06:05:00Z", now)).toBe("01.10");
  });

  it("сколько ждёт клиент", () => {
    expect(waitingLabel("2026-10-21T11:59:40Z", now.getTime())).toBe("ждёт меньше минуты");
    expect(waitingLabel("2026-10-21T11:48:00Z", now.getTime())).toBe("ждёт 12 мин");
    expect(waitingLabel("2026-10-21T09:00:00Z", now.getTime())).toBe("ждёт 3 ч");
    expect(waitingLabel("2026-10-18T12:00:00Z", now.getTime())).toBe("ждёт 3 дн");
  });

  it("имя клиента: из карточки, из мессенджера, телефон, никнейм", () => {
    const base = { contactName: "", messengerName: null, contactPhone: null, contactUsername: null };
    expect(displayName({ ...base, contactName: "Айгерим" })).toBe("Айгерим");
    expect(displayName({ ...base, messengerName: "Aigerim" })).toBe("Aigerim");
    expect(displayName({ ...base, contactPhone: "+77011234567" })).toBe("+7 701 123 45 67");
    expect(displayName({ ...base, contactUsername: "door_lover" })).toBe("@door_lover");
    expect(displayName(base)).toBe("Клиент");
    expect(initials("Сауле Ахметова")).toBe("СА");
    expect(initials("+7 701")).toBe("•");
  });

  it("ссылки в тексте — только http(s), без хвостовой пунктуации", () => {
    expect(linkify("Сайт: https://demo-crm.example/catalog. Ждём!")).toEqual([
      { kind: "text", value: "Сайт: " },
      { kind: "link", value: "https://demo-crm.example/catalog" },
      { kind: "text", value: ". Ждём!" },
    ]);
    expect(linkify("javascript:alert(1)")).toEqual([{ kind: "text", value: "javascript:alert(1)" }]);
  });

  it("размер файла", () => {
    expect(fileSize(2048)).toBe("2 КБ");
    expect(fileSize(3.5 * 1024 * 1024)).toBe("3,5 МБ");
    expect(fileSize(null)).toBe("");
  });
});
