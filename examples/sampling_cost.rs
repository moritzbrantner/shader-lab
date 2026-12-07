//! Cost of anti-repetition texture sampling, and CPU/GPU numeric consistency.
//!
//! Experiment: `docs/experiments/non-repetitive-generation.md`.
//!
//! ```sh
//! bash experiments/non-repetitive-generation/fetch-textures.sh   # pinned CC0 grass, BC7 KTX2
//! cargo run --release --example sampling_cost -- bench target/pcg-textures [out.json]
//! cargo run --release --example sampling_cost -- det [out.json]
//! WGPU_FORCE_FALLBACK_ADAPTER=1 cargo run --release --example sampling_cost -- det
//! ```
//!
//! `bench` draws a full-screen ground plane (1920x1080, eye-level camera) once per frame per
//! sampling strategy and reports GPU pass times from timestamp queries. `det` evaluates the
//! same integer hash and float noise functions on the GPU (`shaders/sampling-consistency.wgsl`)
//! and on the CPU (below) and counts bit-identical results.
// Benchmark arithmetic on small, known ranges (pixel sizes, frame counts, tick deltas).
#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    clippy::cast_possible_wrap,
    clippy::many_single_char_names,
    clippy::similar_names
)]

use std::{fmt::Write as _, path::Path};

const COST_SHADER: &str = include_str!("../shaders/sampling-cost.wgsl");
const CONSISTENCY_SHADER: &str = include_str!("../shaders/sampling-consistency.wgsl");
const WIDTH: u32 = 1920;
const HEIGHT: u32 = 1080;
const FRAMES: u32 = 64;
const ROUNDS: u32 = 6;

const VARIANTS: &[(&str, u32)] = &[
    ("tile (1 tap)", 0),
    ("tile + ALU macro fBm (4 oct)", 1),
    ("tile + macro texture", 2),
    ("index-offset 2-tap (Quilez)", 3),
    ("hex linear blend (3 taps)", 4),
    ("hex luminance-weighted (Mikkelsen-style, 3 taps)", 5),
    ("hex luminance-weighted, skip negligible taps", 6),
    ("hex histogram-preserving (3 taps + 3 LUT)", 7),
    ("triplanar (3 taps)", 8),
    ("triplanar x hex (9 taps)", 9),
    ("per-pixel procedural stone (0 taps, 3 height evals)", 10),
];

struct Gpu {
    device: wgpu::Device,
    queue: wgpu::Queue,
    info: wgpu::AdapterInfo,
    timestamps: bool,
}

impl Gpu {
    fn new() -> Self {
        let mut desc = wgpu::InstanceDescriptor::new_without_display_handle_from_env();
        desc.backends = wgpu::Backends::from_env().unwrap_or(wgpu::Backends::PRIMARY);
        let instance = wgpu::Instance::new(desc);
        let fallback = std::env::var("WGPU_FORCE_FALLBACK_ADAPTER").is_ok_and(|v| v == "1");
        let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            force_fallback_adapter: fallback,
            compatible_surface: None,
            apply_limit_buckets: false,
        }))
        .expect("no wgpu adapter");
        let offered = adapter.features();
        let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
            label: Some("sampling_cost"),
            required_features: offered
                & (wgpu::Features::TIMESTAMP_QUERY | wgpu::Features::TEXTURE_COMPRESSION_BC),
            ..Default::default()
        }))
        .expect("no wgpu device");
        Self {
            device,
            queue,
            info: adapter.get_info(),
            timestamps: offered.contains(wgpu::Features::TIMESTAMP_QUERY),
        }
    }

    fn read(&self, buf: &wgpu::Buffer) -> Vec<u8> {
        let slice = buf.slice(..);
        slice.map_async(wgpu::MapMode::Read, |r| r.expect("map readback"));
        let _ = self.device.poll(wgpu::PollType::wait_indefinitely());
        let bytes = slice.get_mapped_range().expect("mapped").to_vec();
        buf.unmap();
        bytes
    }

    fn buffer(&self, size: u64, usage: wgpu::BufferUsages) -> wgpu::Buffer {
        self.device.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size,
            usage,
            mapped_at_creation: false,
        })
    }

    fn adapter(&self) -> String {
        format!(
            "{} ({:?}, {})",
            self.info.name, self.info.backend, self.info.driver_info
        )
    }
}

