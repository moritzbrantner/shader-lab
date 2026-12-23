import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";

import { Measurements } from "../../components/measurements";

export const metadata: Metadata = {
  title: "Measurements",
  description: "What texture sampling costs, and which math gives the same result on every GPU.",
};

export default function Page() {
  const file = path.join(process.cwd(), "../shaders/sampling-consistency.wgsl");
  return <Measurements shader={readFileSync(file, "utf8")} />;
}
