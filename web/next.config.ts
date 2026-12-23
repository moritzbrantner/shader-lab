import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  basePath: "/shader-lab",
  images: { unoptimized: true },
  // Shaders, results and figures live beside the Rust experiments that own them.
  turbopack: { root: path.join(import.meta.dirname, "..") },
};

export default nextConfig;
