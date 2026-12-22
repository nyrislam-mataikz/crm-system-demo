/** Склейка классов без пустых значений. Конфликты классов решаются порядком: базовые → варианты → className. */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
