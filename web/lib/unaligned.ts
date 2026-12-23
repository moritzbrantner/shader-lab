// Experiment: does `texture-compression-unaligned` let a real non-4x4-aligned BC7 texture be
// created and sampled at its true size, and how does that compare with today's padded upload?
//
// Unaligned lane: a pixelWidth x pixelHeight texture (needs the feature), sampled with uv.
// Control lane:   a physicalWidth x physicalHeight texture holding the same blocks (works
//                 everywhere BC works), sampled with uv * (pixel / physical) so the padding
//                 texels of the partial edge blocks stay out of view.
// Both lanes upload the identical level-0 bytes. The fixture manifest is checked against the
// KTX2 bytes, GPU-independently, by tests/unaligned_fixture.rs.
import manifest from "../public/fixtures/castle-wall-slates-251x189.json";
import { describeAdapter, formatNumber, messageOf, requestAdapter } from "./webgpu";

const UNALIGNED = "texture-compression-unaligned";
const EDGE_TEXELS = 6;
const EDGE_ZOOM = 16;
const BC7_SRGB_VK_FORMAT = 146;

export type Report = { label: string; value: string };
export type Outcome = { state: "ready" | "error"; title: string; detail: string };
export type Canvases = Record<
  "unaligned" | "control" | "unalignedEdge" | "controlEdge",
  HTMLCanvasElement
>;
type Pixels = { width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> };
type View = {
  width: number;
  height: number;
  origin: readonly number[];
  span: readonly number[];
  scale: readonly number[];
  filter: "nearest" | "linear";
};
type Fixture = Awaited<ReturnType<typeof loadFixture>>;

const SHADER = /* wgsl */ `
struct View { origin: vec2f, span: vec2f, scale: vec2f, pad: vec2f }
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f }

@vertex fn vs(@builtin(vertex_index) index: u32) -> VsOut {
  let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  var out: VsOut;
  out.position = vec4f(corner * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(corner.x, 1.0 - corner.y);
  return out;
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  return textureSampleLevel(tex, samp, (view.origin + in.uv * view.span) * view.scale, 0.0);
}
`;

function parseKtx2(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const identifier = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!identifier.every((byte, index) => bytes[index] === byte)) {
    throw new Error("Fixture is not a KTX2 file.");
  }
  const view = new DataView(buffer);
  const levelOffset = Number(view.getBigUint64(80, true));
  const levelLength = Number(view.getBigUint64(88, true));
  return {
    vkFormat: view.getUint32(12, true),
    pixelWidth: view.getUint32(20, true),
    pixelHeight: view.getUint32(24, true),
    levelCount: view.getUint32(40, true),
    supercompression: view.getUint32(44, true),
    level0: bytes.subarray(levelOffset, levelOffset + levelLength),
  };
}

async function sha256(buffer: ArrayBuffer) {
  if (!crypto.subtle) return "unavailable (insecure context)";
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fetchOk(url: string) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  return response;
}

async function loadFixture() {
  const buffer = await (await fetchOk(`/shader-lab/fixtures/${manifest.file}`)).arrayBuffer();
  const ktx2 = parseKtx2(buffer);
  const checks: [string, boolean][] = [
    ["vkFormat BC7_SRGB_BLOCK", ktx2.vkFormat === BC7_SRGB_VK_FORMAT],
    ["single level, no supercompression", ktx2.levelCount === 1 && ktx2.supercompression === 0],
    [
      "dimensions",
      ktx2.pixelWidth === manifest.pixelWidth && ktx2.pixelHeight === manifest.pixelHeight,
    ],
    ["level-0 bytes", ktx2.level0.byteLength === manifest.level0Bytes],
    ["file bytes", buffer.byteLength === manifest.fileBytes],
  ];
  const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
  if (failed.length > 0) {
    throw new Error(`Fixture does not match its manifest: ${failed.join(", ")}.`);
  }
  const digest = await sha256(buffer);
  return { ktx2, digest };
}

