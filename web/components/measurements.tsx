"use client";

import { Button } from "@moritzbrantner/ui/components/stable/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@moritzbrantner/ui/components/stable/table";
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
import { Suspense, useEffect, useState } from "react";

import aerial from "../../docs/experiments/non-repetitive-generation/fig2-grass-aerial.jpg";
import { type Consistency, checkThisGpu } from "../lib/consistency";
import { type Anisotropy, committedChecks, share, strategiesAt } from "../lib/measurements";
import { type Query, useQuery } from "../lib/query";
import { messageOf } from "../lib/webgpu";

const repository = "https://github.com/moritzbrantner/shader-lab/blob/main";

export function Measurements({ shader }: { shader: string }) {
  return (
    <PageContent>
      <PageHeader>
        <div>
          <PageTitle>What shaders cost and where GPUs disagree</PageTitle>
          <PageDescription>
            One measurement runs on your GPU now. The others were recorded with the native programs
            in this repository.
          </PageDescription>
        </div>
      </PageHeader>
      <HashCheck shader={shader} />
      <Suspense fallback={<Costs anisotropy={1} show={() => {}} />}>
        <LinkedCosts />
      </Suspense>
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

function HashCheck({ shader }: { shader: string }) {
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

  const columns = [{ label: "Your GPU", result: own }, ...committedChecks];
  const functions = ["Gradient noise", "Five layers of noise", "Sine hash", "Nearest point"];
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
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Function</TableHead>
                {columns.map(({ label }) => (
                  <TableHead key={label} className="text-right">
                    {label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {["Integer hash", ...functions].map((name, row) => (
                <TableRow key={name} className="tabular-nums">
                  <TableCell>{name}</TableCell>
                  {columns.map(({ label, result }) => (
                    <TableCell key={label} className="text-right">
                      {result
                        ? share(
                            row === 0
                              ? result.pcg3d_bit_identical
                              : result.functions[row - 1]!.bit_identical,
                            result.points,
                          )
                        : error
                          ? "not run"
                          : "running"}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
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

function LinkedCosts() {
  const [query, setQuery] = useQuery();
  return <Costs anisotropy={query.get("filter") === "16" ? 16 : 1} show={setQuery} />;
}

/** `?filter=16` shows the timings with 16 times anisotropic filtering. */
function Costs(props: { anisotropy: Anisotropy; show(query: Query, mode: "push"): void }) {
  const rows = strategiesAt(props.anisotropy);
  const longest = Math.max(...rows.map((row) => row.milliseconds));
  return (
    <Surface aria-label="Cost of hiding repetition" className="grid gap-4">
      <SurfaceHeader>
        <SurfaceTitle>What does it cost to hide a repeating texture?</SurfaceTitle>
        <SurfaceDescription>
          GPU time for one full-screen ground at 1920 × 1080 on an RTX 3060 Ti. Texture reads are
          the most a pixel can need, counted from the shader itself.
        </SurfaceDescription>
      </SurfaceHeader>
      <SurfaceContent className="grid gap-4">
        <div role="group" aria-label="Texture filtering" className="flex flex-wrap gap-2">
          {([1, 16] as const).map((value) => (
            <Button
              key={value}
              variant={value === props.anisotropy ? "default" : "outline"}
              aria-pressed={value === props.anisotropy}
              onClick={() => props.show({ filter: value === 16 ? "16" : undefined }, "push")}
            >
              {value === 1 ? "Simple filtering" : "Sharp filtering at a distance"}
            </Button>
          ))}
        </div>
        <ul className="grid gap-3">
          {rows.map((row) => (
            <li
              key={row.name}
              className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[17rem_1fr] sm:items-center"
            >
              <span>
                {row.name}
                <span className="block text-muted-foreground">
                  {row.reads === 0 ? "no texture reads" : `up to ${row.reads} texture reads`}
                </span>
              </span>
              <span className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="h-4 rounded-r-sm bg-(--series-1)"
                  style={{ width: `calc((100% - 5rem) * ${row.milliseconds / longest})` }}
                />
                <span className="whitespace-nowrap tabular-nums">
                  {row.milliseconds.toFixed(2)} ms
                </span>
              </span>
            </li>
          ))}
        </ul>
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
