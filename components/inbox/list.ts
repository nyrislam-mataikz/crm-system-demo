// Список чатов: обновление первой страницы без потери догруженных («Показать ещё») чатов.

type Row = { id: string; lastMessageAt: string };

/** a идёт в списке раньше b (новые сверху; при равном времени — по id, как сортирует сервер). */
function newer(a: Row, b: Row): boolean {
  const ta = Date.parse(a.lastMessageAt);
  const tb = Date.parse(b.lastMessageAt);
  if (ta !== tb) return ta > tb;
  if (a.lastMessageAt !== b.lastMessageAt) return a.lastMessageAt > b.lastMessageAt;
  return a.id > b.id;
}

/**
 * Свежая первая страница + ранее загруженные чаты, которые старше её последнего чата.
 * Если свежая страница — весь список (hasMore = false), хвост не нужен.
 */
export function mergeFirstPage<T extends Row>(prev: readonly T[], fresh: readonly T[], freshHasMore: boolean): T[] {
  if (!freshHasMore || fresh.length === 0) return [...fresh];
  const last = fresh[fresh.length - 1]!;
  const ids = new Set(fresh.map((t) => t.id));
  const tail = prev.filter((t) => !ids.has(t.id) && newer(last, t));
  return [...fresh, ...tail];
}
