import type { Opening } from "@/lib/domain/measurement-form";

/**
 * Открывание двери — вид сверху, как на строительных планах: стена с проёмом, полотно от петель и дуга хода.
 * Петли слева или справа; дуга вверх — «внутрь» (реверс), вниз — «наружу» (простое).
 */
export function OpeningIcon({ opening, className }: { opening: Opening; className?: string }) {
  const left = opening.startsWith("left");
  const inward = opening.endsWith("_in");
  const hx = left ? 18 : 46; // петли
  const fx = left ? 46 : 18; // притвор
  const wy = inward ? 46 : 18; // линия стены
  const ly = inward ? wy - 28 : wy + 28; // конец открытого полотна (ширина проёма 28)
  const sweep = left === inward ? 1 : 0;
  return (
    <svg viewBox="0 0 64 64" className={className} fill="none" stroke="currentColor" strokeLinecap="round" aria-hidden="true">
      <path d={`M3 ${wy}H18M46 ${wy}H61`} strokeWidth={4} />
      <path d={`M${hx} ${wy}V${ly}`} strokeWidth={3} />
      <path d={`M${hx} ${ly}A28 28 0 0 ${sweep} ${fx} ${wy}`} strokeWidth={1.5} strokeDasharray="3 3" />
      <circle cx={hx} cy={wy} r={3} fill="currentColor" stroke="none" />
    </svg>
  );
}
