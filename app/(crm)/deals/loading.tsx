import { Skeleton } from "@/components/ui/skeleton";

/** Доска сделок грузится — сразу видны колонки, карточки появляются следом. */
export default function Loading() {
  return (
    <div role="status" aria-label="Загрузка сделок">
      <Skeleton className="mb-2 h-3 w-20" />
      <Skeleton className="mb-4 h-8 w-40" />
      <Skeleton className="mb-4 h-9 w-[28rem] max-w-full rounded-pill" />
      <div className="flex gap-3 overflow-hidden">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="w-72 shrink-0 space-y-2 rounded-lg bg-sunken p-2">
            <Skeleton className="h-5 w-32 bg-rule" />
            {Array.from({ length: 4 }, (_, j) => (
              <Skeleton key={j} className="h-24 bg-raised" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
