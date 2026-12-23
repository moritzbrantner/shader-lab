"use client";

import { Button } from "@moritzbrantner/ui/components/stable/button";
import { Slider } from "@moritzbrantner/ui/components/stable/slider";
import { Textarea } from "@moritzbrantner/ui/components/stable/textarea";
import {
  PageContent,
  PageDescription,
  PageHeader,
  PageTitle,
  Surface,
  SurfaceContent,
} from "@moritzbrantner/ui/shell";
import { type PointerEvent, Suspense, useEffect, useRef, useState } from "react";

import type { Preset } from "../lib/presets";
import { type Query, useQuery } from "../lib/query";
import { type Diagnostic, type Frame, ShaderView } from "../lib/shader-view";
import { formatNumber, messageOf } from "../lib/webgpu";

type Status = { state: "working" | "ready" | "error"; text: string };
type Props = { presets: Preset[]; id?: string | null; show(query: Query, mode: "push"): void };

export function ShaderEditor({ presets }: { presets: Preset[] }) {
  return (
    <Suspense fallback={<EditorView presets={presets} show={() => {}} />}>
      <LinkedEditor presets={presets} />
    </Suspense>
  );
}

function LinkedEditor({ presets }: { presets: Preset[] }) {
  const [query, setQuery] = useQuery();
  return <EditorView presets={presets} id={query.get("preset")} show={setQuery} />;
}

/** `?preset=` picks the example. Edits stay in the page. */
function EditorView({ presets, id, show }: Props) {
  const preset = presets.find((entry) => entry.id === id) ?? presets[0]!;
  const [edit, setEdit] = useState<{ id: string; source: string }>();
  const source = edit?.id === preset.id ? edit.source : preset.source;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<ShaderView>();
  const [status, setStatus] = useState<Status>({ state: "working", text: "Connecting to the GPU" });
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [frame, setFrame] = useState<Frame>();
  const [speed, setSpeed] = useState(1);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    let live = true;
    let created: ShaderView | undefined;
    const fail = (text: string) => live && setStatus({ state: "error", text });
    ShaderView.create(canvas.current!, (next) => live && setFrame(next), fail).then(
      (next) => {
        if (!live) return next.destroy();
        created = next;
        setView(next);
      },
      (error: unknown) => fail(messageOf(error)),
    );
    return () => {
      live = false;
      created?.destroy();
    };
  }, []);

  const latest = useRef(0);
  const compile = async (code: string) => {
    if (!view) return;
    const run = ++latest.current;
    setStatus({ state: "working", text: "Compiling" });
    const result = await view.compile(code);
    if (run !== latest.current) return;
    setDiagnostics(result.diagnostics);
    setStatus(
      result.error
        ? { state: "error", text: `${result.error} The last working shader stays on screen.` }
        : { state: "ready", text: "Running" },
    );
  };
  useEffect(() => {
    void compile(preset.source);
    // Edits compile on request, so only another example or a new GPU connection counts here.
    // Following a link to this page can replace `preset` with an equal copy.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [view, preset.id]);
  useEffect(() => {
    if (view) Object.assign(view, { speed, paused });
  }, [view, speed, paused]);

  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!view) return;
    const box = event.currentTarget.getBoundingClientRect();
    const inside = (value: number) => Math.min(1, Math.max(0, value));
    view.pointer = [
      inside((event.clientX - box.left) / box.width),
      inside(1 - (event.clientY - box.top) / box.height),
    ];
  };

  return (
    <PageContent>
      <PageHeader>
        <div>
          <PageTitle>Edit a shader while it runs</PageTitle>
          <PageDescription>{preset.question}</PageDescription>
        </div>
      </PageHeader>
      <div role="group" aria-label="Example" className="flex flex-wrap gap-2">
        {presets.map((entry) => (
          <Button
            key={entry.id}
            variant={entry === preset ? "default" : "outline"}
            aria-pressed={entry === preset}
            onClick={() => {
              setEdit(undefined);
              show({ preset: entry === presets[0] ? undefined : entry.id }, "push");
              if (entry === preset) void compile(preset.source);
            }}
          >
            {entry.label}
          </Button>
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Surface aria-label="Result" className="grid content-start gap-4">
          <SurfaceContent className="grid gap-4">
            <canvas
              ref={canvas}
              aria-label="Shader output"
              className="aspect-video w-full touch-none rounded-md bg-black"
              onPointerMove={point}
              onPointerDown={point}
            />
            <div className="flex flex-wrap items-center gap-4">
              <Button
                variant="outline"
                aria-pressed={paused}
                disabled={!view}
                onClick={() => setPaused(!paused)}
              >
                {paused ? "Resume" : "Pause"}
              </Button>
              <span id="speed-label" className="text-sm">
                Speed {speed.toFixed(2)}
              </span>
              <Slider
                aria-labelledby="speed-label"
                className="min-w-32 flex-1"
                min={0}
                max={3}
                step={0.05}
                value={[speed]}
                onValueChange={([value = 1]) => setSpeed(value)}
              />
            </div>
            <dl className="grid gap-1 text-sm text-muted-foreground tabular-nums">
              <Fact label="Size">
                {frame && `${formatNumber(frame.width)} × ${formatNumber(frame.height)}`}
              </Fact>
              <Fact label="Script time per frame">
                {frame?.cpuMilliseconds !== undefined &&
                  `${frame.cpuMilliseconds.toFixed(2)} ms, without the GPU's own work`}
              </Fact>
              <Fact label="GPU">{view?.adapterName}</Fact>
            </dl>
          </SurfaceContent>
        </Surface>
        <Surface aria-label="Source" className="grid content-start gap-4">
          <SurfaceContent className="grid gap-4">
            <Textarea
              aria-label="WGSL source"
              className="field-sizing-fixed h-96 resize-y font-mono text-xs leading-relaxed whitespace-pre"
              spellCheck={false}
              autoComplete="off"
              value={source}
              onChange={(event) => setEdit({ id: preset.id, source: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  void compile(source);
                }
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={!view} onClick={() => void compile(source)}>
                Compile
              </Button>
              <Button
                variant="outline"
                disabled={!view}
                onClick={() => {
                  setEdit(undefined);
                  void compile(preset.source);
                }}
              >
                Reset
              </Button>
              <p
                role="status"
                data-state={status.state}
                className="text-sm data-[state=error]:text-destructive"
              >
                {status.text}
              </p>
            </div>
            {diagnostics.length > 0 ? (
              <ul aria-label="Compiler messages" className="grid gap-2 font-mono text-xs">
                {diagnostics.map((message, index) => (
                  <li key={index} className="break-words">
                    {message.line > 0 ? `Line ${message.line}, column ${message.column}: ` : ""}
                    {message.text}
                  </li>
                ))}
              </ul>
            ) : null}
          </SurfaceContent>
        </Surface>
      </div>
    </PageContent>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt>{label}:</dt>
      <dd className="text-foreground">{children || "waiting"}</dd>
    </div>
  );
}
