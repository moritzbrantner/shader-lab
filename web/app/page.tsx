import type { Metadata } from "next";

import { ShaderEditor } from "../components/shader-editor";
import { readPresets } from "../lib/read-presets";

export const metadata: Metadata = {
  title: "Editor",
  description: "Edit a WGSL shader and watch it run on your GPU.",
};

export default function Page() {
  return <ShaderEditor presets={readPresets()} />;
}