/** Runs `action` inside a validation error scope and returns the error message, or null. */
async function validationOf<T>(
  device: GPUDevice,
  action: () => T,
): Promise<{ result?: T; error: string | null }> {
  device.pushErrorScope("validation");
  let result: T;
  try {
    result = action();
  } catch (error) {
    await device.popErrorScope();
    return { result: undefined, error: error instanceof Error ? error.message : String(error) };
  }
  const error = await device.popErrorScope();
  return { result, error: error ? error.message : null };
}

function uploadLevel0(device: GPUDevice, texture: GPUTexture, { ktx2 }: Fixture) {
  device.queue.writeTexture(
    { texture },
    ktx2.level0,
    { bytesPerRow: manifest.blocksX * manifest.bytesPerBlock, rowsPerImage: manifest.blocksY },
    [manifest.physicalWidth, manifest.physicalHeight],
  );
}

function createRenderer(device: GPUDevice) {
  const module = device.createShaderModule({ code: SHADER });
  const pipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: { module, entryPoint: "vs" },
    fragment: { module, entryPoint: "fs", targets: [{ format: "rgba8unorm-srgb" }] },
  });
  const samplers = {
    nearest: device.createSampler({ magFilter: "nearest", minFilter: "nearest" }),
    linear: device.createSampler({ magFilter: "linear", minFilter: "linear" }),
  };

  return async function render(
    texture: GPUTexture,
    { width, height, origin, span, scale, filter }: View,
  ): Promise<Pixels> {
    const target = device.createTexture({
      size: [width, height],
      format: "rgba8unorm-srgb",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const uniforms = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(uniforms, 0, new Float32Array([...origin, ...span, ...scale, 0, 0]));
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniforms } },
        { binding: 1, resource: texture.createView() },
        { binding: 2, resource: samplers[filter] },
      ],
    });
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const readback = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: target.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] },
      ],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow }, [
      width,
      height,
    ]);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const padded = new Uint8Array(readback.getMappedRange());
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      pixels.set(padded.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
    }
    readback.unmap();
    for (const resource of [target, uniforms, readback]) {
      resource.destroy();
    }
    return { width, height, pixels };
  };
}

function draw(canvas: HTMLCanvasElement, image: Pixels) {
  canvas.width = image.width;
  canvas.height = image.height;
  canvas
    .getContext("2d")!
    .putImageData(new ImageData(image.pixels, image.width, image.height), 0, 0);
}

/** Max and mean absolute RGB difference plus the count of pixels that differ at all. */
function compare(left: Pixels, right: Pixels) {
  let max = 0;
  let sum = 0;
  let differing = 0;
  for (let pixel = 0; pixel < left.pixels.length; pixel += 4) {
    let pixelMax = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const delta = Math.abs(left.pixels[pixel + channel]! - right.pixels[pixel + channel]!);
      sum += delta;
      pixelMax = Math.max(pixelMax, delta);
    }
    max = Math.max(max, pixelMax);
    differing += pixelMax > 0 ? 1 : 0;
  }
  const count = left.pixels.length / 4;
  return { max, mean: sum / (count * 3), differing, count };
}

function describeDiff({ max, mean, differing, count }: ReturnType<typeof compare>) {
  return `largest difference ${max} of 255, mean ${mean.toFixed(3)}, ${formatNumber(differing)} of ${formatNumber(count)} pixels differ`;
}

/** How far the padding texels of the partial edge blocks are from the last real texel row/column. */
function paddingDrift(physical: Pixels) {
  const { pixelWidth: w, pixelHeight: h, physicalWidth: pw } = manifest;
  const at = (x: number, y: number, channel: number) =>
    physical.pixels[(y * pw + x) * 4 + channel]!;
  let sum = 0;
  let samples = 0;
  for (let y = 0; y < h; y += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      sum += Math.abs(at(w, y, channel) - at(w - 1, y, channel));
      samples += 1;
    }
  }
  for (let x = 0; x < w; x += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      sum += Math.abs(at(x, h, channel) - at(x, h - 1, channel));
      samples += 1;
    }
  }
  return sum / samples;
}

