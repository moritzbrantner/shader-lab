import { readFileSync } from "node:fs";
import path from "node:path";

import { type Preset, presetInfo } from "./presets";

/** Reads the committed WGSL files at build time. Rust tests validate the same files. */
export function readPresets(): Preset[] {
  const read = (file: string) =>
    readFileSync(path.join(process.cwd(), "../shaders", file), "utf8").trim();
  const shared = read("browser/fullscreen.wgsl");
  return presetInfo.map((preset) => ({
    ...preset,
    source:
      preset.id === "triangle"
        ? read("triangle.wgsl")
        : `${read(`browser/${preset.id}.wgsl`)}\n\n${shared}`,
  }));
}
