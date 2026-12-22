import { cn } from "@/lib/cn";

/** Серый «скелет» на время загрузки: страница отвечает на клик сразу, данные подтягиваются следом. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("animate-pulse rounded-md bg-sunken", className)} />;
}
