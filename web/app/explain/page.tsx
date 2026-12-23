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
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "One frame",
  description: "The six steps between JavaScript and a pixel drawn with WebGPU.",
};

const steps = [
  [
    "Pick a GPU",
    "The adapter describes a GPU and its limits. The device is the connection that creates resources and accepts work.",
  ],
  [
    "Connect the canvas",
    "The canvas is configured with the device and a color format. Each frame it hands out a texture to draw into.",
  ],
  [
    "Compile the shader",
    "WGSL source becomes a module with typed entry points. The editor reads the compiler messages before it replaces a working shader.",
  ],
  [
    "Declare the inputs",
    "A layout states which buffer sits at binding 0 and which stages may read it. The shader cannot discover this on its own.",
  ],
  [
    "Record the commands",
    "A render pass selects the pipeline and the inputs, then draws three vertices.",
  ],
  [
    "Submit and show",
    "The queue sends the commands to the GPU. The fragment stage fills the texture and the browser shows it.",
  ],
] as const;

const uniforms = [
  ["resolution", "vec2<f32>", 0, 8],
  ["time", "f32", 8, 4],
  ["speed", "f32", 12, 4],
  ["pointer", "vec2<f32>", 16, 8],
  ["padding", "vec2<f32>", 24, 8],
] as const;

export default function Page() {
  return (
    <PageContent>
      <PageHeader>
        <div>
          <PageTitle>From JavaScript to pixels in six steps</PageTitle>
          <PageDescription>
            This is what{" "}
            <Link href="/" className="underline">
              the editor
            </Link>{" "}
            does. The first four steps happen once, the last two for every frame.
          </PageDescription>
        </div>
      </PageHeader>
      <ol className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {steps.map(([title, text], index) => (
          <li key={title}>
            <Surface className="h-full">
              <SurfaceHeader>
                <SurfaceTitle>
                  {index + 1}. {title}
                </SurfaceTitle>
                <SurfaceDescription>{text}</SurfaceDescription>
              </SurfaceHeader>
            </Surface>
          </li>
        ))}
      </ol>
      <SectionGrid columns="two">
        <Surface className="grid content-start gap-4">
          <SurfaceHeader>
            <SurfaceTitle>What JavaScript sends each frame</SurfaceTitle>
            <SurfaceDescription>
              Eight numbers in one buffer of 32 bytes. The padding is there because the layout rules
              ask for it.
            </SurfaceDescription>
          </SurfaceHeader>
          <SurfaceContent>
            <ul className="grid grid-cols-8 gap-1 font-mono text-xs">
              {uniforms.map(([name, type, offset, size]) => (
                <li
                  key={name}
                  className="grid gap-1 rounded-md bg-muted p-2"
                  style={{ gridColumn: `span ${size === 8 ? 4 : 2}` }}
                >
                  <span className="font-medium">{name}</span>
                  <span className="text-muted-foreground">{type}</span>
                  <span className="text-muted-foreground">
                    bytes {offset} to {offset + size - 1}
                  </span>
                </li>
              ))}
            </ul>
          </SurfaceContent>
        </Surface>
        <Surface className="grid content-start gap-4">
          <SurfaceHeader>
            <SurfaceTitle>Why three vertices are enough</SurfaceTitle>
            <SurfaceDescription>
              One triangle that is larger than the screen covers all of it. The GPU cuts off the
              rest, and the fragment stage runs once for each pixel.
            </SurfaceDescription>
          </SurfaceHeader>
          <SurfaceContent>
            <svg
              viewBox="-1.5 -3.5 5 5"
              role="img"
              aria-label="A triangle with corners at -1 -1, 3 -1 and -1 3 covers the square screen from -1 to 1."
              className="mx-auto w-full max-w-72"
            >
              <polygon
                points="-1,1 3,1 -1,-3"
                className="fill-muted stroke-muted-foreground"
                strokeWidth="0.03"
              />
              <rect
                x="-1"
                y="-1"
                width="2"
                height="2"
                fill="var(--series-1)"
                fillOpacity="0.35"
                stroke="var(--series-1)"
                strokeWidth="0.04"
              />
              <g className="fill-foreground" fontSize="0.24">
                <text x="0" y="0.08" textAnchor="middle">
                  screen
                </text>
                <text x="-1" y="1.32">
                  -1, -1
                </text>
                <text x="3" y="1.32" textAnchor="end">
                  3, -1
                </text>
                <text x="-1" y="-3.1">
                  -1, 3
                </text>
              </g>
            </svg>
          </SurfaceContent>
        </Surface>
      </SectionGrid>
    </PageContent>
  );
}