fn texture_desc(
    w: u32,
    h: u32,
    mips: u32,
    format: wgpu::TextureFormat,
    usage: wgpu::TextureUsages,
) -> wgpu::TextureDescriptor<'static> {
    wgpu::TextureDescriptor {
        label: None,
        size: wgpu::Extent3d {
            width: w,
            height: h,
            depth_or_array_layers: 1,
        },
        mip_level_count: mips,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage,
        view_formats: &[],
    }
}

fn copy_info(texture: &wgpu::Texture, mip_level: u32) -> wgpu::TexelCopyTextureInfo<'_> {
    wgpu::TexelCopyTextureInfo {
        texture,
        mip_level,
        origin: wgpu::Origin3d::ZERO,
        aspect: wgpu::TextureAspect::All,
    }
}

/// A BC7 KTX2 file with its whole mip chain (as `ktx transcode --target bc7` writes it).
fn load_bc7(gpu: &Gpu, path: &Path) -> wgpu::Texture {
    let bytes = std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let reader = ktx2::Reader::new(&bytes[..]).expect("parse ktx2");
    let header = reader.header();
    let format = match header.format {
        Some(ktx2::Format::BC7_SRGB_BLOCK) => wgpu::TextureFormat::Bc7RgbaUnormSrgb,
        Some(ktx2::Format::BC7_UNORM_BLOCK) => wgpu::TextureFormat::Bc7RgbaUnorm,
        other => panic!("{}: expected BC7, found {other:?}", path.display()),
    };
    assert!(
        gpu.device
            .features()
            .contains(wgpu::Features::TEXTURE_COMPRESSION_BC),
        "this benchmark needs BC texture support"
    );
    let (w, h) = (header.pixel_width, header.pixel_height.max(1));
    let texture = gpu.device.create_texture(&texture_desc(
        w,
        h,
        header.level_count,
        format,
        wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
    ));
    for (level, data) in reader.levels().enumerate() {
        let blocks_w = (w >> level).max(1).div_ceil(4);
        let blocks_h = (h >> level).max(1).div_ceil(4);
        gpu.queue.write_texture(
            copy_info(&texture, level as u32),
            data.data,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(blocks_w * 16),
                rows_per_image: Some(blocks_h),
            },
            wgpu::Extent3d {
                width: blocks_w * 4,
                height: blocks_h * 4,
                depth_or_array_layers: 1,
            },
        );
    }
    texture
}

fn rgba8(gpu: &Gpu, w: u32, h: u32, texel: impl Fn(u32, u32) -> [u8; 4]) -> wgpu::Texture {
    let mut data = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            data.extend_from_slice(&texel(x, y));
        }
    }
    let texture = gpu.device.create_texture(&texture_desc(
        w,
        h,
        1,
        wgpu::TextureFormat::Rgba8Unorm,
        wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
    ));
    gpu.queue.write_texture(
        copy_info(&texture, 0),
        &data,
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some(w * 4),
            rows_per_image: Some(h),
        },
        wgpu::Extent3d {
            width: w,
            height: h,
            depth_or_array_layers: 1,
        },
    );
    texture
}

/// The eye-level camera every variant shares: 1.7 m above the plane, 9 degrees down, 75 degree
/// horizontal field of view; the grass repeats every 3 m, macro variation spans 9 m.
fn uniforms() -> [f32; 28] {
    let pitch = (-9.0f32).to_radians();
    let tan_x = (75.0f32.to_radians() / 2.0).tan();
    let tan_y = tan_x * HEIGHT as f32 / WIDTH as f32;
    [
        0.0,
        1.7,
        0.0,
        0.0, // eye
        0.0,
        pitch.sin(),
        pitch.cos(),
        0.0, // forward
        1.0,
        0.0,
        0.0,
        0.0, // right
        0.0,
        pitch.cos(),
        -pitch.sin(),
        0.0, // up
        tan_x,
        tan_y,
        3.0,
        9.0, // tan_x, tan_y, repeat (m), macro (m)
        0.0,
        0.0,
        7.0,
        0.5, // origin x/z, seed, hex scale (repeats)
        WIDTH as f32,
        HEIGHT as f32,
        0.0,
        0.0,
    ]
}

struct Plane {
    layout: wgpu::BindGroupLayout,
    pipeline_layout: wgpu::PipelineLayout,
    module: wgpu::ShaderModule,
    views: Vec<wgpu::TextureView>,
    uniforms: wgpu::Buffer,
    target: wgpu::Texture,
}

