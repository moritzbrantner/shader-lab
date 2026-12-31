"use client";

import { ChartBars, ChartLines } from "@moritzbrantner/charts/plain";
import { Table, type TableColumnDef } from "@moritzbrantner/tables/table";
import { Button } from "@moritzbrantner/ui/components/stable/button";
import {
  PageContent,
  PageDescription,
  PageHeader,
  PageTitle,
  Surface,
  SurfaceContent,
  SurfaceDescription,
  SurfaceHeader,
  SurfaceTitle,
} from "@moritzbrantner/ui/shell";
import Image from "next/image";
import { type ReactNode, Suspense, useEffect, useState } from "react";

import aerial from "../../docs/experiments/non-repetitive-generation/fig2-grass-aerial.jpg";
import { type Consistency, checkThisGpu } from "../lib/consistency";
import type { Committed, Filter, HexagonSize, Repetition, Strategy } from "../lib/benchmarks";
import { milliseconds, share, twoDecimals, percent } from "../lib/format";
import { type Query, useQuery } from "../lib/query";
import { messageOf } from "../lib/webgpu";

const repository = "https://github.com/moritzbrantner/shader-lab/blob/main";

export function Benchmarks({ shader, committed }: { shader: string; committed: Committed }) {
  return (
    <PageContent>
      <PageHeader>
        <div>
          <PageTitle>What shaders cost and where GPUs disagree</PageTitle>
          <PageDescription>
            The first comparison runs on your GPU now. The others were recorded with the programs in
            this repository.
          </PageDescription>
        </div>
      </PageHeader>
      <HashCheck shader={shader} checks={committed.checks} />
      {/* The exported page is the fallback. Nothing keeps a choice there, so it cannot take one. */}
      <Suspense fallback={<Costs rows={committed.costs} filter="simple" show={undefined} />}>
        <LinkedCosts rows={committed.costs} />
      </Suspense>
      <RepetitionLeft rows={committed.repetition} />
      <HexagonSizes rows={committed.hexagonSizes} />
      <Surface className="grid gap-4">
        <SurfaceHeader>
          <SurfaceTitle>What the strategies are for</SurfaceTitle>
          <SurfaceDescription>
            The same grass from above. Repeating the tile leaves a visible grid, and hexagons remove
            it.
          </SurfaceDescription>
        </SurfaceHeader>
        <SurfaceContent className="grid gap-3">
          <Image
            src={aerial}
            className="h-auto w-full rounded-md"
            alt="Five renderings of a grass field from above. The tiled ones show a regular grid, the hexagon ones do not."
          />
          <a
            className="text-sm underline"
            href={`${repository}/docs/experiments/non-repetitive-generation.md`}
          >
            Read the full study
          </a>
        </SurfaceContent>
      </Surface>
    </PageContent>
  );
}

type Compared = { name: string; identical(result: Consistency): number };

const functions: Compared[] = [
  { name: "Integer hash", identical: (result) => result.pcg3d_bit_identical },
  ...["Gradient noise", "Five layers of noise", "Sine hash", "Nearest point"].map(
    (name, index) => ({
      name,
      identical: (result: Consistency) => result.functions[index]!.bit_identical,
    }),
  ),
];

