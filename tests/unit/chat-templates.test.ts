import { describe, expect, it } from "vitest";
import { addressName, fillTemplate } from "@/lib/chat/templates";

describe("скрипты: подстановка имени", () => {
  it("имя — первое слово; номер телефона — не имя", () => {
    expect(addressName("Айгерим Касымова")).toBe("Айгерим");
    expect(addressName("+7 701 123 45 67")).toBeNull();
    expect(addressName("")).toBeNull();
    expect(addressName(null)).toBeNull();
    expect(addressName("[тест] Клиент")).toBeNull();
    expect(addressName("😊 Мама")).toBeNull();
    expect(addressName("Анна-Мария,")).toBe("Анна-Мария");
  });
  it("{имя} заменяется на имя клиента", () => {
    expect(fillTemplate("Здравствуйте, {имя}! Наш адрес: Абая 1", "Айгерим К.")).toBe("Здравствуйте, Айгерим! Наш адрес: Абая 1");
    expect(fillTemplate("{Имя}, добрый день", "Ерлан")).toBe("Ерлан, добрый день");
  });
  it("имени нет — {имя} убирается аккуратно", () => {
    expect(fillTemplate("Здравствуйте, {имя}!", null)).toBe("Здравствуйте!");
    expect(fillTemplate("{имя}, добрый день", "+77011234567")).toBe("добрый день");
    expect(fillTemplate("Адрес:\nАбая 1", null)).toBe("Адрес:\nАбая 1");
  });
});
