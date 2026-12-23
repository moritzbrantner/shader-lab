import reads from "../../.performance/results.json";
import lavapipe from "../../docs/experiments/non-repetitive-generation/results/consistency-lavapipe.json";
import nvidia from "../../docs/experiments/non-repetitive-generation/results/consistency-rtx3060ti-vulkan.json";
import timings from "../../docs/experiments/non-repetitive-generation/results/sampling-cost-rtx3060ti.json";
import type { Consistency } from "./consistency";

export const committedChecks: { label: string; result: Consistency }[] = [
  { label: "RTX 3060 Ti", result: nvidia },
  { label: "Mesa on a CPU", result: lavapipe },
];

/** Plain names for the shader's `VARIANT` values, in order. */
const strategies = [
  "Repeat the tile",
  "Repeat, tinted with computed noise",
  "Repeat, tinted with a noise texture",
  "Two shifted copies",
  "Hexagons, plain blend",
  "Hexagons, weighted by brightness",
  "Hexagons, skipping faint copies",
  "Hexagons, keeping the contrast",
  "Three directions",
  "Three directions with hexagons",
  "Computed stone, no texture",
];

export type Anisotropy = 1 | 16;
export type Strategy = { name: string; reads: number; milliseconds: number };

export function strategiesAt(anisotropy: Anisotropy): Strategy[] {
  return strategies.map((name, variant) => ({
    name,
    reads: reads.find((row) => row.variant === variant)!.texture_reads,
    milliseconds: timings.results.find(
      (row) => row.variant === variant && row.anisotropy === anisotropy,
    )!.median_ms,
  }));
}

export const share = (part: number, whole: number) => {
  const percent = (part / whole) * 100;
  return percent === 100 ? "100%" : `${Math.min(percent, 99.9).toFixed(1)}%`;
};
