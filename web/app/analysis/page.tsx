import type { Metadata } from "next";

import { GpuReport } from "../../components/gpu-report";

export const metadata: Metadata = {
  title: "Your GPU",
  description: "The WebGPU limits and features of this device, and a compressed texture test.",
};

export default function Page() {
  return <GpuReport />;
}
