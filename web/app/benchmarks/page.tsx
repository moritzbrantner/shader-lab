import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";

import { Benchmarks } from "../../components/benchmarks";
import { committed } from "../../lib/benchmarks";

export const metadata: Metadata = {
  title: "Benchmarks",
  description: "What texture sampling costs, and which math gives the same result on every GPU.",
};

export default function Page() {
  const file = path.join(process.cwd(), "../shaders/sampling-consistency.wgsl");
  return <Benchmarks shader={readFileSync(file, "utf8")} committed={committed} />;
}
