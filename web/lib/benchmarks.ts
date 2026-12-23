import reads from "../../.performance/results.json";
import cellSizes from "../../docs/experiments/non-repetitive-generation/results/cellsize.json";
import lavapipe from "../../docs/experiments/non-repetitive-generation/results/consistency-lavapipe.json";
import nvidia from "../../docs/experiments/non-repetitive-generation/results/consistency-rtx3060ti-vulkan.json";
import timings from "../../docs/experiments/non-repetitive-generation/results/sampling-cost-rtx3060ti.json";
import textures from "../../docs/experiments/non-repetitive-generation/results/texture-metrics.json";
import type { Consistency } from "./consistency";

/** The committed results, read when the site is built. The page only gets what it shows. */

const committedChecks: { label: string; result: Consistency }[] = [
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
] as const;

export type Filter = "simple" | "sharp";
export type Strategy = { name: string; reads: number } & Record<Filter, number>;

const milliseconds = (variant: number, anisotropy: number) =>
  timings.results.find((row) => row.variant === variant && row.anisotropy === anisotropy)!
    .median_ms;

const costs: Strategy[] = strategies.map((name, variant) => ({
  name,
  reads: reads.find((row) => row.variant === variant)!.texture_reads,
  simple: milliseconds(variant, 1),
  sharp: milliseconds(variant, 16),
}));

/** `repeat` is the likeness to the most similar shifted copy, `copies` a percentage. */
export type Repetition = { name: string; repeat: number; copies: number };

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/** The measured samplers, named like the strategies that use them. */
const samplers: { id: string; name: string }[] = [
  { id: "tile", name: strategies[0] },
  { id: "tile+macro", name: strategies[1] },
  { id: "iq-2tap", name: strategies[3] },
  { id: "hex-linear", name: strategies[4] },
  { id: "hex-mikkelsen", name: strategies[5] },
  { id: "hex-hpb", name: strategies[7] },
  { id: "ground-truth", name: "Rock that never repeats" },
];

/** The generated rock is the material that also exists without any repetition. */
const repetition: Repetition[] = samplers.map(({ id, name }) => {
  const rows = textures.filter((row) => row.material === "synthetic.rock" && row.sampler === id);
  return {
    name,
    repeat: mean(rows.map((row) => row.acf_peak)),
    copies: mean(rows.map((row) => row.dup_rate)) * 100,
  };
});

export type HexagonSize = { size: number } & Record<
  "weightedError" | "contrastError" | "weightedCopies" | "contrastCopies",
  number
>;

function atSize(sampler: string, size: number, measure: "psd" | "dup") {
  const rows = cellSizes.rows.filter((row) => row.sampler === sampler && row.cell === size);
  return mean(rows.map((row) => row[measure]));
}

const hexagonSizes: HexagonSize[] = [0.25, 0.5, 1, 2].map((size) => ({
  size,
  weightedError: atSize("hex-mikkelsen", size, "psd"),
  contrastError: atSize("hex-hpb", size, "psd"),
  weightedCopies: atSize("hex-mikkelsen", size, "dup") * 100,
  contrastCopies: atSize("hex-hpb", size, "dup") * 100,
}));

export const committed = { checks: committedChecks, costs, repetition, hexagonSizes };
export type Committed = typeof committed;
