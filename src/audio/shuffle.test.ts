import { describe, expect, test } from "bun:test";
import { createShuffleQueue, fisherYates } from "./shuffle";

describe("shuffle helpers", () => {
  test("uses Fisher-Yates instead of preserving sequential order", () => {
    const shuffled = fisherYates([0, 1, 2, 3, 4], () => 0);

    expect(shuffled).not.toEqual([0, 1, 2, 3, 4]);
    expect([...shuffled].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  });

  test("does not put the current track in the upcoming queue", () => {
    const queue = createShuffleQueue(5, 2, () => 0);

    expect(queue).not.toContain(2);
    expect([...queue].sort((a, b) => a - b)).toEqual([0, 1, 3, 4]);
  });

  test("handles empty and one-track playlists", () => {
    expect(createShuffleQueue(0, 0, () => 0)).toEqual([]);
    expect(createShuffleQueue(1, 0, () => 0)).toEqual([]);
  });
});