function HashCheck({ shader, checks }: { shader: string; checks: Committed["checks"] }) {
  const [own, setOwn] = useState<Consistency>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    checkThisGpu(shader).then(
      (result) => live && setOwn(result),
      (cause: unknown) => live && setError(messageOf(cause)),
    );
    return () => {
      live = false;
    };
  }, [shader]);

  const columns: TableColumnDef<Compared>[] = [
    { id: "function", header: "Function", accessor: "name" },
    ...[{ label: "Your GPU", result: own }, ...checks].map(
      ({ label, result }): TableColumnDef<Compared> => ({
        id: label,
        header: label,
        align: "end",
        cellClassName: "whitespace-nowrap",
        accessor: ({ identical }) =>
          result ? share(identical(result), result.points) : error ? "not run" : "running",
      }),
    ),
  ];
  return (
    <Surface aria-label="Same result as the CPU" className="grid gap-4">
      <SurfaceHeader>
        <SurfaceTitle>Does a GPU compute the same numbers as the CPU?</SurfaceTitle>
        <SurfaceDescription>
          Share of 262,144 positions where every bit matches. Whole-number math always agrees.
          Decimal math may be rounded differently, so nothing shared between machines should depend
          on it.
        </SurfaceDescription>
      </SurfaceHeader>
      <SurfaceContent className="grid gap-3">
        <Table
          ariaLabel="Share of identical results"
          columns={columns}
          density="compact"
          rowKey="name"
          rows={functions}
        />
        <p role="status" className="text-sm text-muted-foreground">
          {error ?? (own ? `Your GPU: ${own.adapter}` : "Running on your GPU")}
        </p>
        <p className="flex flex-wrap gap-4 text-sm">
          <a className="underline" href={`${repository}/shaders/sampling-consistency.wgsl`}>
            Shader
          </a>
          <a className="underline" href={`${repository}/crates/noise-reference/src/lib.rs`}>
            CPU reference in Rust
          </a>
        </p>
      </SurfaceContent>
    </Surface>
  );
}

const filters: { id: Filter; label: string }[] = [
  { id: "simple", label: "Simple filtering" },
  { id: "sharp", label: "Sharp filtering at a distance" },
];

const costColumns: TableColumnDef<Strategy>[] = [
  { id: "name", header: "Strategy", accessor: "name", minWidth: 160 },
  { id: "reads", header: "Texture reads", accessor: "reads", align: "end" },
  ...filters.map(({ id, label }): TableColumnDef<Strategy> => ({
    id,
    header: label,
    accessor: (row) => milliseconds(row[id]),
    align: "end",
    cellClassName: "whitespace-nowrap",
  })),
];

function LinkedCosts({ rows }: { rows: Strategy[] }) {
  const [query, setQuery] = useQuery();
  const filter = query.get("filter") === "16" ? "sharp" : "simple";
  return <Costs rows={rows} filter={filter} show={setQuery} />;
}

