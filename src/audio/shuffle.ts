/** Return a shuffled copy using the Fisher–Yates algorithm. */
export function fisherYates<T>(
  values: readonly T[],
  random: () => number = Math.random,
): T[] {
  const result = [...values];

  for (let index = result.length - 1; index > 0; index -= 1) {
    const randomValue = random();
    const normalized = Number.isFinite(randomValue)
      ? Math.min(0.999999999, Math.max(0, randomValue))
      : 0.5;
    const swapIndex = Math.floor(normalized * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex]!, result[index]!];
  }

  return result;
}

/**
 * Build the upcoming shuffle queue without putting the current track first.
 * The current track is intentionally excluded so a shuffle toggle or a
 * repeat-all cycle cannot immediately replay the same track.
 */
export function createShuffleQueue(
  trackCount: number,
  currentIndex: number,
  random: () => number = Math.random,
): number[] {
  const count = Math.max(0, Math.floor(trackCount));
  const indices = Array.from({ length: count }, (_, index) => index).filter(
    (index) => index !== currentIndex,
  );
  return fisherYates(indices, random);
}
