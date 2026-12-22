"use client";

import { useTransition } from "react";
import { setThemeAction } from "@/app/theme-actions";
import { cn } from "@/lib/cn";
import { Icon } from "./icons";

export function ThemeToggle({ className }: { className?: string }) {
  const [, startTransition] = useTransition();

  function toggle() {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next; // сразу, без ожидания сервера
    startTransition(() => setThemeAction(next));
  }

  return (
    <button
      type="button"
      onClick={toggle}
      className={cn("inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken hover:text-ink", className)}
      aria-label="Сменить тему"
      title="Сменить тему"
    >
      <Icon name="moon" className="size-[18px] dark:hidden" />
      <Icon name="sun" className="hidden size-[18px] dark:block" />
    </button>
  );
}
