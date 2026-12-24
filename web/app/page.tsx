import type { Metadata } from "next";

import { ShaderEditor } from "../components/shader-editor";
import { readPresets } from "../lib/read-presets";

export const metadata: Metadata = {
  // The layout's title template does not reach the page beside it.
  title: { absolute: "Editor · Shader Lab" },
  description: "Edit a WGSL shader and watch it run on your GPU.",
};

export default function Page() {
  return <ShaderEditor presets={readPresets()} />;
}