/** `forcedOff` leaves the feature unrequested, which shows the fallback on any GPU. */
export async function compareUploads(
  canvases: Canvases,
  forcedOff: boolean,
  onRow: (row: Report) => void,
  onStatus: (outcome: Outcome) => void,
): Promise<void> {
  const row = (label: string, value: string, note = "") =>
    onRow({ label, value: note ? `${value} (${note})` : value });
  let fixture: Fixture;
  try {
    fixture = await loadFixture();
  } catch (error) {
    onStatus({ state: "error", title: "Texture unavailable", detail: messageOf(error) });
    return;
  }
  const gpuBytes = manifest.blocksX * manifest.blocksY * manifest.bytesPerBlock;

  row("Fixture", `${manifest.file}, ${manifest.encoding}`);
  row("Source", manifest.source);
  row(
    "SHA-256",
    fixture.digest,
    fixture.digest === manifest.sha256 ? "matches manifest" : "does not match manifest",
  );
  row(
    "Logical size",
    `${manifest.pixelWidth} × ${manifest.pixelHeight} texels`,
    "not a multiple of 4 × 4",
  );
  row(
    "Block grid",
    `${manifest.blocksX} × ${manifest.blocksY} blocks = ${manifest.physicalWidth} × ${manifest.physicalHeight} physical texels`,
  );
  row(
    "Asset bytes",
    `${formatNumber(manifest.fileBytes)} B file, ${formatNumber(manifest.level0Bytes)} B level 0`,
  );
  row(
    "GPU allocation estimate",
    `${formatNumber(gpuBytes)} B in both lanes`,
    `whole blocks either way; RGBA8 equivalent ${formatNumber(manifest.pixelWidth * manifest.pixelHeight * 4)} B`,
  );

  let adapter: GPUAdapter;
  try {
    adapter = await requestAdapter();
  } catch (error) {
    onStatus({ state: "error", title: "WebGPU unavailable", detail: messageOf(error) });
    return;
  }

  const hasBc = adapter.features.has(manifest.requiredFeature);
  const adapterHasUnaligned = adapter.features.has(UNALIGNED);
  const hasUnaligned = adapterHasUnaligned && !forcedOff;
  row("Adapter", describeAdapter(adapter), adapter.info.isFallbackAdapter ? "software" : "");
  row(manifest.requiredFeature, hasBc ? "supported, requested" : "not supported");
  row(
    UNALIGNED,
    !adapterHasUnaligned
      ? "not supported"
      : forcedOff
        ? "supported, not requested"
        : "supported, requested",
  );

  const requiredFeatures = [
    ...(hasBc ? [manifest.requiredFeature] : []),
    ...(hasUnaligned ? [UNALIGNED] : []),
  ];
  const device = await adapter.requestDevice({
    requiredFeatures: requiredFeatures as GPUFeatureName[],
  });

  if (!hasBc) {
    row(
      "Lanes",
      "inactive",
      `the fixture is BC7 and this adapter has no ${manifest.requiredFeature}`,
    );
    onStatus({
      state: "error",
      title: "This GPU cannot run the comparison",
      detail:
        "The texture is BC7 and this GPU does not support that format. Phones often use ETC2 or ASTC instead.",
    });
    return;
  }

  const textureDescriptor = (width: number, height: number): GPUTextureDescriptor => ({
    size: [width, height],
    format: manifest.webgpuFormat as GPUTextureFormat,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  const unalignedCreate = await validationOf(device, () =>
    device.createTexture(textureDescriptor(manifest.pixelWidth, manifest.pixelHeight)),
  );
  const outcome = ({ error }: { error: string | null }) =>
    error ? `validation error: ${error}` : "no validation error";
  row(
    `createTexture ${manifest.pixelWidth} × ${manifest.pixelHeight}`,
    outcome(unalignedCreate),
    hasUnaligned ? "feature enabled" : "feature not enabled",
  );

  let unalignedUpload: { error: string | null } = { error: "texture creation failed" };
  if (!unalignedCreate.error) {
    unalignedUpload = await validationOf(device, () =>
      uploadLevel0(device, unalignedCreate.result!, fixture),
    );
    const probe = device.createTexture(
      textureDescriptor(manifest.pixelWidth, manifest.pixelHeight),
    );
    const logicalExtentUpload = await validationOf(device, () =>
      device.queue.writeTexture(
        { texture: probe },
        fixture.ktx2.level0,
        { bytesPerRow: manifest.blocksX * manifest.bytesPerBlock, rowsPerImage: manifest.blocksY },
        [manifest.pixelWidth, manifest.pixelHeight],
      ),
    );
    probe.destroy();
    row(
      `writeTexture extent ${manifest.physicalWidth} × ${manifest.physicalHeight}`,
      outcome(unalignedUpload),
      "physical size of level 0",
    );
    row(
      `writeTexture extent ${manifest.pixelWidth} × ${manifest.pixelHeight}`,
      outcome(logicalExtentUpload),
      "logical size of level 0",
    );
  }

  const control = device.createTexture(
    textureDescriptor(manifest.physicalWidth, manifest.physicalHeight),
  );
  uploadLevel0(device, control, fixture);

  const render = createRenderer(device);
  const crop = [
    manifest.pixelWidth / manifest.physicalWidth,
    manifest.pixelHeight / manifest.physicalHeight,
  ];
  const full = {
    width: manifest.pixelWidth,
    height: manifest.pixelHeight,
    origin: [0, 0],
    span: [1, 1],
    filter: "nearest",
  } as const;
  const edge = {
    width: EDGE_TEXELS * EDGE_ZOOM,
    height: EDGE_TEXELS * EDGE_ZOOM,
    origin: [1 - EDGE_TEXELS / manifest.pixelWidth, 1 - EDGE_TEXELS / manifest.pixelHeight],
    span: [EDGE_TEXELS / manifest.pixelWidth, EDGE_TEXELS / manifest.pixelHeight],
    filter: "linear",
  } as const;

  const controlFull = await render(control, { ...full, scale: crop });
  const controlEdge = await render(control, { ...edge, scale: crop });
  const controlPhysical = await render(control, {
    ...full,
    width: manifest.physicalWidth,
    height: manifest.physicalHeight,
    scale: [1, 1],
  });
  draw(canvases.control, controlFull);
  draw(canvases.controlEdge, controlEdge);
  row(
    "Padding texels vs edge texels",
    `mean difference ${paddingDrift(controlPhysical).toFixed(2)} of 255`,
    "what the encoder stored in the partial edge blocks",
  );

  const unalignedActive = hasUnaligned && !unalignedCreate.error && !unalignedUpload.error;
  if (!unalignedActive) {
    row("Unaligned lane", "inactive", "control lane rendered alone");
    onStatus({
      state: "ready",
      title: "Only the padded texture is drawn",
      detail: hasUnaligned
        ? "The GPU reports the feature, but rejected the texture. The table shows the error."
        : forcedOff
          ? "The feature is switched off here, so the browser rejects the true size. The table shows the error."
          : "This GPU lacks the feature, so the browser rejects the true size. The table shows the error.",
    });
    device.queue.onSubmittedWorkDone().then(() => control.destroy());
    return;
  }

  const unalignedTexture = unalignedCreate.result!;
  const unalignedFull = await render(unalignedTexture, { ...full, scale: [1, 1] });
  const unalignedEdge = await render(unalignedTexture, { ...edge, scale: [1, 1] });
  draw(canvases.unaligned, unalignedFull);
  draw(canvases.unalignedEdge, unalignedEdge);

  const parity = compare(unalignedFull, controlFull);
  const edgeDiff = compare(unalignedEdge, controlEdge);
  row("Nearest, full view (UV/crop parity)", describeDiff(parity), "expected identical");
  row(
    `Linear, last ${EDGE_TEXELS} × ${EDGE_TEXELS} texels × ${EDGE_ZOOM}`,
    describeDiff(edgeDiff),
    "only the padded one can blend padding in",
  );
  onStatus(
    parity.max === 0
      ? {
          state: "ready",
          title: "Both textures give the same pixels",
          detail:
            edgeDiff.max === 0
              ? "Even smooth filtering at the edge matches, because the encoder repeated the edge in the padding."
              : "Only smooth filtering in the outermost half texel differs, where the padding blends in.",
        }
      : {
          state: "error",
          title: "The textures give different pixels",
          detail: "They should be identical at texel centers. The table shows the difference.",
        },
  );
  device.queue.onSubmittedWorkDone().then(() => {
    control.destroy();
    unalignedTexture.destroy();
  });
}
