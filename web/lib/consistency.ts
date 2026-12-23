import init, { compare, probe_points } from "../wasm/shader_lab_wasm.js";
import { describeAdapter, requestAdapter } from "./webgpu";

export type Consistency = {
  adapter: string;
  points: number;
  pcg3d_bit_identical: number;
  "sine_hash_abs_error_above_1e-3": number;
  functions: { name: string; bit_identical: number; max_abs: number }[];
};

const points = 1 << 18;
const resultBytes = 32;

let latest: { shader: string; result: Promise<Consistency> } | undefined;

/** The answer does not change while the page is open, so it is computed once. */
export function checkThisGpu(shader: string): Promise<Consistency> {
  if (latest?.shader !== shader) {
    latest = { shader, result: runOnGpu(shader) };
    latest.result.catch(() => (latest = undefined));
  }
  return latest.result;
}

/** Runs the committed shader on this GPU. Rust compares the raw result with the CPU. */
async function runOnGpu(shader: string): Promise<Consistency> {
  const adapter = await requestAdapter();
  const [device] = await Promise.all([adapter.requestDevice(), init()]);
  try {
    const positions = probe_points(points) as Float32Array<ArrayBuffer>;
    const size = points * resultBytes;
    const input = device.createBuffer({
      size: positions.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(input, 0, positions);
    const output = device.createBuffer({
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const readback = device.createBuffer({
      size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const pipeline = await device.createComputePipelineAsync({
      layout: "auto",
      compute: { module: device.createShaderModule({ code: shader }), entryPoint: "main" },
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: input } },
          { binding: 1, resource: { buffer: output } },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(points / 64));
    pass.end();
    encoder.copyBufferToBuffer(output, 0, readback, 0, size);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const bytes = new Uint8Array(readback.getMappedRange());
    return JSON.parse(compare(positions, bytes, describeAdapter(adapter))) as Consistency;
  } finally {
    device.destroy();
  }
}
