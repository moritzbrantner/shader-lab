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
  SectionGrid,
  Surface,
  SurfaceContent,
  SurfaceDescription,
  SurfaceHeader,
  SurfaceTitle,
} from "@moritzbrantner/ui/shell";
import { Suspense, useEffect, useRef, useState } from "react";

import { type Query, useQuery } from "../lib/query";
import { type Outcome, type Report, compareUploads } from "../lib/unaligned";
import { describeAdapter, formatNumber, messageOf, requestAdapter } from "../lib/webgpu";

const limits = [
  ["Bind groups", "maxBindGroups"],
  ["Bindings per group", "maxBindingsPerBindGroup"],
  ["Widest 2D texture", "maxTextureDimension2D"],
  ["Uniform buffer bytes", "maxUniformBufferBindingSize"],
  ["Storage buffer bytes", "maxStorageBufferBindingSize"],
  ["Vertex buffers", "maxVertexBuffers"],
  ["Vertex attributes", "maxVertexAttributes"],
  ["Compute group width", "maxComputeWorkgroupSizeX"],
  ["Compute calls per group", "maxComputeInvocationsPerWorkgroup"],
] as const;

type Gpu = { name: string; format: string; limits: Report[]; features: string[] };

export function GpuReport() {
  const [gpu, setGpu] = useState<Gpu>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    requestAdapter().then(
      (adapter) =>
        setGpu({
          name: describeAdapter(adapter),
          format: navigator.gpu.getPreferredCanvasFormat(),
          limits: limits.map(([label, key]) => ({
            label,
            value: formatNumber(adapter.limits[key]),
          })),
          features: [...adapter.features].toSorted(),
        }),
      (cause: unknown) => setError(messageOf(cause)),
    );
  }, []);
  return (
    <PageContent>
      <PageHeader>
        <div>
          <PageTitle>What your GPU offers</PageTitle>
          <PageDescription>
            {error ??
              (gpu ? `${gpu.name}. Canvas format ${gpu.format}.` : "Asking the browser for a GPU")}
          </PageDescription>
        </div>
      </PageHeader>
      <SectionGrid columns="two">
        <Surface aria-label="Limits" className="grid content-start gap-4">
          <SurfaceHeader>
            <SurfaceTitle>Limits</SurfaceTitle>
            <SurfaceDescription>
              The most a page may ask for here. A high limit does not mean it is fast.
            </SurfaceDescription>
          </SurfaceHeader>
          <SurfaceContent>
            <ReportTable
              head={["Limit", "Value"]}
              rows={
                gpu?.limits ??
                limits.map(([label]) => ({ label, value: error ? "unknown" : "waiting" }))
              }
            />
          </SurfaceContent>
        </Surface>
        <Surface aria-label="Optional features" className="grid content-start gap-4">
          <SurfaceHeader>
            <SurfaceTitle>Optional features</SurfaceTitle>
            <SurfaceDescription>A page must ask for each one before using it.</SurfaceDescription>
          </SurfaceHeader>
          <SurfaceContent>
            {gpu?.features.length ? (
              <ul className="flex flex-wrap gap-2 font-mono text-xs">
                {gpu.features.map((feature) => (
                  <li key={feature} className="rounded-md bg-muted px-2 py-1 break-all">
                    {feature}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                {gpu ? "None reported" : error ? "Unknown" : "Waiting"}
              </p>
            )}
          </SurfaceContent>
        </Surface>
      </SectionGrid>
      <Suspense>
        <LinkedUploads />
      </Suspense>
    </PageContent>
  );
}

function LinkedUploads() {
  const [query, setQuery] = useQuery();
  const off = query.get("unaligned") === "off";
  // A new key restarts the experiment with empty canvases.
  return <Uploads key={String(off)} off={off} show={setQuery} />;
}

/** `?unaligned=off` leaves the optional feature unrequested. */
function Uploads({ off, show }: { off: boolean; show(query: Query, mode: "push"): void }) {
  const figures = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<Report[]>([]);
  const [outcome, setOutcome] = useState<Outcome>();
  useEffect(() => {
    let live = true;
    const [unaligned, control, unalignedEdge, controlEdge] =
      figures.current!.querySelectorAll("canvas");
    const found: Report[] = [];
    const finish = (next: Outcome) => {
      if (!live) return;
      setRows([...found]);
      setOutcome(next);
    };
    compareUploads(
      {
        unaligned: unaligned!,
        control: control!,
        unalignedEdge: unalignedEdge!,
        controlEdge: controlEdge!,
      },
      off,
      (row) => found.push(row),
      finish,
    ).catch((error: unknown) =>
      finish({ state: "error", title: "The comparison stopped", detail: messageOf(error) }),
    );
    return () => {
      live = false;
    };
  }, [off]);

  return (
    <Surface aria-label="Texture size" className="grid gap-4">
      <SurfaceHeader>
        <SurfaceTitle>Must a compressed texture be a multiple of four?</SurfaceTitle>
        <SurfaceDescription>
          BC7 stores 4 × 4 blocks, and this texture is 251 × 189. It is uploaded once at its true
          size, which needs an optional feature, and once padded to 252 × 192 and cropped.
        </SurfaceDescription>
      </SurfaceHeader>
      <SurfaceContent className="grid gap-4">
        <div role="group" aria-label="Optional feature" className="flex flex-wrap gap-2">
          {[false, true].map((value) => (
            <Button
              key={String(value)}
              variant={value === off ? "default" : "outline"}
              aria-pressed={value === off}
              onClick={() => show({ unaligned: value ? "off" : undefined }, "push")}
            >
              {value ? "Without the feature" : "With the feature"}
            </Button>
          ))}
        </div>
        <p role="status">
          <strong>{outcome?.title ?? "Uploading"}</strong> {outcome?.detail}
        </p>
        <div ref={figures} className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {["True size", "Padded", "True size, corner", "Padded, corner"].map((label, index) => (
            <figure key={label} className="grid content-start gap-2 text-sm">
              <canvas
                width={index < 2 ? 251 : 96}
                height={index < 2 ? 189 : 96}
                aria-label={label}
                className="aspect-4/3 w-full rounded-md bg-muted object-contain [image-rendering:pixelated]"
              />
              <figcaption>{label}</figcaption>
            </figure>
          ))}
        </div>
        {rows.length > 0 ? <ReportTable head={["Measurement", "Result"]} rows={rows} /> : null}
        <a
          className="text-sm underline"
          href="https://github.com/moritzbrantner/shader-lab/blob/main/docs/experiments/unaligned-compressed-textures.md"
        >
          Read the experiment notes
        </a>
      </SurfaceContent>
    </Surface>
  );
}

function ReportTable({ head, rows }: { head: [string, string]; rows: Report[] }) {
  return (
    <Table className="table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead className="w-2/5">{head[0]}</TableHead>
          <TableHead>{head[1]}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ label, value }) => (
          <TableRow key={label}>
            <TableCell className="whitespace-normal">{label}</TableCell>
            <TableCell className="break-words whitespace-normal tabular-nums">{value}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
