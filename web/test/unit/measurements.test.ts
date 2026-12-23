import { expect, test } from "bun:test";

import { committedChecks, share, strategiesAt } from "../../lib/measurements";

test("every strategy has a read count and a time for both filters", () => {
  for (const anisotropy of [1, 16] as const) {
    const rows = strategiesAt(anisotropy);
    expect(rows).toHaveLength(11);
    expect(rows.every(({ reads, milliseconds }) => reads >= 0 && milliseconds > 0)).toBe(true);
  }
});

test("a share is only 100% when nothing differs", () => {
  expect(share(262_144, 262_144)).toBe("100%");
  expect(share(262_143, 262_144)).toBe("99.9%");
  for (const { result } of committedChecks) {
    expect(share(result.pcg3d_bit_identical, result.points)).toBe("100%");
  }
});
