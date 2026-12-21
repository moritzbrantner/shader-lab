// Experiment: does `texture-compression-unaligned` let a real non-4x4-aligned BC7 texture be
// created and sampled at its true size, and how does that compare with today's padded upload?
//
// Unaligned lane: a pixelWidth x pixelHeight texture (needs the feature), sampled with uv.
// Control lane:   a physicalWidth x physicalHeight texture holding the same blocks (works
//                 everywhere BC works), sampled with uv * (pixel / physical) so the padding
//                 texels of the partial edge blocks stay out of view.
// Both lanes upload the identical level-0 bytes. The fixture manifest is checked against the
// KTX2 bytes, GPU-independently, by tests/unaligned_fixture.rs.
import { formatLimit, requestAdapter } from "./webgpu.js";

const UNALIGNED = "texture-compression-unaligned";
const EDGE_TEXELS = 6;
const EDGE_ZOOM = 16;
const BC7_SRGB_VK_FORMAT = 146;

const root = document.querySelector("#unaligned-experiment");
const status = root?.querySelector("#unaligned-status");
const summary = root?.querySelector("#unaligned-summary");
const reportBody = root?.querySelector("#unaligned-report");
const canvases = {
  unaligned: root?.querySelector("#unaligned-full"),
  control: root?.querySelector("#control-full"),
  unalignedEdge: root?.querySelector("#unaligned-edge"),
  controlEdge: root?.querySelector("#control-edge"),
};

if (
  !(status instanceof HTMLElement) ||
  !(summary instanceof HTMLElement) ||
  !(reportBody instanceof HTMLElement) ||
  !Object.values(canvases).every((canvas) => canvas instanceof HTMLCanvasElement)
) {
  throw new Error("Shader Lab unaligned texture experiment markup is incomplete.");
}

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

function row(label, value, note = "") {
  const tr = document.createElement("tr");
  const th = document.createElement("th");
  const td = document.createElement("td");
  th.scope = "row";
  th.textContent = label;
  td.textContent = note ? `${value} (${note})` : value;
  tr.append(th, td);
  reportBody.append(tr);
}

function setStatus(state, text, detail) {
  status.dataset.state = state;
  status.textContent = text;
  summary.textContent = detail;
}