impl Plane {
    fn new(gpu: &Gpu, textures: &Path) -> Self {
        let albedo = load_bc7(gpu, &textures.join("grass-base.bc7.ktx2"));
        let normal = load_bc7(gpu, &textures.join("grass-normal.bc7.ktx2"));
        let arm = load_bc7(gpu, &textures.join("grass-arm.bc7.ktx2"));
        // Cost stand-ins: an identity 256x1 lookup table (the histogram-preserving inverse
        // transform) and a 256x256 macro-variation texture. Their content does not matter.
        let lut = rgba8(gpu, 256, 1, |x, _| [x as u8; 4]);
        let macro_texture = rgba8(gpu, 256, 256, |x, y| {
            let v = (x.wrapping_mul(2_654_435_761) ^ y.wrapping_mul(40_503)) >> 24;
            [v as u8, v as u8, v as u8, 255]
        });
        let views = [&albedo, &normal, &arm, &lut, &macro_texture]
            .iter()
            .map(|t| t.create_view(&wgpu::TextureViewDescriptor::default()))
            .collect();
        let uniforms_buffer = gpu.buffer(
            std::mem::size_of::<[f32; 28]>() as u64,
            wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        );
        let data: Vec<u8> = uniforms().iter().flat_map(|v| v.to_ne_bytes()).collect();
        gpu.queue.write_buffer(&uniforms_buffer, 0, &data);
        let texture_entry = |binding| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Float { filterable: true },
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        };
        let layout = gpu
            .device
            .create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: None,
                entries: &[
                    wgpu::BindGroupLayoutEntry {
                        binding: 0,
                        visibility: wgpu::ShaderStages::FRAGMENT,
                        ty: wgpu::BindingType::Buffer {
                            ty: wgpu::BufferBindingType::Uniform,
                            has_dynamic_offset: false,
                            min_binding_size: None,
                        },
                        count: None,
                    },
                    texture_entry(1),
                    texture_entry(2),
                    texture_entry(3),
                    wgpu::BindGroupLayoutEntry {
                        binding: 4,
                        visibility: wgpu::ShaderStages::FRAGMENT,
                        ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                        count: None,
                    },
                    texture_entry(5),
                    texture_entry(6),
                ],
            });
        let pipeline_layout = gpu
            .device
            .create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: None,
                bind_group_layouts: &[Some(&layout)],
                immediate_size: 0,
            });
        let module = gpu
            .device
            .create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("sampling-cost"),
                source: wgpu::ShaderSource::Wgsl(COST_SHADER.into()),
            });
        let target = gpu.device.create_texture(&texture_desc(
            WIDTH,
            HEIGHT,
            1,
            wgpu::TextureFormat::Rgba8Unorm,
            wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        ));
        Self {
            layout,
            pipeline_layout,
            module,
            views,
            uniforms: uniforms_buffer,
            target,
        }
    }

    fn bind_group(&self, gpu: &Gpu, anisotropy: u16) -> wgpu::BindGroup {
        let sampler = gpu.device.create_sampler(&wgpu::SamplerDescriptor {
            address_mode_u: wgpu::AddressMode::Repeat,
            address_mode_v: wgpu::AddressMode::Repeat,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::MipmapFilterMode::Linear,
            anisotropy_clamp: anisotropy,
            ..Default::default()
        });
        let view = |i: usize| wgpu::BindingResource::TextureView(&self.views[i]);
        gpu.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &self.layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: self.uniforms.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: view(0),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: view(1),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: view(2),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: wgpu::BindingResource::Sampler(&sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 5,
                    resource: view(3),
                },
                wgpu::BindGroupEntry {
                    binding: 6,
                    resource: view(4),
                },
            ],
        })
    }

    fn pipeline(&self, gpu: &Gpu, variant: u32) -> wgpu::RenderPipeline {
        let constants = [("VARIANT", f64::from(variant))];
        let options = wgpu::PipelineCompilationOptions {
            constants: &constants,
            zero_initialize_workgroup_memory: true,
        };
        gpu.device
            .create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: None,
                layout: Some(&self.pipeline_layout),
                vertex: wgpu::VertexState {
                    module: &self.module,
                    entry_point: Some("vs"),
                    compilation_options: options.clone(),
                    buffers: &[],
                },
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                fragment: Some(wgpu::FragmentState {
                    module: &self.module,
                    entry_point: Some("fs"),
                    compilation_options: options,
                    targets: &[Some(wgpu::ColorTargetState {
                        format: wgpu::TextureFormat::Rgba8Unorm,
                        blend: None,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
    }

    /// GPU milliseconds of the plane pass over `ROUNDS - 1` batches of `FRAMES` (one warm-up).
    fn time(
        &self,
        gpu: &Gpu,
        pipeline: &wgpu::RenderPipeline,
        group: &wgpu::BindGroup,
    ) -> Vec<f64> {
        let queries = gpu.device.create_query_set(&wgpu::QuerySetDescriptor {
            label: None,
            ty: wgpu::QueryType::Timestamp,
            count: FRAMES * 2,
        });
        let size = u64::from(FRAMES * 2 * 8);
        let resolve = gpu.buffer(
            size,
            wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
        );
        let readback = gpu.buffer(
            size,
            wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        );
        let view = self
            .target
            .create_view(&wgpu::TextureViewDescriptor::default());
        let period = f64::from(gpu.queue.get_timestamp_period());
        let mut times = Vec::new();
        for round in 0..ROUNDS {
            let mut encoder = gpu
                .device
                .create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
            for frame in 0..FRAMES {
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: None,
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: Some(wgpu::RenderPassTimestampWrites {
                        query_set: &queries,
                        beginning_of_pass_write_index: Some(frame * 2),
                        end_of_pass_write_index: Some(frame * 2 + 1),
                    }),
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, group, &[]);
                pass.draw(0..3, 0..1);
            }
            encoder.resolve_query_set(&queries, 0..FRAMES * 2, &resolve, 0);
            encoder.copy_buffer_to_buffer(&resolve, 0, &readback, 0, size);
            gpu.queue.submit([encoder.finish()]);
            let bytes = gpu.read(&readback);
            if round == 0 {
                continue;
            }
            for pair in bytes.as_chunks::<16>().0 {
                let start = u64::from_ne_bytes(pair[..8].try_into().expect("8 bytes"));
                let end = u64::from_ne_bytes(pair[8..].try_into().expect("8 bytes"));
                times.push(end.saturating_sub(start) as f64 * period / 1e6);
            }
        }
        times.sort_by(f64::total_cmp);
        times
    }
}

fn bench(textures: &Path, out: Option<&Path>) {
    let gpu = Gpu::new();
    assert!(gpu.timestamps, "this benchmark needs timestamp queries");
    let plane = Plane::new(&gpu, textures);
    let mut rows = Vec::new();
    for anisotropy in [1u16, 16] {
        let group = plane.bind_group(&gpu, anisotropy);
        for &(name, variant) in VARIANTS {
            let pipeline = plane.pipeline(&gpu, variant);
            let t = plane.time(&gpu, &pipeline, &group);
            let (median, p90) = (t[t.len() / 2], t[t.len() * 9 / 10]);
            println!(
                "anisotropy {anisotropy:>2}  {name:<52} median {median:.3} ms  p90 {p90:.3} ms"
            );
            rows.push(format!(
                "{{\"variant\": {variant}, \"name\": \"{name}\", \"anisotropy\": {anisotropy}, \"median_ms\": {median:.4}, \"p90_ms\": {p90:.4}, \"frames\": {}}}",
                t.len()
            ));
        }
    }
    if let Some(out) = out {
        let json = format!(
            "{{\"adapter\": \"{}\", \"resolution\": [{WIDTH}, {HEIGHT}], \"results\": [\n{}\n]}}\n",
            gpu.adapter(),
            rows.join(",\n")
        );
        std::fs::write(out, json).expect("write report");
    }
}

// ---------------------------------------------------------------- CPU reference (f32, no FMA)

/// pcg3d, Jarzynski & Olano, "Hash Functions for GPU Rendering", JCGT 9(3), 2020.
fn pcg3d(v: [u32; 3]) -> [u32; 3] {
    let mut v = v.map(|a| a.wrapping_mul(1_664_525).wrapping_add(1_013_904_223));
    v[0] = v[0].wrapping_add(v[1].wrapping_mul(v[2]));
    v[1] = v[1].wrapping_add(v[2].wrapping_mul(v[0]));
    v[2] = v[2].wrapping_add(v[0].wrapping_mul(v[1]));
    v = v.map(|a| a ^ (a >> 16));
    v[0] = v[0].wrapping_add(v[1].wrapping_mul(v[2]));
    v[1] = v[1].wrapping_add(v[2].wrapping_mul(v[0]));
    v[2] = v[2].wrapping_add(v[0].wrapping_mul(v[1]));
    v
}

fn cell_hash(cx: i32, cy: i32, salt: u32) -> u32 {
    pcg3d([cx as u32, cy as u32, salt])[0]
}

fn gradient(cx: i32, cy: i32, salt: u32, dx: f32, dy: f32) -> f32 {
    const D: f32 = 0.707_106_77;
    let (gx, gy) = match cell_hash(cx, cy, salt) >> 29 {
        0 => (1.0, 0.0),
        1 => (-1.0, 0.0),
        2 => (0.0, 1.0),
        3 => (0.0, -1.0),
        4 => (D, D),
        5 => (-D, D),
        6 => (D, -D),
        _ => (-D, -D),
    };
    gx * dx + gy * dy
}

fn fade(f: f32) -> f32 {
    f * f * f * (f * (f * 6.0 - 15.0) + 10.0)
}

fn gradient_noise(px: f32, py: f32, salt: u32) -> f32 {
    let (flx, fly) = (px.floor(), py.floor());
    let (ix, iy) = (flx as i32, fly as i32);
    let (fx, fy) = (px - flx, py - fly);
    let (ux, uy) = (fade(fx), fade(fy));
    let n00 = gradient(ix, iy, salt, fx, fy);
    let n10 = gradient(ix + 1, iy, salt, fx - 1.0, fy);
    let n01 = gradient(ix, iy + 1, salt, fx, fy - 1.0);
    let n11 = gradient(ix + 1, iy + 1, salt, fx - 1.0, fy - 1.0);
    let a = n00 + (n10 - n00) * ux;
    let b = n01 + (n11 - n01) * ux;
    a + (b - a) * uy
}

fn fbm5(px: f32, py: f32) -> f32 {
    let (mut sum, mut amplitude, mut qx, mut qy) = (0.0f32, 0.5f32, px, py);
    for octave in 0..5u32 {
        sum += amplitude * gradient_noise(qx, qy, 17 + octave);
        qx *= 2.0;
        qy *= 2.0;
        amplitude *= 0.5;
    }
    sum
}

fn worley_f1_squared(px: f32, py: f32) -> f32 {
    let (ix, iy) = (px.floor() as i32, py.floor() as i32);
    let mut best = 9.0f32;
    for y in -1..=1 {
        for x in -1..=1 {
            let (cx, cy) = (ix + x, iy + y);
            let h = pcg3d([cx as u32, cy as u32, 202]);
            let jx = (h[0] >> 8) as f32 * (1.0 / 16_777_216.0);
            let jy = (h[1] >> 8) as f32 * (1.0 / 16_777_216.0);
            let dx = cx as f32 + jx - px;
            let dy = cy as f32 + jy - py;
            best = best.min(dx * dx + dy * dy);
        }
    }
    best
}

/// The ubiquitous `fract(sin(dot(p, (12.9898, 78.233))) * 43758.5453)` shader hash.
fn sine_hash(px: f32, py: f32) -> f32 {
    let v = (px * 12.9898 + py * 78.233).sin() * 43_758.547;
    v - v.floor()
}

/// One probe result, laid out like `Out` in `shaders/sampling-consistency.wgsl` (32 bytes).
#[derive(Clone, Copy)]
struct Probe {
    hash: u32,
    values: [f32; 4], // gradient noise, fBm, sine hash, Worley F1^2
}

fn decode(bytes: &[u8]) -> Probe {
    let word = |i: usize| u32::from_ne_bytes(bytes[i * 4..i * 4 + 4].try_into().expect("4 bytes"));
    Probe {
        hash: word(0),
        values: [1, 2, 3, 4].map(|i| f32::from_bits(word(i))),
    }
}

fn probe_points(n: u32) -> Vec<f32> {
    // Coordinates at three magnitudes (1, 100 and 10 000 lattice units) from the same hash.
    (0..n)
        .flat_map(|i| {
            let h = pcg3d([i, 77, 5]);
            let scale = [1.0f32, 100.0, 10_000.0][(i % 3) as usize];
            [h[0], h[1]].map(|v| (v >> 8) as f32 / 16_777_216.0 * scale - scale * 0.5)
        })
        .collect()
}

fn run_consistency_shader(gpu: &Gpu, points: &[f32]) -> Vec<u8> {
    let n = points.len() / 2;
    let point_bytes: Vec<u8> = points.iter().flat_map(|v| v.to_ne_bytes()).collect();
    let input = gpu.buffer(
        point_bytes.len() as u64,
        wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
    );
    gpu.queue.write_buffer(&input, 0, &point_bytes);
    let size = (n * 32) as u64;
    let output = gpu.buffer(
        size,
        wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
    );
    let readback = gpu.buffer(
        size,
        wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
    );
    let module = gpu
        .device
        .create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("sampling-consistency"),
            source: wgpu::ShaderSource::Wgsl(CONSISTENCY_SHADER.into()),
        });
    let pipeline = gpu
        .device
        .create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: None,
            layout: None,
            module: &module,
            entry_point: Some("main"),
            compilation_options: wgpu::PipelineCompilationOptions::default(),
            cache: None,
        });
    let group = gpu.device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: None,
        layout: &pipeline.get_bind_group_layout(0),
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: input.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: output.as_entire_binding(),
            },
        ],
    });
    let mut encoder = gpu
        .device
        .create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
    {
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
            label: None,
            timestamp_writes: None,
        });
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups((n as u32).div_ceil(64), 1, 1);
    }
    encoder.copy_buffer_to_buffer(&output, 0, &readback, 0, size);
    gpu.queue.submit([encoder.finish()]);
    gpu.read(&readback)
}