/** `?filter=16` shows the timings with 16 times anisotropic filtering. */
function Costs(props: {
  rows: Strategy[];
  filter: Filter;
  /** Undefined while nothing could keep a choice: the buttons are then disabled. */
  show: ((query: Query, mode: "push") => void) | undefined;
}) {
  const { rows, filter, show } = props;
  return (
    <Surface aria-label="Cost of hiding repetition" className="grid gap-4">
      <SurfaceHeader>
        <SurfaceTitle>What does it cost to hide a repeating texture?</SurfaceTitle>
        <SurfaceDescription>
          GPU time for one full-screen ground at 1920 × 1080 on an RTX 3060 Ti. Texture reads are
          the most a pixel can need, counted from the shader itself.
        </SurfaceDescription>
      </SurfaceHeader>
      <SurfaceContent className="grid gap-6">
        <div role="group" aria-label="Texture filtering" className="flex flex-wrap gap-2">
          {filters.map(({ id, label }) => (
            <Button
              key={id}
              variant={id === filter ? "default" : "outline"}
              aria-pressed={id === filter}
              disabled={!show}
              onClick={show && (() => show({ filter: id === "sharp" ? "16" : undefined }, "push"))}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="grid gap-x-10 gap-y-6 lg:grid-cols-2">
          <Measured title="GPU time">
            {/* Both filters have the same scale, so switching compares them. */}
            <ChartBars
              ariaLabel="GPU time"
              bars={rows.map((row) => ({ id: row.name, label: row.name, value: row[filter] }))}
              formatValue={milliseconds}
              maximum={Math.max(...rows.flatMap((row) => [row.simple, row.sharp]))}
            />
          </Measured>
          <Measured title="Texture reads per pixel">
            <ChartBars
              ariaLabel="Texture reads per pixel"
              bars={rows.map((row) => ({ id: row.name, label: row.name, value: row.reads }))}
            />
          </Measured>
        </div>
        <Table
          ariaLabel="Cost of every strategy"
          columns={costColumns}
          density="compact"
          rowKey="name"
          rows={rows}
        />
        <p className="flex flex-wrap gap-4 text-sm">
          <a className="underline" href={`${repository}/shaders/sampling-cost.wgsl`}>
            Shader
          </a>
          <a className="underline" href={`${repository}/examples/sampling_cost.rs`}>
            Timing program
          </a>
          <a className="underline" href={`${repository}/examples/shader_costs.rs`}>
            Read counter
          </a>
        </p>
      </SurfaceContent>
    </Surface>
  );
}

function Measured({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid content-start gap-3">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </div>
  );
}

/** How much repetition each strategy leaves, next to a rock that has none. */
function RepetitionLeft({ rows }: { rows: Repetition[] }) {
  return (
    <Surface aria-label="Repetition that is left" className="grid gap-4">
      <SurfaceHeader>
        <SurfaceTitle>How much repetition is left?</SurfaceTitle>
        <SurfaceDescription>
          Computed from images of a generated rock, the same on any device. Averages over five
          random seeds.
        </SurfaceDescription>
      </SurfaceHeader>
      <SurfaceContent className="grid gap-x-10 gap-y-6 lg:grid-cols-2">
        <Measured title="Likeness to a shifted copy of itself">
          <ChartBars
            ariaLabel="Likeness to a shifted copy of itself"
            bars={rows.map(({ name, repeat }) => ({ id: name, label: name, value: repeat }))}
            formatValue={twoDecimals}
          />
        </Measured>
        <Measured title="Patches that appear a second time">
          <ChartBars
            ariaLabel="Patches that appear a second time"
            bars={rows.map(({ name, copies }) => ({ id: name, label: name, value: copies }))}
            formatValue={percent}
          />
        </Measured>
      </SurfaceContent>
    </Surface>
  );
}

const hexagonMeasures = [
  {
    title: "Difference from rock that never repeats",
    short: "Difference",
    unit: "Error in fine structure",
    weighted: "weightedError",
    contrast: "contrastError",
    format: twoDecimals,
  },
  {
    title: "Patches that appear a second time",
    short: "Copies",
    unit: "Percent",
    weighted: "weightedCopies",
    contrast: "contrastCopies",
    format: percent,
  },
] as const;

const hexagonColumns: TableColumnDef<HexagonSize>[] = [
  { id: "size", header: "Size in tiles", accessor: "size" },
  ...hexagonMeasures.flatMap(({ short, weighted, contrast, format }) =>
    [
      { id: weighted, label: "by brightness" },
      { id: contrast, label: "keeping contrast" },
    ].map(({ id, label }): TableColumnDef<HexagonSize> => ({
      id,
      header: `${short}, ${label}`,
      accessor: (row) => format(row[id as typeof weighted]),
      align: "end",
      cellClassName: "whitespace-nowrap",
    })),
  ),
];

function HexagonSizes({ rows }: { rows: HexagonSize[] }) {
  return (
    <Surface aria-label="Size of the hexagons" className="grid gap-4">
      <SurfaceHeader>
        <SurfaceTitle>How large should the hexagons be?</SurfaceTitle>
        <SurfaceDescription>
          Small ones cut the stones apart, large ones show the same stones again. One tile is a good
          size.
        </SurfaceDescription>
      </SurfaceHeader>
      <SurfaceContent className="grid gap-6">
        <div className="grid gap-x-10 gap-y-6 lg:grid-cols-2">
          {hexagonMeasures.map(({ title, unit, weighted, contrast, format }) => (
            <Measured key={title} title={title}>
              <ChartLines
                ariaLabel={`${title} by size of the hexagons. The table below has every value.`}
                formatValue={format}
                series={[
                  { id: weighted, label: "Weighted by brightness" },
                  { id: contrast, label: "Keeping the contrast" },
                ].map(({ id, label }) => ({
                  id,
                  label,
                  points: rows.map((row) => ({ x: row.size, y: row[id as typeof weighted] })),
                }))}
                xLabel="Size in tiles"
                xScale="even"
                yLabel={unit}
              />
            </Measured>
          ))}
        </div>
        <Table
          ariaLabel="Results by size of the hexagons"
          columns={hexagonColumns}
          density="compact"
          rowKey="size"
          rows={rows}
        />
      </SurfaceContent>
    </Surface>
  );
}
