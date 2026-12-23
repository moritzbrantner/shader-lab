# shader-lab

A Rust + WebGPU laboratory for learning the graphics pipeline through small, inspectable experiments: shaders, buffers, transforms, textures, lighting, and later compute work.

## Scope

Native Rust with `wgpu` and `winit` remains the reference implementation path. GitHub Pages is the companion learning surface: it may use browser WebGPU directly for explanations, small equivalent experiments, WGSL editing, and adapter analysis without hiding the GPU contracts being taught.

The browser path calls WebGPU without a rendering framework. WASM shares the Rust CPU reference with the page that checks your GPU against it.

## Development

```sh
bash scripts/codex-environment.sh setup
cargo test
cargo clippy --all-targets -- -D warnings
cargo fmt --all -- --check
```

Run the website:

```sh
./scripts/build-wasm.sh
cd web
bun install
bun run dev
```

Interactive rendering is a local/canary concern. The required deterministic gate must remain meaningful on machines without a physical GPU.

## Native experiments

```sh
cargo run --example vertex_buffer
cargo run --example gaussian_splat
cargo run --release --example sampling_cost -- bench target/pcg-textures   # after experiments/non-repetitive-generation/fetch-textures.sh
cargo run --release --example sampling_cost -- det
cargo run --example shader_costs   # texture reads per pixel, needs no GPU
```

`sampling_cost` measures anti-repetition texture sampling (tile, macro variation, hex tiling variants, triplanar, per-pixel procedural) on a full-screen ground plane and checks CPU/GPU hash and noise consistency; see [the experiment](docs/experiments/non-repetitive-generation.md).

The Gaussian-splat experiment is intentionally a small 3DGS rendering baseline: projected 3D centers, perspective-scaled Gaussian footprints, deterministic back-to-front alpha compositing, and explicit GPU instance data. Full covariance projection, view-dependent spherical harmonics, large-scene loading, and GPU sorting remain later experiments rather than hidden complexity in the first slice.

## Website

[Shader Lab](https://moritzbrantner.github.io/shader-lab/) has four pages:

- The editor compiles and draws WGSL on your GPU. Its examples are in `shaders/browser/`.
- [One frame](https://moritzbrantner.github.io/shader-lab/explain/) explains the six steps from JavaScript to a pixel.
- [Benchmarks](https://moritzbrantner.github.io/shader-lab/benchmarks/) checks your GPU's math against the CPU and charts what each sampling strategy costs and how much repetition it leaves.
- [Your GPU](https://moritzbrantner.github.io/shader-lab/analysis/) lists limits and features and runs the [unaligned compressed texture experiment](docs/experiments/unaligned-compressed-textures.md).