fn consistency(out: Option<&Path>) {
    const NAMES: [&str; 4] = [
        "gradient noise (8 fixed gradients)",
        "fBm, 5 octaves",
        "fract(sin(dot)) hash",
        "Worley F1^2 (pcg3d jitter)",
    ];
    let gpu = Gpu::new();
    let n = 1u32 << 18;
    let points = probe_points(n);
    let bytes = run_consistency_shader(&gpu, &points);
    let mut hash_equal = 0u32;
    let mut equal = [0u32; 4];
    let mut max_abs = [0.0f32; 4];
    let mut sine_far = 0u32;
    for (i, chunk) in bytes.as_chunks::<32>().0.iter().enumerate() {
        let (x, y) = (points[2 * i], points[2 * i + 1]);
        let g = decode(chunk);
        let cpu = [
            gradient_noise(x, y, 3),
            fbm5(x, y),
            sine_hash(x, y),
            worley_f1_squared(x, y),
        ];
        hash_equal += u32::from(cell_hash(x.floor() as i32, y.floor() as i32, 12_345) == g.hash);
        for k in 0..4 {
            equal[k] += u32::from(cpu[k].to_bits() == g.values[k].to_bits());
            max_abs[k] = max_abs[k].max((cpu[k] - g.values[k]).abs());
        }
        sine_far += u32::from((cpu[2] - g.values[2]).abs() > 1e-3);
    }
    println!("adapter: {}", gpu.adapter());
    println!("pcg3d hash bit-identical: {hash_equal}/{n}");
    let mut json = format!(
        "{{\"adapter\": \"{}\", \"points\": {n}, \"pcg3d_bit_identical\": {hash_equal}, \"sine_hash_abs_error_above_1e-3\": {sine_far}, \"functions\": [",
        gpu.adapter()
    );
    for k in 0..4 {
        let share = f64::from(equal[k]) / f64::from(n) * 100.0;
        println!(
            "{:<36} bit-identical {:>6}/{n} ({share:6.2} %)  max |cpu - gpu| {:.3e}",
            NAMES[k], equal[k], max_abs[k]
        );
        let _ = write!(
            json,
            "{}{{\"name\": \"{}\", \"bit_identical\": {}, \"max_abs\": {:e}}}",
            if k == 0 { "" } else { ", " },
            NAMES[k],
            equal[k],
            max_abs[k]
        );
    }
    println!("fract(sin) hash |cpu - gpu| > 1e-3: {sine_far}/{n}");
    json.push_str("]}\n");
    if let Some(out) = out {
        std::fs::write(out, json).expect("write report");
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("bench") => bench(
            Path::new(args.get(2).expect("texture directory")),
            args.get(3).map(Path::new),
        ),
        Some("det") => consistency(args.get(2).map(Path::new)),
        _ => eprintln!("usage: sampling_cost bench <texture dir> [out.json] | det [out.json]"),
    }
}
