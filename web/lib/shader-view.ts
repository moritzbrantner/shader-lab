import { describeAdapter, messageOf, requestAdapter } from "./webgpu";

export type Diagnostic = {
  type: GPUCompilationMessageType;
  line: number;
  column: number;
  text: string;
};
export type Frame = { width: number; height: number; cpuMilliseconds?: number };

/** Draws one editable shader. A failed compilation keeps the last working one on screen. */
export class ShaderView {
  speed = 1;
  paused = false;
  pointer: [number, number] = [0.5, 0.5];
  readonly adapterName: string;

  private pipeline?: GPURenderPipeline;
  private animation = 0;
  private seconds = 0;
  private previous = performance.now();
  private drawn = "";
  private version = 0;
  private samples: number[] = [];

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly device: GPUDevice,
    private readonly context: GPUCanvasContext,
    private readonly format: GPUTextureFormat,
    private readonly uniforms: GPUBuffer,
    private readonly layout: GPUPipelineLayout,
    private readonly bindings: GPUBindGroup,
    adapter: GPUAdapter,
    private readonly onFrame: (frame: Frame) => void,
  ) {
    this.adapterName = describeAdapter(adapter);
    this.animation = requestAnimationFrame(this.draw);
  }

  static async create(
    canvas: HTMLCanvasElement,
    onFrame: (frame: Frame) => void,
    onLost: () => void,
  ): Promise<ShaderView> {
    const adapter = await requestAdapter();
    const device = await adapter.requestDevice();
    const context = canvas.getContext("webgpu");
    if (!context) throw new Error("The browser could not connect WebGPU to the canvas.");
    void device.lost.then((info) => {
      if (info.reason !== "destroyed") onLost();
    });
    const format = navigator.gpu.getPreferredCanvasFormat();
    const uniforms = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bindingLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: "uniform" },
        },
      ],
    });
    return new ShaderView(
      canvas,
      device,
      context,
      format,
      uniforms,
      device.createPipelineLayout({ bindGroupLayouts: [bindingLayout] }),
      device.createBindGroup({
        layout: bindingLayout,
        entries: [{ binding: 0, resource: { buffer: uniforms } }],
      }),
      adapter,
      onFrame,
    );
  }

  /** Compiles the source and swaps it in only when the whole pipeline is valid. */
  async compile(code: string): Promise<{ diagnostics: Diagnostic[]; error?: string }> {
    let diagnostics: Diagnostic[] = [];
    try {
      this.device.pushErrorScope("validation");
      const module = this.device.createShaderModule({ code });
      const { messages } = await module.getCompilationInfo();
      await this.device.popErrorScope();
      diagnostics = messages.map((message) => ({
        type: message.type,
        line: message.lineNum,
        column: message.linePos,
        text: message.message,
      }));
      if (diagnostics.some(({ type }) => type === "error")) {
        return { diagnostics, error: "The shader does not compile." };
      }
      this.pipeline = await this.device.createRenderPipelineAsync({
        layout: this.layout,
        vertex: { module, entryPoint: "vs_main" },
        fragment: { module, entryPoint: "fs_main", targets: [{ format: this.format }] },
      });
      this.seconds = 0;
      this.version += 1;
      return { diagnostics };
    } catch (error) {
      return { diagnostics, error: messageOf(error) };
    }
  }

  destroy() {
    cancelAnimationFrame(this.animation);
    this.device.destroy();
  }

  private readonly draw = (now: number) => {
    this.animation = requestAnimationFrame(this.draw);
    if (!this.paused) this.seconds += (now - this.previous) / 1000;
    this.previous = now;
    if (!this.pipeline) return;
    const before = performance.now();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.floor(this.canvas.clientWidth * ratio));
    const height = Math.max(1, Math.floor(this.canvas.clientHeight * ratio));
    // A pause stops time. A new shader, pointer position, speed or size still draws once.
    const inputs = [this.version, width, height, this.speed, ...this.pointer].join();
    if (this.paused && inputs === this.drawn) return;
    this.drawn = inputs;
    if (this.canvas.width !== width || this.canvas.height !== height || !this.samples.length) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.context.configure({ device: this.device, format: this.format, alphaMode: "opaque" });
    }
    this.device.queue.writeBuffer(
      this.uniforms,
      0,
      new Float32Array([width, height, this.seconds, this.speed, ...this.pointer, 0, 0]),
    );
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          clearValue: { r: 0.02, g: 0.025, b: 0.04, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindings);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);

    this.samples.push(performance.now() - before);
    if (this.samples.length === 1) this.onFrame({ width, height });
    if (this.samples.length > 30) {
      const recent = this.samples.slice(1);
      const cpuMilliseconds = recent.reduce((sum, value) => sum + value, 0) / recent.length;
      this.samples = [cpuMilliseconds];
      this.onFrame({ width, height, cpuMilliseconds });
    }
  };
}