function parseKtx2(buffer) {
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

async function sha256(buffer) {
  if (!crypto.subtle) {
    return "unavailable (insecure context)";
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fetchOk(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url.pathname}: HTTP ${response.status}`);
  }
  return response;
}

async function loadFixture() {
  const manifestUrl = new URL("./fixtures/castle-wall-slates-251x189.json", import.meta.url);
  const manifest = await (await fetchOk(manifestUrl)).json();
  const buffer = await (await fetchOk(new URL(`./${manifest.file}`, manifestUrl))).arrayBuffer();
  const ktx2 = parseKtx2(buffer);
  const checks = [
    ["vkFormat BC7_SRGB_BLOCK", ktx2.vkFormat === BC7_SRGB_VK_FORMAT],
    ["single level, no supercompression", ktx2.levelCount === 1 && ktx2.supercompression === 0],
    ["dimensions", ktx2.pixelWidth === manifest.pixelWidth && ktx2.pixelHeight === manifest.pixelHeight],
    ["level-0 bytes", ktx2.level0.byteLength === manifest.level0Bytes],
    ["file bytes", buffer.byteLength === manifest.fileBytes],
  ];
  const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
  if (failed.length > 0) {
    throw new Error(`Fixture does not match its manifest: ${failed.join(", ")}.`);
  }
  const digest = await sha256(buffer);
  return { manifest, ktx2, digest };
}

/** Runs `action` inside a validation error scope and returns the error message, or null. */
async function validationOf(device, action) {
  device.pushErrorScope("validation");
  let result;
  try {
    result = action();
  } catch (error) {
    await device.popErrorScope();
    return { result: undefined, error: error instanceof Error ? error.message : String(error) };
  }
  const error = await device.popErrorScope();
  return { result, error: error ? error.message : null };
}

function uploadLevel0(device, texture, fixture) {
  const { manifest, ktx2 } = fixture;
  device.queue.writeTexture(
    { texture },
    ktx2.level0,
    { bytesPerRow: manifest.blocksX * manifest.bytesPerBlock, rowsPerImage: manifest.blocksY },
    [manifest.physicalWidth, manifest.physicalHeight],
  );
}

function createRenderer(device) {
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

  return async function render(texture, { width, height, origin, span, scale, filter }) {
    const target = device.createTexture({
      size: [width, height],
      format: "rgba8unorm-srgb",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const uniforms = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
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
      colorAttachments: [{ view: target.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow }, [width, height]);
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

function draw(canvas, image) {
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext("2d").putImageData(new ImageData(image.pixels, image.width, image.height), 0, 0);
}

/** Max and mean absolute RGB difference plus the count of pixels that differ at all. */
function compare(left, right) {
  let max = 0;
  let sum = 0;
  let differing = 0;
  for (let pixel = 0; pixel < left.pixels.length; pixel += 4) {
    let pixelMax = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const delta = Math.abs(left.pixels[pixel + channel] - right.pixels[pixel + channel]);
      sum += delta;
      pixelMax = Math.max(pixelMax, delta);
    }
    max = Math.max(max, pixelMax);
    differing += pixelMax > 0 ? 1 : 0;
  }
  const count = left.pixels.length / 4;
  return { max, mean: sum / (count * 3), differing, count };
}

function describeDiff({ max, mean, differing, count }) {
  return `max |Δ| ${max}/255, mean ${mean.toFixed(3)}, ${formatLimit(differing)} of ${formatLimit(count)} pixels differ`;
}

/** How far the padding texels of the partial edge blocks are from the last real texel row/column. */
function paddingDrift(physical, manifest) {
  const { pixelWidth: w, pixelHeight: h, physicalWidth: pw } = manifest;
  const at = (x, y, channel) => physical.pixels[(y * pw + x) * 4 + channel];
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

async function run() {
  let fixture;
  try {
    fixture = await loadFixture();
  } catch (error) {
    setStatus("error", "Fixture unavailable", error instanceof Error ? error.message : String(error));
    return;
  }
  const { manifest } = fixture;
  const gpuBytes = manifest.blocksX * manifest.blocksY * manifest.bytesPerBlock;

  row("Fixture", `${manifest.file}, ${manifest.encoding}`);
  row("Source", manifest.source);
  row(
    "SHA-256",
    fixture.digest,
    fixture.digest === manifest.sha256 ? "matches manifest" : "does not match manifest",
  );
  row("Logical size", `${manifest.pixelWidth} × ${manifest.pixelHeight} texels`, "not a multiple of 4 × 4");
  row(
    "Block grid",
    `${manifest.blocksX} × ${manifest.blocksY} blocks → ${manifest.physicalWidth} × ${manifest.physicalHeight} physical texels`,
  );
  row("Asset bytes", `${formatLimit(manifest.fileBytes)} B file, ${formatLimit(manifest.level0Bytes)} B level 0`);
  row(
    "GPU allocation estimate",
    `${formatLimit(gpuBytes)} B in both lanes`,
    `whole blocks either way; RGBA8 equivalent ${formatLimit(manifest.pixelWidth * manifest.pixelHeight * 4)} B`,
  );

  let adapter;
  try {
    adapter = await requestAdapter();
  } catch (error) {
    setStatus("error", "WebGPU unavailable", error instanceof Error ? error.message : String(error));
    return;
  }

  const info = adapter.info ?? {};
  const hasBc = adapter.features.has(manifest.requiredFeature);
  const adapterHasUnaligned = adapter.features.has(UNALIGNED);
  // `?unaligned=off` leaves the feature unrequested to exercise the fallback lane on any adapter.
  const forcedOff = new URLSearchParams(location.search).get("unaligned") === "off";
  const hasUnaligned = adapterHasUnaligned && !forcedOff;
  row(
    "Adapter",
    [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" · ") || "not reported",
    info.isFallbackAdapter ? "software fallback adapter, canary" : "canary",
  );
  row(manifest.requiredFeature, hasBc ? "supported, requested" : "not supported");
  row(
    UNALIGNED,
    !adapterHasUnaligned ? "not supported" : forcedOff ? "supported, not requested (?unaligned=off)" : "supported, requested",
  );

  const requiredFeatures = [hasBc && manifest.requiredFeature, hasUnaligned && UNALIGNED].filter(Boolean);
  const device = await adapter.requestDevice({ requiredFeatures });

  if (!hasBc) {
    row("Lanes", "inactive", `the fixture is BC7 and this adapter has no ${manifest.requiredFeature}`);
    setStatus(
      "error",
      "Experiment inactive",
      `This adapter does not expose ${manifest.requiredFeature}, so neither lane can upload the BC7 fixture. ETC2/ASTC-only (mobile) adapters need a matching fixture; this experiment ships one BC7 fixture only.`,
    );
    return;
  }

  const textureDescriptor = (width, height) => ({
    size: [width, height],
    format: manifest.webgpuFormat,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  const unalignedCreate = await validationOf(device, () =>
    device.createTexture(textureDescriptor(manifest.pixelWidth, manifest.pixelHeight)),
  );
  const outcome = ({ error }) => (error ? `validation error: ${error}` : "no validation error");
  row(
    `createTexture ${manifest.pixelWidth} × ${manifest.pixelHeight}`,
    outcome(unalignedCreate),
    hasUnaligned ? "feature enabled" : "feature not enabled",
  );

  let unalignedUpload = { error: "texture creation failed" };
  if (!unalignedCreate.error) {
    unalignedUpload = await validationOf(device, () => uploadLevel0(device, unalignedCreate.result, fixture));
    const probe = device.createTexture(textureDescriptor(manifest.pixelWidth, manifest.pixelHeight));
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

  const control = device.createTexture(textureDescriptor(manifest.physicalWidth, manifest.physicalHeight));
  uploadLevel0(device, control, fixture);

  const render = createRenderer(device);
  const crop = [manifest.pixelWidth / manifest.physicalWidth, manifest.pixelHeight / manifest.physicalHeight];
  const full = { width: manifest.pixelWidth, height: manifest.pixelHeight, origin: [0, 0], span: [1, 1], filter: "nearest" };
  const edge = {
    width: EDGE_TEXELS * EDGE_ZOOM,
    height: EDGE_TEXELS * EDGE_ZOOM,
    origin: [1 - EDGE_TEXELS / manifest.pixelWidth, 1 - EDGE_TEXELS / manifest.pixelHeight],
    span: [EDGE_TEXELS / manifest.pixelWidth, EDGE_TEXELS / manifest.pixelHeight],
    filter: "linear",
  };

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
    `mean |Δ| ${paddingDrift(controlPhysical, manifest).toFixed(2)}/255`,
    "what the encoder stored in the partial edge blocks",
  );

  const unalignedActive = hasUnaligned && !unalignedCreate.error && !unalignedUpload.error;
  if (!unalignedActive) {
    row("Unaligned lane", "inactive", "control lane rendered alone");
    setStatus(
      "working",
      "Experimental lane inactive",
      hasUnaligned
        ? "The adapter reports texture-compression-unaligned, but creating or uploading the 251 × 189 texture failed validation (see report). Only the padded control lane is shown."
        : `${forcedOff ? `${UNALIGNED} was left unrequested (?unaligned=off)` : `This adapter does not expose ${UNALIGNED}`}, so a 251 × 189 BC7 texture is invalid (the validation error is recorded below). The padded control lane shows today's working path.`,
    );
    device.queue.onSubmittedWorkDone().then(() => control.destroy());
    return;
  }

  const unalignedTexture = unalignedCreate.result;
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
    "control filters padding into the outer half texel; unaligned clamps to the true edge",
  );
  setStatus(
    parity.max === 0 ? "ready" : "error",
    parity.max === 0 ? "Both lanes rendered" : "Lanes disagree",
    parity.max === 0
      ? `The unaligned texture samples the same texels as the padded control at texel centres. ${
          edgeDiff.max === 0
            ? "Linear filtering at the outer edge matches too: the encoder filled the padding texels with copies of the edge, so the UV-cropped control already shows no seam."
            : "The only difference is linear filtering in the outer half texel, where the control blends in padding texels."
        }`
      :"Nearest sampling at texel centres should be identical in both lanes; the difference is reported below as canary evidence.",
  );
  device.queue.onSubmittedWorkDone().then(() => {
    control.destroy();
    unalignedTexture.destroy();
  });
}

void run();
