import Link from "next/link";
import { buttonClass } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="flex min-h-[60dvh] items-center justify-center px-4">
      <div className="max-w-sm text-center">
        <h1 className="font-display text-xl font-semibold tracking-display">Не найдено</h1>
        <p className="mt-2 text-sm text-muted">Страницы нет или у вас нет к ней доступа.</p>
        <Link href="/" className={buttonClass("secondary", "md", "mt-5")}>
          На главную
        </Link>
      </div>
    </main>
  );
}
