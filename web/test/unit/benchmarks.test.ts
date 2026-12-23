import { expect, test } from "bun:test";

import { committed } from "../../lib/benchmarks";
import { share } from "../../lib/format";

test("every strategy has a read count and a time for both filters", () => {
  expect(committed.costs).toHaveLength(11);
  for (const { reads, simple, sharp } of committed.costs) {
    expect(reads).toBeGreaterThanOrEqual(0);
    expect(simple).toBeGreaterThan(0);
    expect(sharp).toBeGreaterThan(0);
  }
});

test("the repetition results have a measured value for every name", () => {
  for (const { repeat, copies } of committed.repetition) {
    for (const value of [repeat, copies / 100]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1 + 1e-9);
    }
  }
  // The study's own table: a repeated tile is a perfect copy of itself, rock is not.
  expect(committed.repetition[0]).toMatchObject({ copies: 100 });
  expect(committed.repetition.at(-1)!.repeat).toBeCloseTo(0.119, 3);
});

test("the hexagon sizes match the table of the study", () => {
  const rounded = committed.hexagonSizes.map((row) => [
    row.size,
    Number(row.contrastError.toFixed(3)),
    Number(row.weightedError.toFixed(3)),
    Number(row.contrastCopies.toFixed(1)),
    Number(row.weightedCopies.toFixed(1)),
  ]);
  expect(rounded).toEqual([
    [0.25, 0.46, 0.833, 0, 0],
    [0.5, 0.183, 0.405, 0, 0],
    [1, 0.137, 0.217, 0, 1.4],
    [2, 0.137, 0.212, 5.6, 27.8],
  ]);
});

test("a share is only 100% when nothing differs", () => {
  expect(share(262_144, 262_144)).toBe("100%");
  expect(share(262_143, 262_144)).toBe("99.9%");
  for (const { result } of committed.checks) {
    expect(share(result.pcg3d_bit_identical, result.points)).toBe("100%");
  }
});
