"use server";

import { cookies } from "next/headers";
import { z } from "zod";

const themeSchema = z.enum(["light", "dark"]);

/** Тема — личная настройка этого браузера; данных не касается, поэтому без проверки роли. */
export async function setThemeAction(theme: unknown): Promise<void> {
  const parsed = themeSchema.safeParse(theme);
  if (!parsed.success) return;
  (await cookies()).set("theme", parsed.data, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
}

const COOKIE = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 365 };

/** Свёрнутое боковое меню — тоже личная настройка браузера; сервер рисует меню сразу в нужном виде. */
export async function setSidebarAction(collapsed: unknown): Promise<void> {
  if (typeof collapsed !== "boolean") return;
  (await cookies()).set("sidebar", collapsed ? "collapsed" : "expanded", COOKIE);
}

/** «Даты задач» на доске сделок — личная настройка вида в этом браузере (сроки задач не на сегодня — текстом, а не пустым кружком). */
export async function setTaskDatesAction(show: unknown): Promise<void> {
  if (typeof show !== "boolean") return;
  (await cookies()).set("task_dates", show ? "on" : "off", COOKIE);
}
