/**
 * The stop nearest to a value. A value past the last stop sits on the last stop. An exact match wins first, so
 * Infinity (the "No limit" stop) is found: Infinity minus Infinity is NaN and would never compare as nearer.
 */
export function nearestStop(stops: readonly number[], value: number): number {
  const exact = stops.indexOf(value);
  if (exact >= 0) return exact;
  let best = 0;
  for (let i = 1; i < stops.length; i++) {
    if (Math.abs(stops[i] - value) < Math.abs(stops[best] - value)) best = i;
  }
  return best;
}
