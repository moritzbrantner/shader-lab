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
/** Why there is no picture. `lost` means that connecting again can help. */
type Failure = { text: string; lost: boolean };
type Props = {
  presets: Preset[];
  id?: string | null;
  /** Undefined while nothing could keep a choice or an edit: the page then takes neither. */
  show: ((query: Query, mode: "push") => void) | undefined;
};

export function ShaderEditor({ presets }: { presets: Preset[] }) {
  // The exported page is the fallback. Nothing keeps input there, so it gets no way to take any.
  return (
    <Suspense fallback={<EditorView presets={presets} show={undefined} />}>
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
  // Leaving an example drops its edit, also when the browser's Back button does it.
  if (edit && edit.id !== preset.id) setEdit(undefined);
  const source = edit?.id === preset.id ? edit.source : preset.source;
  const canvas = useRef<HTMLCanvasElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [view, setView] = useState<ShaderView>();
  const [connection, setConnection] = useState(0);
  const [failure, setFailure] = useState<Failure>();
  const [compiled, setCompiled] = useState<string>();
  const [status, setStatus] = useState<Status>({ state: "working", text: "Connecting to the GPU" });
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [frame, setFrame] = useState<Frame>();
  const [speed, setSpeed] = useState(1);
  const [paused, setPaused] = useState(false);
  const [calm, setCalm] = useState(false);

  useEffect(() => {
    let live = true;
    let created: ShaderView | undefined;
    let lost = false;
    const lose = () => {
      lost = true;
      created?.destroy();
      if (!live) return;
      setView(undefined);
      setFailure({ text: "The connection to the GPU was lost. Your code is still here.", lost });
    };
    ShaderView.create(canvas.current!, (next) => live && setFrame(next), lose).then(
      (next) => {
        if (!live || lost) return next.destroy();
        created = next;
        if (connection === 0 && matchMedia("(prefers-reduced-motion: reduce)").matches) {
          setPaused(true);
          setCalm(true);
        }
        setView(next);
      },
      (error: unknown) => live && setFailure({ text: messageOf(error), lost: false }),
    );
    return () => {
      live = false;
      created?.destroy();
    };
  }, [connection]);

  const latest = useRef(0);
  const compile = async (code: string) => {
    if (!view) return;
    const run = ++latest.current;
    setCompiled(code);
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
    void compile(source);
    // Edits compile on request, so only another example or a new GPU connection counts here.
    // Following a link to this page can replace `preset` with an equal copy.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [view, preset.id]);
  useEffect(() => {
    if (view) Object.assign(view, { speed, paused });
  }, [view, speed, paused]);

  const running: Status = failure
    ? { state: "error", text: "Not running" }
    : status.state === "ready" && edit && source !== compiled
      ? { state: "working", text: "Changed. Press Compile to see it." }
      : status.state === "ready" && paused
        ? { state: "ready", text: "Paused" }
        : status;

  const selectLine = (line: number) => {
    const field = editor.current!;
    const lines = source.split("\n");
    const start = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
    // Moves the field out from under the picture that stays in view on a phone.
    field.scrollIntoView({ block: "nearest" });
    field.focus({ preventScroll: true });
    field.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
    // Lines do not wrap, so each has the same height. Three lines above stay visible.
    field.scrollTop = (line - 4) * parseFloat(getComputedStyle(field).lineHeight);
    field.scrollLeft = 0;
  };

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
          <PageDescription>
            A shader is a small program that gives every pixel its color. Pick an example, change
            its code and press Compile.
          </PageDescription>
        </div>
      </PageHeader>
      <div role="group" aria-label="Example" className="flex flex-wrap gap-2">
        {presets.map((entry) => (
          <Button
            key={entry.id}
            variant={entry === preset ? "default" : "outline"}
            aria-pressed={entry === preset}
            disabled={!show}
            onClick={
              show &&
              (() => {
                setEdit(undefined);
                show({ preset: entry === presets[0] ? undefined : entry.id }, "push");
                if (entry === preset) void compile(preset.source);
              })
            }
          >
            {entry.label}
          </Button>
        ))}
      </div>
      <p className="text-sm">
        <strong>{preset.question}</strong> Try this: {preset.hint}
      </p>
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-2">
        {/* On a phone the picture stays in view while the code below it scrolls. */}
        <Surface
          aria-label="Result"
          className="grid content-start gap-4 max-lg:[@media(min-height:600px)]:sticky max-lg:[@media(min-height:600px)]:top-2 max-lg:[@media(min-height:600px)]:z-10"
        >
          <SurfaceContent className="grid gap-4">
            <div className="relative">
              {/* Sideways swipes reach the shader, up and down scrolls the page. */}
              <canvas
                ref={canvas}
                aria-label="Shader output"
                className="block aspect-video w-full touch-pan-y rounded-md bg-black max-lg:max-h-52"
                onPointerMove={point}
                onPointerDown={point}
              />
              {failure || !frame ? (
                <div className="absolute inset-0 grid place-content-center justify-items-center gap-3 overflow-auto rounded-md bg-muted p-4 text-center text-sm">
                  {failure ? (
                    <div role="alert" className="grid max-w-prose gap-1">
                      <strong>No picture</strong>
                      <p>{failure.text}</p>
                      {failure.lost ? null : <p>You can still read the examples.</p>}
                    </div>
                  ) : (
                    <p>Connecting to the GPU</p>
                  )}
                  {failure?.lost ? (
                    <Button
                      onClick={() => {
                        setFailure(undefined);
                        setFrame(undefined);
                        setStatus({ state: "working", text: "Connecting to the GPU" });
                        setConnection(connection + 1);
                      }}
                    >
                      Connect again
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <Button
                variant="outline"
                disabled={!view}
                onClick={() => {
                  setPaused(!paused);
                  setCalm(false);
                }}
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
            {calm ? (
              <p className="text-sm text-muted-foreground">
                Paused, because your device asks for less motion.
              </p>
            ) : null}
          </SurfaceContent>
        </Surface>
        <Surface aria-label="Source" className="grid content-start gap-4">
          <SurfaceContent className="grid gap-4">
            {/* iPhones zoom into a focused field with text below 16 px. */}
            <Textarea
              ref={editor}
              aria-label="WGSL source"
              aria-describedby="editor-keys"
              className="field-sizing-fixed h-96 resize-y scroll-mt-80 lg:scroll-mt-0 font-mono text-base leading-relaxed whitespace-pre lg:text-xs"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              // The code stays readable in the exported page, but an edit there would be lost.
              readOnly={!show}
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
                data-state={running.state}
                className="text-sm data-[state=error]:text-destructive"
              >
                {running.text}
              </p>
            </div>
            <p id="editor-keys" className="text-sm text-muted-foreground max-lg:hidden">
              Ctrl+Enter or ⌘+Enter also compiles. Tab leaves the code.
            </p>
            {diagnostics.length > 0 ? (
              <ul aria-label="Compiler messages" className="grid gap-3 text-sm">
                {diagnostics.map((message, index) => (
                  <li key={index} className="grid justify-items-start gap-1">
                    {message.line > 0 ? (
                      <Button variant="outline" onClick={() => selectLine(message.line)}>
                        Go to line {message.line}, column {message.column}
                      </Button>
                    ) : null}
                    <span className="font-mono text-xs [overflow-wrap:anywhere]">
                      {message.text}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </SurfaceContent>
        </Surface>
        <dl
          hidden={!!failure}
          className="flex flex-wrap [&[hidden]]:hidden gap-x-6 gap-y-1 text-sm text-muted-foreground tabular-nums lg:col-span-2"
        >
          <Fact label="Picture in pixels">
            {frame && `${formatNumber(frame.width)} × ${formatNumber(frame.height)}`}
          </Fact>
          <Fact label="Script time per frame">
            {frame?.cpuMilliseconds !== undefined &&
              `${frame.cpuMilliseconds.toFixed(2)} ms, without the GPU's own work`}
          </Fact>
          <Fact label="GPU">{view?.adapterName}</Fact>
        </dl>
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
