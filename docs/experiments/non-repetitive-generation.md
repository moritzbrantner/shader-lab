# Deterministic, non-repetitive procedural generation

Research report and experiment, 2026-12-07. It covers asset-tooling, render-engine, worldgen,
rust-kernels, mmorpg and the other consumers, at their `main` of that day. The CPU harness is
in [`experiments/non-repetitive-generation/`](../../experiments/non-repetitive-generation/),
the GPU benchmark in [`examples/sampling_cost.rs`](../../examples/sampling_cost.rs), and the
figures in [`non-repetitive-generation/`](non-repetitive-generation/).

Each claim carries one of these labels:

| Label | Meaning |
| --- | --- |
| **[E] established** | Published, with the source in [Sources](#sources) |
| **[M] measured** | Measured here; numbers and reproduction steps below |
| **[T] theoretical** | Follows from the maths or a spec, not measured here |
| **[O] open** | Unresolved; needs a measurement or an owner decision |
| **[S] speculative** | A proposal whose benefit hasn't been demonstrated |

## 1. Summary

**Today nothing in the stack prevents repetition, and every surface repeats strictly.**
- **Textures.** Every texture asset-tooling ships tiles exactly at one tile. render-engine and three-lighting read each texture once at `TEXCOORD_0` through a plain trilinear sampler, with no anisotropic filtering, no world-space mapping and no stochastic sampling.
- **Ground.** mmorpg tiles its ground layers every 2–4.5 m across a ~3.8 × 3.0 km region.
- **Trees.** 12,620 of 14,420 trees face yaw 0. 30,900 nature placements use 8 meshes.
- **Placement.** It runs mostly on jittered grids.

The highest-leverage change is small: an **optional sampling mode on render-engine's
`StandardMaterial`**, with the matching three-lighting port. It needs:
- world-space mapping;
- hex tiling with luminance- or height-weighted blending and negligible taps skipped;
- macro variation;
- anisotropic filtering.

**What the measurements show for that sampling mode [M]:**
- It cuts the strongest off-centre autocorrelation peak from 1.0 to 0.02–0.06 on stochastic materials. That matches a non-periodic ground-truth realisation, which scores 0.12.
- Duplicate probe patches drop from 100 % to 0–9 %.
- It costs +0.14 ms on a full-screen 1080p ground plane (RTX 3060 Ti, three BC7 maps, no anisotropic filtering), and +0.44 ms with 16× anisotropic filtering.

**Other findings:**

1. **Macro variation alone doesn't remove repetition [M].** Tinting the tile with low-frequency noise is what mmorpg's vertex tint does today. The autocorrelation peak stays at 0.94–0.997 and 100 % of probe patches still have an exact duplicate. It helps at distance, but it complements stochastic sampling rather than replacing it.
2. **Stochastic tiling suits only stochastic materials [M].** On cobble, planks and the wool weave it cuts stones and boards, and the spectrum moves away from the exemplar's (PSD log-RMSE 0.2–0.5). Structured materials need structure-aware methods: world-space cell layouts with per-cell variation, or corner tiles. Directional materials need constrained rotation and larger cells. Acceptance criteria must therefore be two-sided and specific to each material. Non-periodic reference bark scores 0.53 on the same metric where hex-tiled bark scores 0.10–0.13, because hex tiling chops its furrows.
3. **Strict aperiodicity has no practical advantage [T/E].** Aperiodic tilings are uniformly recurrent: every patch recurs within a bounded distance (Conway's theorem for Penrose tilings). A hashed lattice has a period of 2^32 cells, so no player ever sees it repeat. What matters is how many distinct appearances there are per viewed area, and that no lattice arranges them. Corner and Wang tiles are useful for a different reason: they need **no blending**, which is exactly what structured materials require.
4. **Only integer hashes are bit-exact across devices [M][E].**
   - pcg3d matched in 262,144 of 262,144 cases on NVIDIA/Vulkan and on lavapipe.
   - Float gradient noise without transcendental functions agrees to 1.5e-6 but is bit-identical for only 33 % of points on NVIDIA (fused multiply-add).
   - The common `fract(sin(dot(p, k)) * 43758.5453)` hash differs by more than 1e-3 for 98 % of points on NVIDIA.
   - WGSL explicitly allows either rounding, fusing, reassociation and flushing subnormals to zero.
   - Consequences: identity, placement and anything replicated use integer hashes on integer coordinates. Gameplay geometry stays baked and quantized (mmorpg already does this). Runtime shading needs numerical and perceptual equivalence only.
5. **Order-independent blue noise is achievable [M].** Priority dart throwing with a bounded number of rounds reaches 93 % of Bridson's density (0.590 vs 0.633 points/m² at 1 m spacing), has no spacing violations, and builds bit-identical sets in any chunk order. worldgen's single-candidate Matérn II thinning reaches 57 %. Bridson run per chunk violates the spacing 387 times at chunk seams. Jittered grids leave a lattice spike (22.8, against 9–14 for the others).
6. **Duplicated primitives.**
   - About six value-noise implementations in three hash families in asset-tooling, and three more inside worldgen.
   - rust-kernels' `noise-kernels` is unused and repeats every 256 lattice cells.
   - Four FNV-1a copies.
   - Two normal-Y conventions inside asset-tooling.
   - 32-bit seeds in worldgen: the birthday bound gives a 50 % chance of a collision at about 77,000 keys [T].
7. **Scanned normal maps carry a mean tilt [M].** The shipped grass normal map has a mean tangent slope of (0.09, 0.08), about 7°. A periodic height field can't have one. Random tile rotation turns it into a 16 % change in shading under a low sun. asset-tooling should remove the mean slope at import.
8. **Temporal stability is the next quality limit [E/T].** The engine has no TAA and no specular anti-aliasing. Stochastic sampling adds detail at distance, which makes normal-map shimmer more visible. The fix is filtering the normal distribution (Toksvig, or Kaplanyan et al. 2016) with normal-variance roughness in the mips. It is cheap and belongs with the sampling work.

**The minimum architectural change is no new repository, abstraction layer or service:**
- one optional material field and sampler control in render-engine (plus the three-lighting port);
- a hash/derivation module and a point-process module in rust-kernels;
- sampling metadata and normal de-biasing in asset-tooling's kits;
- hashed variation in mmorpg's presentation.

The issues are listed in [section 13](#13-issues).

## 2. What exists today

### Inventory

| Repository | Relevant capability | Limits for this goal |
| --- | --- | --- |
| **asset-tooling** | Two texture stacks: `surface-textures` (24 presets, integer value noise) and `procedural-materials` (7 families, 36 presets; periodic gradient noise, fBm, Worley, warp). The kit has 6 materials (rock 3 m, cobble 2 m, bark 1.5 m, planks 2 m, linen 0.5 m, wool 0.7 m) at 1024–2048 px in KTX2. Byte-exact, hash-pinned generation. Material evidence: periodicity, seams, normal validity, mips. A fit module: histogram, octave energy. Terrain patches with coordinate-derived detail scatter. Partial regeneration with seed groups. | Every output is strictly periodic. No height channel in the kit. No ground, moss, sand or snow material in the kit, although ground is where repetition is worst. No repetition metric at any scale. Two stacks with different hashes and normal-Y conventions. Blender recipes bake a fixed number of variants. `crag.kit.rock-macro` (a 32 m macro texture) is the only large-scale fix. |
| **render-engine** | `StandardMaterial` (Bevy subset) plus `wear` (per-unit roof hash: the integer seed-derivation precedent). `sample_material` in `lit.wgsl` is the single sampling choke point. Material benchmark and showcase on the procedural kit. ADR 0002: keep prebuilt KTX2, because GPU generation costs about 10× the lit pass. Water: procedural gradient noise plus derivative-based fade. | One plain `textureSample` per map at UV0. Sampler anisotropy is 1. No world, triplanar or stochastic mapping. No detail map or material texture arrays. No camera-relative rendering (f32 world on the GPU). No TAA or specular AA. With water, the material bind layout uses 15 of WebGPU's default 16 sampled textures per stage. |
| **rust-kernels / noise-kernels** | f64 Perlin, simplex 2D–4D, Worley F1/F2 with ids, fBm/billow/ridged, domain warp, curl. Golden tests at 1e-12; Worley checked bit-exactly against brute force. | **Unused** by any consumer. Every field repeats at 256 cells (a `u8` permutation table). No counter-based hash API, no per-octave decorrelation, no f32 or WGSL twin, no Poisson disc. No image statistics. |
| **worldgen** | Hierarchical seeds `derive_seed(parent, domain, label)` (FNV-1a 64 + fmix64, pins and locks, no RNG state). Chunk-order-independent amplification, erosion and scatter with golden hashes. Matérn II scatter with nested LOD subsets. | Its own value noise, three copies. 32-bit seeds. Salted XOR sub-streams share a lattice family. Vertex-colour terrain only (#127 will texture it through render-engine). |
| **mmorpg** | Integer, content-hashed, server-authoritative terrain and colliders. Presentation-only scenery (f64), baked nature placements, near/far terrain tiles, an instanced grass field (web). | Ground layers tile at 2–4.5 m with axis-aligned planar UVs; only vertex tint (±3–10 %) and overlays vary them. 12,620 core trees at yaw 0. Bush variant chosen by `(\|x\|·17 + \|z\|) mod 3`. 3 rock meshes with quarter-turn yaw. 927 fences at 4 yaws. Several separate hashes (splitmix64, a float-input 32-bit hash, FNV). |
| **shader-lab** | Native wgpu and WGSL experiments (this one included). | — |
| **moenarch-foundation, 3d-lab** | No RNG, noise or texture code. Foundation already wraps rust-kernels crates (the priority-queue facade). | — |

### Duplication to retire

| Primitive | Copies today | Proposed single owner |
| --- | --- | --- |
| Integer hash and avalanche (lowbias32, splitmix64, fmix64, pcg) | asset-tooling ×3 (TS) + Python SHA-256; worldgen ×3; mmorpg ×3; render-engine ×4 (WGSL) | rust-kernels hash module with golden vectors; WGSL and TS twins tested against the vectors |
| Value noise | asset-tooling ×~6; worldgen ×3 | rust-kernels noise-kernels (counter-hashed lattice, configurable period) |
| FNV-1a string → seed | asset-tooling ×4; worldgen ×2; mmorpg ×1 | rust-kernels `derive_key` (64-bit, versioned domain tag) |
| Normal from height | asset-tooling ×4, two Y conventions | asset-tooling, one convention (glTF +Y) |
| Point placement | asset-tooling dart throwing + hashed grid; worldgen Matérn II; mmorpg jittered grids and rejection sampling | rust-kernels point processes; worldgen owns ecological rules |

## 3. Mathematically non-periodic is not the same as perceptually non-repetitive

- **Mathematically non-periodic:** no translation T ≠ 0 with f(x + T) = f(x).
- **Perceptually non-repetitive:** within one view, at the scales the viewer resolves, no salient feature recurs often or regularly enough to be detected. Detection is easiest when duplicates form a lattice.

**Strict aperiodicity is neither necessary nor sufficient [T/E]:**
- **Not sufficient.** Aperiodic tilings (Penrose, Wang aperiodic sets, the 2023 "hat" monotile) are uniformly recurrent: any patch reappears within roughly twice its diameter (Conway's theorem). With a small tile set, the tile contents recur densely. Wang-tile texturing with 8–16 tiles shows the same tiles everywhere, merely without a lattice (Cohen et al. 2003; Lagae & Dutré 2006).
- **Not necessary.** A random tiling keyed by a 32-bit integer hash has a period of 2^32 cells. At 1.5 m hex cells that is 6.4 million km. Visually it is indistinguishable from an aperiodic one.

**What does matter:**
1. **No lattice arrangement of repeated content.** The autocorrelation peak and the spectral spike share measure this.
2. **How many distinct appearances exist per viewed area,** at every scale the viewer resolves. The duplicate-patch rate measures this.
3. **Identity: the result should still read as the same material.** Histogram distance, contrast, spectral distance and structural checks measure this.

The measurements bear this out [M]:
- Macro variation leaves the duplicate-patch rate at 100 %, because normalised cross-correlation ignores brightness and contrast. It still reduces visible repetition at distance by masking low frequencies. That is a perceptual effect our metrics don't capture [O].
- Hex tiling with hashed offsets removes both the lattice and the duplicates.

**Where tile-based aperiodic schemes still help:**
- **Corner or Wang tiles** are worth having for **structured materials** (cobble, flagstones, roof tiles, bricks), because neighbouring tiles join without blending. Their limited content is offset by per-cell variation [S].
- **Recursive Wang tiles** (Kopf et al. 2006) remain a valid way to make blue-noise point sets in constant memory. Hashed priority dart throwing (section 6) reaches the same goal with no precomputation.

## 4. Algorithms compared

| Technique | Solves | Cost per pixel (measured where marked) | Determinism | Failure modes | Verdict |
| --- | --- | --- | --- | --- | --- |
| Plain repeat | — | 1 tap per map; 0.158 ms [M] | exact | lattice at the repeat | baseline |
| Macro variation (ALU fBm or small texture) | perceived repetition at distance | +0.015 ms ALU, +0.028 ms texture [M] | numerical | doesn't remove duplicates (ACF 0.94–0.997) [M] | always on for natural ground; complement |
| Detail map (second, higher-frequency map) | close-up resolution | +1 tap per map | exact | its own lattice at small scale | for close-up materials, not for repetition |
| Texture bombing (Glanville 2004) | sprite placement | 4 cells × taps | integer hash | mip seams at cell borders unless gradients are explicit; contrast loss | decals and sprites only (pebbles, leaves) |
| Index offset, 2 taps (Quilez, technique 3) | breaks the lattice cheaply | +0.154 ms [M] | numerical | only k offsets, so duplicates stay (ACF 0.42–0.71, dup 39–100 %) [M] | **dominated** by hex with tap skipping |
| Hex tiling, linear blend | lattice and duplicates | +0.35 ms [M] | integer hash | contrast 0.69–0.74, histogram W1 0.19–0.31 [M] | don't use |
| **Hex tiling, luminance- or height-weighted** (Mikkelsen 2022), **taps skipped** | lattice, duplicates, contrast | **+0.141 ms** (aniso 1), +0.44 ms (aniso 16) [M] | integer hash | sharper blends raise high-frequency energy (×1.0–6.0) at hex edges [M]; low-frequency structure larger than a cell is lost | **default for stochastic materials** |
| Hex tiling, histogram-preserving (Heitz & Neyret 2018; Burley 2019) | the above, with exact histograms | +0.368 ms; 3 taps + 3 lookup-table taps, no skipping [M] | integer hash | needs a Gaussianised texture and inverse lookup table per material (pipeline cost); mips need per-level lookup tables; contrast 1.01–1.15 [M] | optional for high-contrast stochastic materials [O] |
| Triplanar | stretching on steep geometry | 3 projections: +0.29 ms; with hex 9 taps: +1.13 ms (aniso 1), +2.64 ms (aniso 16) [M] | exact | blend zones; triple cost | cliffs and steep terrain only, with dominant-axis skipping [S] |
| Per-pixel procedural (stone: fBm + Worley) | everything, any resolution | 1.05 ms, no AA [M]; about 10× the lit pass (ADR 0002) | numerical | aliasing, cost, no BC compression | offline bake only (ADR 0002 stands); runtime only for very cheap ALU layers |
| Wang / corner tiles (Cohen 2003; Lagae & Dutré 2006) | lattice, without blending | 1 tap + tile-index lookup [T] | integer hash | small tile set recurs; needs tile-aware generation | **structured materials** [S] |
| Gabor / phasor noise (Lagae 2009; Tricard 2019) | controllable anisotropic stochastic detail | tens of kernel evaluations per pixel [E] | numerical | cost | offline generation of directional patterns (ripples, grain) [S] |
| Example-based synthesis (quilting, texture optimisation, neural) | large non-repetitive bakes | offline only | depends on the method; neural seeded generation is unverified [E] | ML dependencies; licensing | not needed while the procedural recipes exist [S] |
| Virtual texturing (Far Cry 4 adaptive virtual textures) | unique texels everywhere | streaming and page-table infrastructure [E] | — | major engine project | not justified by current scenes [S] |

**Pareto front for runtime sampling [M]** (RTX 3060 Ti, 1080p full-screen plane, three BC7 maps):
- plain repeat;
- plain repeat + ALU macro variation;
- **hex weighted with tap skipping (+ macro)**;
- hex histogram-preserving.

The 2-tap index offset is beaten on both quality and cost by hex with tap skipping. Linear-blend hex is beaten by weighted hex. Triplanar × hex is the most expensive mode and should be confined to steep surfaces.

## 5. Materials

### Material classes and recipes

The class, not the material name, decides the sampler. A kit declares each material's class and the parameters below. The engine stays generic and the recipe stays data.

| Class | Examples | Runtime sampling | Rotation | Variation sources |
| --- | --- | --- | --- | --- |
| Stochastic, isotropic | grass, moss, dirt, mud, gravel, sand (flat), plaster, snow (fresh), rock face micro-detail | hex, weighted by height (alpha) or luminance; cell ≥ the largest in-texture feature | free | macro variation 5–20 m; wetness, moss and dust fields from consumers; detail normal close up |
| Stochastic, directional | bark, wood grain, rippled sand, wind-packed snow, sedimentary strata, brushed or worn leather | hex with offsets only, or a 180° flip; larger cells along the grain | none, flip, or along a smooth world-space direction field (wind, trunk axis, strata dip) | age and weathering masks; along-grain colour drift |
| Cellular or structured | cobble, flagstones, brick, roof tiles, planks | **no blending across elements**: world-space cell layout (running bond, Voronoi) with a hashed per-cell id that selects an exemplar sub-region, tint, roughness and height offset; or corner tiles | per cell, constrained | per-cell wear, moss in joints by AO, displaced or missing elements |
| Periodic micro-structure + stochastic overlay | linen, wool, woven fabric, knitted surfaces | keep the weave periodic (intentional); sample stains, slubs, fading and pilling as a separate hex-tiled overlay | free for the overlay | dirt and wear masks by curvature and AO |
| Procedural surfaces | water, ice, caustics | already procedural in render-engine (`water.wgsl`); its lattice wraps at 256 cells | — | flow fields, foam from depth |

### Evidence

![Texture space](non-repetitive-generation/fig1-texture-space.jpg)

*Figure 1. 8 × 8 repeats at constant texel density; seed 0 shown, metrics over 5 seeds.
Columns: tile, tile + macro, 2-tap index offset, hex histogram-preserving, hex
luminance-weighted, and a non-periodic ground truth where available.*

Experiment 1 [M]: mean ± standard deviation over 5 seeds, 768² px, 96 px per repeat, 24 probe
patches. The hex lattice scale is 0.5 repeat here and in the renders; experiment 1b below
motivates 1 repeat as the default. τ (the duplicate threshold) is the 95th percentile of the exemplar's own maximum
normalised cross-correlation (NCC) with lattice offsets excluded. A structured exemplar
therefore gets a higher bar.

Sampler names as in `pcg_lab.SAMPLERS`:
- `tile+macro`: tile with macro variation.
- `iq-2tap`: 2-tap index offset.
- `hex-linear`, `hex-hpb`, `hex-mikkelsen`: hex tiling with linear, histogram-preserving and luminance-weighted blending.

For the synthetic materials, contrast, W1 and PSD are measured against the non-periodic reference. That reference is point-sampled, so its spectrum is slightly aliased; read those PSD values as indicative.

| Material | Sampler | n | ACF peak | Spike share | Dup. patches | Contrast | Hist. W1 | PSD log-RMSE | HF energy |
|---|---|---|---|---|---|---|---|---|---|
| stone.rock | tile | 1 | 1.000 | 1.000 | 1.00 | 1.00 | 0.000 | 0.000 | 1.00 |
| stone.rock | tile+macro | 5 | 0.961 ± .005 | 0.925 ± .005 | 1.00 ± .00 | 1.04 ± .01 | 0.041 ± .013 | 0.004 ± .003 | 0.99 ± .01 |
| stone.rock | iq-2tap | 5 | 0.424 ± .028 | 0.366 ± .043 | 0.92 ± .03 | 0.89 ± .00 | 0.100 ± .005 | 0.232 ± .030 | 1.87 ± .32 |
| stone.rock | hex-linear | 5 | 0.036 ± .003 | 0.000 ± .000 | 0.05 ± .02 | 0.71 ± .00 | 0.247 ± .003 | 0.413 ± .007 | 2.74 ± .09 |
| stone.rock | hex-hpb | 5 | 0.036 ± .003 | 0.000 ± .000 | 0.09 ± .07 | 1.01 ± .00 | 0.090 ± .016 | 0.278 ± .008 | 2.60 ± .09 |
| stone.rock | hex-mikkelsen | 5 | 0.032 ± .002 | 0.000 ± .000 | 0.01 ± .02 | 0.94 ± .00 | 0.054 ± .003 | 0.379 ± .010 | 5.68 ± .25 |
| wood.bark.oak | tile | 1 | 1.000 | 1.000 | 1.00 | 1.00 | 0.000 | 0.000 | 1.00 |
| wood.bark.oak | tile+macro | 5 | 0.997 ± .001 | 0.989 ± .002 | 1.00 ± .00 | 1.01 ± .01 | 0.025 ± .020 | 0.009 ± .004 | 1.00 ± .00 |
| wood.bark.oak | iq-2tap | 5 | 0.447 ± .039 | 0.586 ± .026 | 0.99 ± .02 | 0.90 ± .01 | 0.109 ± .007 | 0.253 ± .027 | 0.79 ± .11 |
| wood.bark.oak | hex-linear | 5 | 0.056 ± .006 | 0.169 ± .004 | 0.00 ± .00 | 0.71 ± .00 | 0.288 ± .001 | 0.333 ± .000 | 1.15 ± .04 |
| wood.bark.oak | hex-hpb | 5 | 0.060 ± .006 | 0.147 ± .002 | 0.00 ± .00 | 1.07 ± .00 | 0.076 ± .002 | 0.340 ± .004 | 1.17 ± .05 |
| wood.bark.oak | hex-mikkelsen | 5 | 0.051 ± .005 | 0.057 ± .002 | 0.00 ± .00 | 0.94 ± .00 | 0.060 ± .001 | 0.254 ± .004 | 1.56 ± .05 |
| cloth.wool | tile | 1 | 1.000 | 1.000 | 1.00 | 1.00 | 0.000 | 0.000 | 1.00 |
| cloth.wool | tile+macro | 5 | 0.939 ± .017 | 0.791 ± .071 | 1.00 ± .00 | 1.16 ± .07 | 0.631 ± .180 | 0.026 ± .008 | 0.99 ± .02 |
| cloth.wool | iq-2tap | 5 | 0.595 ± .044 | 0.738 ± .031 | 1.00 ± .00 | 0.88 ± .02 | 0.115 ± .021 | 0.222 ± .036 | 1.29 ± .22 |
| cloth.wool | hex-linear | 5 | 0.295 ± .004 | 0.165 ± .002 | 0.00 ± .00 | 0.69 ± .00 | 0.257 ± .002 | 0.442 ± .009 | 1.95 ± .05 |
| cloth.wool | hex-hpb | 5 | 0.300 ± .004 | 0.157 ± .002 | 0.00 ± .00 | 1.15 ± .00 | 0.124 ± .003 | 0.320 ± .009 | 1.90 ± .04 |
| cloth.wool | hex-mikkelsen | 5 | 0.210 ± .004 | 0.081 ± .002 | 0.00 ± .00 | 0.92 ± .00 | 0.082 ± .005 | 0.368 ± .011 | 2.57 ± .04 |
| stone.cobble | tile | 1 | 1.000 | 1.000 | 1.00 | 1.00 | 0.000 | 0.000 | 1.00 |
| stone.cobble | tile+macro | 5 | 0.998 ± .000 | 0.995 ± .001 | 1.00 ± .00 | 1.00 ± .01 | 0.011 ± .007 | 0.027 ± .003 | 1.00 ± .00 |
| stone.cobble | iq-2tap | 5 | 0.456 ± .038 | 0.404 ± .034 | 1.00 ± .00 | 0.90 ± .01 | 0.115 ± .007 | 0.191 ± .023 | 0.88 ± .03 |
| stone.cobble | hex-linear | 5 | 0.022 ± .001 | 0.000 ± .000 | 0.00 ± .00 | 0.71 ± .00 | 0.309 ± .002 | 0.287 ± .008 | 0.94 ± .02 |
| stone.cobble | hex-hpb | 5 | 0.021 ± .002 | 0.000 ± .000 | 0.00 ± .00 | 1.09 ± .00 | 0.122 ± .004 | 0.530 ± .008 | 0.88 ± .02 |
| stone.cobble | hex-mikkelsen | 5 | 0.017 ± .001 | 0.000 ± .000 | 0.00 ± .00 | 0.94 ± .00 | 0.066 ± .002 | 0.348 ± .009 | 1.03 ± .03 |
| wood.planks.oak | tile | 1 | 1.000 | 1.000 | 1.00 | 1.00 | 0.000 | 0.000 | 1.00 |
| wood.planks.oak | tile+macro | 5 | 0.987 ± .002 | 0.967 ± .006 | 1.00 ± .00 | 1.02 ± .01 | 0.037 ± .016 | 0.013 ± .002 | 0.98 ± .01 |
| wood.planks.oak | iq-2tap | 5 | 0.711 ± .005 | 0.786 ± .033 | 0.39 ± .09 | 0.87 ± .01 | 0.082 ± .003 | 0.141 ± .017 | 0.94 ± .09 |
| wood.planks.oak | hex-linear | 5 | 0.484 ± .006 | 0.456 ± .005 | 0.00 ± .00 | 0.69 ± .00 | 0.193 ± .003 | 0.293 ± .012 | 1.17 ± .05 |
| wood.planks.oak | hex-hpb | 5 | 0.459 ± .005 | 0.398 ± .007 | 0.00 ± .00 | 0.88 ± .00 | 0.250 ± .005 | 0.209 ± .004 | 0.91 ± .05 |
| wood.planks.oak | hex-mikkelsen | 5 | 0.341 ± .005 | 0.290 ± .006 | 0.00 ± .00 | 0.91 ± .00 | 0.056 ± .003 | 0.196 ± .008 | 1.38 ± .05 |
| synthetic.rock | non-periodic reference | 1 | 0.119 | 0.081 | 0.08 | 1.00 | 0.000 | 0.000 | – |
| synthetic.rock | tile | 1 | 1.000 | 1.000 | 1.00 | 1.05 | 0.054 | 0.416 | 0.81 |
| synthetic.rock | tile+macro | 5 | 0.990 ± .005 | 0.954 ± .022 | 1.00 ± .00 | 1.09 ± .01 | 0.141 ± .041 | 0.393 ± .003 | 0.80 ± .00 |
| synthetic.rock | iq-2tap | 5 | 0.496 ± .055 | 0.395 ± .043 | 0.86 ± .03 | 0.93 ± .02 | 0.065 ± .016 | 0.332 ± .011 | 0.63 ± .09 |
| synthetic.rock | hex-linear | 5 | 0.037 ± .002 | 0.000 ± .000 | 0.00 ± .00 | 0.74 ± .00 | 0.226 ± .003 | 0.395 ± .005 | 1.69 ± .05 |
| synthetic.rock | hex-hpb | 5 | 0.036 ± .003 | 0.000 ± .000 | 0.01 ± .02 | 1.05 ± .00 | 0.058 ± .004 | 0.220 ± .002 | 1.83 ± .08 |
| synthetic.rock | hex-mikkelsen | 5 | 0.034 ± .003 | 0.000 ± .000 | 0.00 ± .00 | 0.99 ± .00 | 0.029 ± .004 | 0.371 ± .003 | 6.02 ± .19 |
| synthetic.bark | non-periodic reference | 1 | 0.532 | 0.629 | 0.00 | 1.00 | 0.000 | 0.000 | – |
| synthetic.bark | tile | 1 | 1.000 | 1.000 | 1.00 | 1.01 | 0.187 | 0.416 | 0.30 |
| synthetic.bark | tile+macro | 5 | 0.971 ± .013 | 0.863 ± .060 | 1.00 ± .00 | 1.11 ± .04 | 0.146 ± .049 | 0.416 ± .001 | 0.30 ± .00 |
| synthetic.bark | iq-2tap | 5 | 0.502 ± .031 | 0.682 ± .023 | 1.00 ± .00 | 0.90 ± .01 | 0.200 ± .004 | 0.350 ± .010 | 0.78 ± .23 |
| synthetic.bark | hex-linear | 5 | 0.129 ± .003 | 0.280 ± .005 | 0.00 ± .00 | 0.72 ± .01 | 0.305 ± .003 | 0.474 ± .009 | 1.30 ± .07 |
| synthetic.bark | hex-hpb | 5 | 0.133 ± .004 | 0.279 ± .005 | 0.00 ± .00 | 1.03 ± .01 | 0.157 ± .015 | 0.229 ± .005 | 1.37 ± .08 |
| synthetic.bark | hex-mikkelsen | 5 | 0.095 ± .058 | 0.113 ± .003 | 0.00 ± .00 | 0.95 ± .01 | 0.185 ± .011 | 0.261 ± .011 | 1.80 ± .10 |

How to read it:
- **ACF peak:** the highest normalised autocorrelation outside three correlation lengths.
- **Spike share:** the fraction of spectral power in bins 25× above their annulus median.
- **Dup. patches:** the share of probes whose best match elsewhere exceeds τ.
- **Contrast:** standard deviation relative to the plain repeat.
- **Hist. W1:** quantile distance in units of the reference standard deviation.
- **PSD log-RMSE:** Welch radial spectrum at one-repeat windows, in log10 units.
- **HF energy:** the share of energy above 0.25 of Nyquist, relative to the reference.

What the table shows [M]:
- **Stochastic materials** (stone.rock, synthetic rock): hex reaches the ground truth's repetition level. The ground truth scores ACF 0.12 and 8 % duplicates; hex scores ACF 0.03–0.04 and 0–9 %. Contrast: linear 0.71–0.74, histogram-preserving 1.01–1.05, luminance-weighted 0.94–0.99.
- **Structured materials:** hex lowers the ACF peak on cobble to 0.02, but figure 1 shows the stones cut and blended into gravel. On planks the ACF stays at 0.34–0.48, because the board layout is periodic by design, but boards lose continuity. A low ACF on a structured material is an identity failure, not a success.
- **Directional materials:** the non-periodic synthetic bark scores ACF 0.53 (furrows are long), while hex scores 0.10–0.13, because hex cells cut the furrows. The kit bark itself scores 0.05–0.06 with hex, against 1.0 tiled. Acceptance therefore needs a band calibrated on a non-periodic reference, not a ceiling.

Hex cell size, experiment 1b on the synthetic rock (3 Worley cells per repeat) [M]:
- Setup:
  - Lattice scale s in repeats: triangle edge s/(2√3), hexagon diameter ≈ 0.58 s.
  - 3 seeds.
  - Reference: a non-periodic realisation of the same process, area-averaged from a 2× supersampled evaluation.
  - τ = 0.939.

| Sampler | Lattice scale | ACF peak | Dup. patches | PSD log-RMSE vs reference | Hist. W1 vs reference |
| --- | --- | --- | --- | --- | --- |
| non-periodic reference | – | 0.120 | 0.083 | 0 | 0 |
| hex, histogram-preserving | 0.25 | 0.028 ± .002 | 0.000 | 0.460 ± .002 | 0.062 ± .002 |
| hex, histogram-preserving | 0.5 | 0.037 ± .003 | 0.000 | 0.183 ± .003 | 0.059 ± .003 |
| hex, histogram-preserving | **1.0** | 0.042 ± .001 | 0.000 | **0.137 ± .002** | 0.059 ± .004 |
| hex, histogram-preserving | 2.0 | 0.055 ± .002 | 0.056 ± .020 | 0.137 ± .005 | 0.059 ± .005 |
| hex, luminance-weighted | 0.25 | 0.025 ± .003 | 0.000 | 0.833 ± .001 | 0.027 ± .006 |
| hex, luminance-weighted | 0.5 | 0.033 ± .002 | 0.000 | 0.405 ± .002 | 0.030 ± .001 |
| hex, luminance-weighted | **1.0** | 0.044 ± .001 | 0.014 ± .020 | **0.217 ± .003** | 0.038 ± .006 |
| hex, luminance-weighted | 2.0 | 0.046 ± .002 | 0.278 ± .020 | 0.212 ± .002 | 0.033 ± .004 |

How the lattice scale trades off [M]:
- **Smaller cells** chop features: spectral distance grows 3–4× from s = 1 to s = 0.25.
- **Larger cells** bring whole exemplar regions back: duplicates exceed the reference's 8 % at s = 2 with luminance weighting (28 %).
- **s ≈ 1 repeat is the default.**
- **The two blends trade off differently at s = 1:**
  - Histogram-preserving is closer to the reference spectrum (0.137 vs 0.217).
  - Luminance-weighted is closer in histogram (W1 0.038 vs 0.059).

Coherence between channels [T]:
- Every channel is sampled with the same transformed UVs and the same blend weights.
- Tangent-space normals are rotated back by each tap's angle (`fetch_rot` in `shaders/sampling-cost.wgsl`; Mikkelsen blends derivatives).
- Weights come from height when the kit ships it (greyhaven-terrain already stores height in base-colour alpha), so albedo, normal and roughness switch together.
- Histogram-preserving blending transforms each channel's histogram separately but keeps shared weights, so feature positions stay coherent.
- Not measured here [O]: cross-channel correlation preservation, e.g. albedo luminance against roughness before and after.

Scales:
- **Macro (5–100 m):** environmental fields (moisture, slope, curvature or AO, aspect, biome, water distance). Consumers own them (worldgen, mmorpg). They become layer weights and tints.
- **Meso (0.5–5 m):** hex tiling, or the cell structure for structured materials.
- **Micro (< 0.5 m):** a detail normal/roughness map tiled at small scale. Repetition at that scale is below what the viewer resolves beyond a few metres [T].

The grass normal map's mean tilt [M]:
- `greyhaven.terrain.grass` (Poly Haven `forrest_ground_01`) has a mean normal of (0.090, 0.083, 0.934), i.e. ~7° average tilt.
- Under the fixed sun, random rotation darkens the ground by 16 % (aerial: mean luminance 0.307 → 0.256–0.262). The cause is the bias removal, not the sampler.
- With the mean slope removed (experiment 2b), the mean normal becomes (0.0001, 0.0005). Mean ground luminance then agrees across samplers within 3 %: aerial tile 0.273, tile + macro 0.272, histogram-preserving 0.265, weighted 0.272.
- The biased map had made the plain tile 12 % brighter than its de-biased self (0.307 against 0.273).
- `rock` (0.014, −0.011) and `stone.cobble` (−0.001, 0.000) are unbiased.

## 6. Geometry and placement

**Where clones come from today, in mmorpg [M, from code]:**
- **Orientation:** collider-derived trees all at yaw 0 (12,620 of 14,420).
- **Silhouette:** 2 tree meshes for ~14k trees; 3 bush meshes for ~16k bushes; 3 rock blocks.
- **Arrangement:** jittered grids at 4.5 m and 6–13 m; fences at 4 yaws.
- **Proportions:** non-uniform tree scale (x/z 0.64–1.29, y 0.75–2.06) already exists and is good.

**Variation axes, by family:**

| Family | Vary | Constrain |
| --- | --- | --- |
| Trees | species mix from fields; yaw (hashed, continuous); height and crown scale within allometric bounds; lean ≤ 3–5°; per-instance tint (season, health); several silhouettes per species | upright trunks; crown asymmetry toward light or slope; forest-edge density |
| Rocks and boulders | mesh variant; full 3D rotation for rounded rocks, yaw plus slope alignment for flat ones; burial depth; moss by up-facing normal × moisture | sit on the slope; clusters below cliffs (talus); sizes graded downslope |
| Bushes and grass | variant and yaw hashed per instance; clustering (Thomas process) modulated by moisture and light; colour and height variation | avoid paths and water; species exclusion |
| Buildings | modular kit pieces chosen by a grammar (CGA-style, Müller 2006) with hashed per-module variants, weathering masks and age | structural constraints (supports, roof pitch), authored footprints |
| Cliffs | crag kit modules with per-variant UV offset (exists), macro texture (exists), triplanar for steep faces | strata direction consistent along a cliff |

**Measured placement processes** (experiment 3, 64 m square, 1 m minimum spacing, seed 11) [M]:

![Placement](non-repetitive-generation/fig7-placement.png)

| Process | Points/m² | NN min (m) | NN mean (m) | NN CV | Pairs < 1 m | Lattice spike | Chunk-order invariant |
| --- | --- | --- | --- | --- | --- | --- | --- |
| white noise | 0.635 | 0.026 | 0.641 | 0.527 | 2223 | 9.4 | – |
| jittered grid (mmorpg-style, ±0.45 of 1.25 m) | 0.635 | 0.165 | 0.831 | 0.293 | 1936 | **22.8** | – |
| Matérn II, 1 candidate per cell (worldgen today) | **0.362** | 1.001 | 1.248 | 0.164 | 0 | 11.9 | yes |
| **priority dart throwing, 4 candidates per cell, 8 rounds** | **0.590** | 1.000 | 1.101 | 0.086 | 0 | 13.7 | **yes** (2415 = 2415, bit-identical) |
| Bridson, sequential, whole region | 0.633 | 1.000 | 1.086 | 0.079 | 0 | 12.8 | no (sequential stream) |
| Bridson per 16 m chunk, independent | 0.661 | 0.074 | 1.027 | 0.173 | **387** | 10.4 | no |
| Thomas clusters (8 m parents, σ 1.6 m) + 0.6 m thinning | 0.058 | 0.604 | 1.515 | 0.605 | 0 (vs 0.6 m) | 13.8 | yes |

Notes:
- **Lattice spike** is the maximum of the point periodogram, excluding DC. White noise sets the floor at about 9; the jittered grid's 22.8 is its row structure.
- **Rounds:** no candidate was left undecided after 8 rounds.
- **Run time:** priority dart throwing took 4.6 s and Bridson 11.7 s on 64 × 64 m. Both are interpreted Python, so the times are only comparative.

How the bounded-rounds priority dart throwing works:
- Each global cell (side r/√2) gets 4 hashed candidates with hashed priorities.
- In each of at most 8 rounds, an undecided candidate is accepted when no undecided or accepted conflicting neighbour has a higher priority. Neighbours of accepted candidates are then rejected.
- A candidate's fate depends only on candidates within (rounds + 1) · r. A chunk evaluated with that halo is therefore exactly the corresponding part of the whole set, in any order.
- It is the parallel-friendly "greedy maximal independent set by priority" (Blelloch et al. 2012). Using it here for Poisson-disc sampling is our construction [S, now measured].
- Clustering (Thomas process + thinning) is equally order-independent [M]. It provides the ecological clumping that blue noise alone lacks.

**Compact recipes versus stored assets [E/M/S]:**
- The procedural kit's maps are 1.1–4.2 MB per material in KTX2, against a recipe of a few hundred bytes. render-engine measured runtime generation and kept prebuilt KTX2 (ADR 0002).
- The workable hybrid is to version recipes and seeds in Git, bake outputs in CI (asset-tooling's rolling releases already do this), and vary them at runtime cheaply: sampling, tints, per-instance parameters.
- mmorpg's own rule (offline generation for gameplay geometry, runtime only for small cosmetic detail; mmorpg#1392) is consistent with this.
- More mesh variants per family pay off more than more seeds per mesh. 2–3 silhouettes per species is the visible floor today [S].

## 7. Determinism and spatial consistency

### Three levels of "the same"

| Level | Meaning | Required for | How |
| --- | --- | --- | --- |
| **Bitwise** | identical bits on every machine | object existence and identity, variant choice, IDs, collision and gameplay geometry, anything hashed into content revisions or sent over the network | integer-only hashes on integer or quantized coordinates (`pcg3d`, `lowbias32`, `splitmix64`/`fmix64`); offline f64 work quantized before use (mmorpg i32 cm, worldgen mm heights); versioned algorithms with golden vectors |
| **Numerical** | bounded error (e.g. ≤ 1e-5 absolute in noise) | runtime shading inputs: noise, macro fields, blend weights | float noise on the GPU is fine. Discrete decisions must not depend on float thresholds; when one does (grass density threshold), hash the decision from integers, or accept per-device flicker for cosmetic-only content |
| **Perceptual** | the same appearance | WebGL 2 vs WebGPU vs native; Bevy oracle parity | FLIP thresholds (render-engine D3) |

Measured consistency [M] (2^18 probe points at three coordinate magnitudes, CPU f32 without FMA against the GPU):

| Function | NVIDIA RTX 3060 Ti (Vulkan) | lavapipe (LLVM 22) |
| --- | --- | --- |
| `pcg3d` integer hash | 100 % bit-identical | 100 % |
| gradient noise (8 fixed gradients, no transcendental functions) | 33.1 % bit-identical, max abs error 1.5e-6 | 90.6 %, 1.8e-7 |
| fBm, 5 octaves | 21.0 %, 8.3e-7 | 77.8 %, 8.9e-8 |
| Worley F1² (pcg3d jitter) | 89.1 %, 1.2e-7 | 100 %, 0 |
| `fract(sin(dot(p, (12.9898, 78.233))) * 43758.5453)` | 2.1 %; 97.8 % differ by > 1e-3 | 85.9 %; 9.3 % differ by > 1e-3 |

These match the WGSL spec (§15.7) [E]: correctly rounded means either neighbour, `fma` may run unfused and `a*b+c` may fuse, implementations may reassociate, and `sin` is only bounded on [−π, π]. three.js's MaterialX hex-tiling node uses a float `fract` hash, which is not bit-stable by the same argument [E/T].

### Order independence, parallelism, chunks

**Counter-based keys only.** Every random decision is `hash(seed_key, integer coordinates or stable id, stream)`; never a stream consumed in enumeration order.
- worldgen's `derive_seed` and asset-tooling's seed groups (#139) already follow this.
- mmorpg's scenery `Rng` is counter-based but sequential inside a feature.

**Keys must be world keys, not chunk keys [M]:**
- Seeding the hex lattice per 12 m chunk raises the gradient on chunk borders to 1.43× the mean.
- Keying it by world cell gives 1.02×.

**Neighbourhood processes need bounded dependencies plus a halo:**
- Matérn II, bounded-rounds dart throwing and Thomas clusters were all bit-identical in shuffled chunk order [M].
- Bridson per chunk is not [M].

**LOD:** coarser levels are nested subsets of finer ones (worldgen scatter does this). Instance cross-fades use the instance hash for dithering (mmorpg `lod.rs`).

### Large worlds

f32 spacing is 1.95 mm at 16 km and 15.6 mm at 131 km. A 1024 px texture over 3 m has 2.9 mm texels. The CPU render with f32 world positions shows visible blocky quantization at +131 km and subtle degradation at +16 km [M].

![Precision](non-repetitive-generation/fig6-precision.jpg)

mmorpg's atlas spans ±12 km. render-engine computes `clip_from_world * (world_from_local * pos)` in f32 with no camera-relative path.

Recommendation [E/T]:
- Camera-relative rendering, i.e. translated world space (UE5 Large World Coordinates).
- Texture-space origins per chunk, computed on the CPU in f64 or integers: `uv = fract64(chunk_origin / repeat) + local / repeat`.
- For hashed lattices, the integer cell offset of the chunk passed as i32 plus a local f32 coordinate.

### Authored overrides, versions, temporal stability

**Precedence:** authored > locked or accepted generated output > freshly generated.
- worldgen already has pins and locks; asset-tooling has preserve locks (#139); mmorpg adopts reviewed artifacts (#1392).
- Generation is a pure function of `(recipe version, key, coordinates)`. Overrides are explicit layers (exclusion masks, pinned objects) applied after it, never edits to the random stream.

**Algorithm changes** bump a version in the domain tag of the key derivation. Old content stays reproducible from the old version.

**Temporal stability:**
- World-keyed hashing is static under camera motion.
- Instability comes from aliasing: specular from normal maps, sub-pixel detail. It needs anisotropic filtering, normal-variance roughness in the mips (Toksvig; Kaplanyan et al. 2016) and, later, TAA.
- Water already fades noise scales by pixel footprint and moves the lost slope into roughness. That is the template.

## 8. Rendering and performance

GPU time of one full-screen 1920 × 1080 ground plane [M]:
- RTX 3060 Ti, Vulkan, driver 595.99, three BC7 maps (1024² albedo, 512² normal and ARM) with full mip chains.
- Median of 320 frames, two runs; p90 within 1 % of the median.
- Captured while other jobs were loading the CPU; the GPU was idle otherwise.

| Variant | Taps per map | Anisotropy 1 | Anisotropy 16 |
| --- | --- | --- | --- |
| tile | 1 | 0.158 ms | 0.437 ms |
| tile + ALU macro fBm (4 oct) | 1 | 0.173 | 0.441 |
| tile + macro texture | 1 + 1 | 0.186 | 0.497 |
| index offset, 2 taps | 2 | 0.312 | 0.865 |
| hex, linear | 3 | 0.506 | 1.420 |
| hex, luminance-weighted | 3 | 0.466 | 1.420 |
| **hex, luminance-weighted, skip taps with weight share < 1e-3** | ~1.8 | **0.299** | **0.881** |
| hex, histogram-preserving | 3 + 3 lookup-table taps | 0.526 | 1.476 |
| triplanar | 3 | 0.452 | 1.038 |
| triplanar × hex weighted | 9 | 1.285 | 3.080 |
| per-pixel procedural stone | 0 (ALU) | 1.055 | 1.054 |

What the table shows:
- **The cost is texture-fetch bound [M].** Hex costs about 3× the plain pass, and the tap-skipping fast path recovers about half of that. Anisotropic filtering multiplies every fetch, ×2.8 here at a grazing eye-level view. It is a quality knob in its own right: without it, the distance blurs whatever the sampler does.
- **Memory [T]:** none of the stochastic modes needs more texture memory. Histogram-preserving needs a Gaussianised copy of a material if the same material is also sampled plainly, plus 256 × 1 lookup tables. A macro texture is 64–256 KiB.
- **Download [M/E]:** unchanged. The current kit is 5.8–19.2 MiB per variant (render-engine material bench).
- **Mipmapping [T]:** with `textureSampleGrad` and rotated derivatives, hex keeps hardware trilinear and anisotropic filtering correct. Cells blend smoothly, so there are no mip seams, unlike independent per-cell bombing. Blending lowers variance at coarse mips (contrast 0.94 weighted; histogram-preserving needs per-level lookup tables).
- **Bind limits [E]:** the engine's material layout has 6 + 6 sampled textures (+3 for water) against WebGPU's default of 16. A macro or detail texture should share a sampler and go into a texture array, or be ALU. Hex itself needs no new bindings.

**Proposed quality tiers [S, extrapolated]:**
- The absolute numbers are from one GPU. render-engine's quality-budget estimate puts a Radeon 680M at 3.0–4.8× slower, and the ground typically covers 40–60 % of the screen.

| Tier | Ground sampling | Anisotropy | Specular AA |
| --- | --- | --- | --- |
| low (integrated GPU / WebGL 2) | tile + ALU macro | 4 | Toksvig-in-mips (free at runtime) |
| medium | hex weighted, skipping taps, + macro | 8 | yes |
| high (default, parity) | hex weighted + macro; histogram-preserving where the kit asks for it; triplanar on steep slopes only | 16 | yes |

**Baked versus runtime [E/M]:**
- ADR 0002 holds. Per-pixel procedural evaluation costs 1.05 ms, against 0.16–0.30 ms for sampled textures, and needs its own anti-aliasing.
- The hybrid (baked exemplars, stochastic runtime sampling, ALU-only macro fields) is on the Pareto front.

**Not measured here [O]:** WebGPU in Chromium or Firefox and three-lighting on WebGL 2; ETC2/ASTC; LOD transitions; temporal shimmer. All of them need the engine implementation.

## 9. Automated quality assessment

### Metrics (prototyped in `pcg_lab.py`)

| Metric | Detects | Cost | Calibration |
| --- | --- | --- | --- |
| Autocorrelation peak outside 3 correlation lengths | lattice repetition | 1 FFT | two-sided band from a non-periodic realisation of the same process (where a recipe exists) |
| Spectral spike share | lattice repetition, robust to contrast | 1 FFT | as above |
| Duplicate-patch rate (max NCC > τ) | feature recurrence without a lattice (few offsets, small tile sets) | 1 FFT correlation per probe | τ = 95th percentile of the exemplar's own lattice-excluded self-similarity, so intentional structure raises the bar |
| Welch radial PSD log-RMSE, high-frequency energy ratio | identity: blur, ghosting, lost low-frequency structure, hex-edge artifacts | windowed FFTs | against the exemplar (one-repeat windows) or a non-periodic reference |
| Histogram W1, contrast ratio | identity: histogram and variance distortion | sort | same |
| Seam ratio | chunk and tile borders | gradients | ≈ 1 |
| Nearest-neighbour statistics, pair correlation g(r), lattice spike of the point periodogram, spacing violations | placement regularity, spacing, clustering | KD-tree | per layer: minimum spacing, target g(r) |
| Chunk-order invariance (bitwise set equality) | order dependence | 2 runs | exact |
| Cross-channel correlation preservation | channel coherence | cheap | exemplar [O, not prototyped] |
| Frame-to-frame FLIP under slow camera motion against a supersampled reference | shimmer, temporal instability | GPU | render-engine's FLIP [O, not prototyped] |

### Relation to human perception [E/O]

- No metric here is validated against human judgements.
- **The literature:**
  - Visible tiling is a primary synthesis artifact (Swamy et al. 2011).
  - No synthesis method works for every texture type (Kolář et al. 2017, 67 participants).
  - A learned tileability metric, TexTile (CVPR 2024), was trained on human annotations and reports that SSIM-like metrics don't track tileability.
  - Sensitivity to irregularity in periodic patterns is moderate (d′ = 1.76) and highest at small spatial scales (Norman et al. 2025).
  - FLIP and LPIPS measure differences from a reference, not repetition.
- **Proposed calibration study [S]:** two-alternative forced choice between sampler pairs at the three fixed cameras, 4 seeds, owner plus agent raters, logistic regression of choices on metric differences. Until then:
  - thresholds are two-sided bands from reference realisations and the exemplar's own self-similarity;
  - they are evidence, not gates;
  - no threshold is invented.

### What runs where

| Tier | Check | Where |
| --- | --- | --- |
| Inexpensive CI (CPU, seconds) | exemplar checks: mean normal slope, periodicity, internal self-similarity, declared class and parameters present | asset-tooling (extends `procedural-material-evidence.ts`) |
| Inexpensive CI | hash golden vectors (Rust, WGSL via naga validation plus the lavapipe compute probe, TS); point-process chunk invariance; key derivation | rust-kernels (CPU); render-engine (lavapipe job) |
| CI evidence (lavapipe, minutes) | fixed-camera captures of a large plane per material class; repetition and identity metrics; byte-identical frames with the mode off | render-engine (like water and wear: evidence, not a gate) |
| Local GPU | the sampling cost table on hardware; FLIP parity of the three.js port | render-engine (local GPU-time gate convention) |
| Full scene | the worldgen#129 route and the mmorpg Greyhaven views: repetition metrics on captures plus owner review | consumers |

## 10. Visual comparisons

All renders share identical cameras (eye 1.7 m / 9° down / 75° FOV; aerial 45 m / 42° down / 60°; close 0.9 m / 50° down), the same sun, material parameters and physical scale (grass 3 m and rock 2.7 m as mmorpg tiles them; cobble 2 m as the kit declares; hex lattice scale 0.5). They are 2×2 supersampled with footprint-based mip selection. CPU reference renderer: no shadows or IBL.

![Grass, aerial](non-repetitive-generation/fig2-grass-aerial.jpg)

*Figure 2. Grass (normals de-biased), aerial: tile · tile + macro · hex histogram-preserving ·
hex weighted · hex weighted + macro. The lattice of the plain repeat survives macro variation.*

![Grass, eye level](non-repetitive-generation/fig3-grass-eye.jpg)

*Figure 3. The same at eye level.*

![Seeds](non-repetitive-generation/fig5-seeds.jpg)

*Figure 4. Hex weighted + macro, 4 seeds, aerial: no seed is singled out.*

![Cobble](non-repetitive-generation/fig4-cobble-aerial.jpg)

*Figure 5. Cobble (structured): tile · hex weighted. Hex removes the lattice but cuts stones,
the identity failure that the class table routes to structure-aware sampling.*

These are evidence for the metrics above. They are not a replacement for engine captures,
which need the render-engine implementation (issue below).

## 11. Proposed architecture

```mermaid
flowchart LR
  RK["rust-kernels<br/>hash + derive_key (golden vectors)<br/>noise-kernels (hashed lattice, f32)<br/>point processes<br/>texture statistics"]
  AT["asset-tooling<br/>recipes and kits<br/>material class + sampling metadata<br/>height-in-alpha, normal de-bias<br/>exemplar evidence"]
  RE["render-engine (+ three-lighting)<br/>MaterialSampling: world/triplanar mapping,<br/>hex weighted, macro, anisotropy,<br/>specular AA; WGSL hash twins;<br/>evidence scenes + cost bench"]
  WG["worldgen<br/>seed tree, fields, ecological rules,<br/>scatter via point processes"]
  MM["mmorpg / other games<br/>authored content, adoption,<br/>gameplay-authoritative bakes,<br/>per-instance variation"]
  SL["shader-lab<br/>experiments (this report)"]
  RK --> WG
  RK --> MM
  RK -. golden vectors .-> RE
  RK -. conformance vectors .-> AT
  AT -- kits + metadata --> RE
  AT -- kits --> MM
  WG -- fields, placements --> MM
  WG -- scene --> RE
  MM -- scene --> RE
  SL -. evidence .-> RE
```

| Concern | Owner | Why | Not |
| --- | --- | --- | --- |
| Hashes, key derivation, noise, point processes, image and point-pattern statistics (math only) | **rust-kernels** (exact-rev pinned crates) | its charter: domain-neutral deterministic primitives; noise-kernels is already there | no world policy; no new repository |
| Seed tree semantics (world → region → layer), pins, locks, ecological rules, environmental fields | **worldgen** (MMO geography in **mmorpg**) | seeds.rs and the field pipeline exist | no rendering, no asset recipes |
| Material recipes, variants, kit packing, material class and sampling metadata, normal de-bias, height channel, exemplar evidence | **asset-tooling** | owns asset intent, processing and evidence | no runtime shader logic |
| Runtime sampling (mapping, hex, macro, anisotropy, specular AA), WGSL hash twins, cost bench, evidence scenes | **render-engine** + three-lighting port | D7: the engine owns materials and drawing; `sample_material` is the choke point | no world semantics; the consumer passes fields and parameters |
| Environmental parameters (wetness, snow, moss fields) | consumers produce, engine consumes generic inputs | D7 | no game state in the engine |
| Per-instance variation of placed objects (yaw, variant, tint, scale) | consumers (mmorpg presentation, worldgen scatter) through rust-kernels hashes | they own placement | — |
| Experiments and learning material | **shader-lab** | experiment repository | not a production authority |

Cross-language rule: one Rust reference, plus **conformance vectors** that the WGSL, TypeScript and Python twins must reproduce bit for bit for integer functions, and within a stated tolerance for float functions. No shared runtime dependency between TypeScript and Rust.

## 12. Roadmap

```mermaid
flowchart TD
  A1["A1 rust-kernels: hash + derive_key + golden vectors"] --> A2["A2 rust-kernels: noise-kernels hashed lattice, f32, per-octave keys"]
  A1 --> A3["A3 rust-kernels: point processes"]
  A1 --> A4["A4 rust-kernels: texture/point statistics"]
  B1["B1 render-engine: anisotropic filtering + sampler controls"] --> B2["B2 render-engine: MaterialSampling (world mapping, hex, macro) + three-lighting"]
  B2 --> B3["B3 render-engine: specular AA (normal variance)"]
  B2 --> B4["B4 render-engine: sampling evidence scenes + cost bench"]
  A4 --> B4
  C1["C1 asset-tooling: class + sampling metadata, height alpha, normal de-bias"] --> B2
  C1 --> C2["C2 asset-tooling: ground materials in the kit"]
  D1["D1 mmorpg: hashed yaw/variant/tint (no engine change)"]
  A3 --> E1["E1 worldgen: adopt rust-kernels primitives; scatter via point processes"]
  A2 --> E1
  B2 --> E2["E2 worldgen #127 / mmorpg ground layers adopt MaterialSampling"]
  C2 --> E2
  B2 --> F1["F1 structured materials: cell layouts / corner tiles"]
```

| Priority | Item | Repository | Depends on | Parallel with |
| --- | --- | --- | --- | --- |
| P0 | B1 anisotropic filtering and sampler controls | render-engine | — | all |
| P0 | B2 world mapping, hex weighted (tap skipping) and macro variation, + three-lighting | render-engine | B1 (soft), C1 for metadata (it can start with explicit parameters) | A*, C*, D1 |
| P0 | D1 hashed per-instance yaw, variant, tint and scale | mmorpg | — | all |
| P0 | C1 class and sampling metadata, height in alpha, normal de-bias | asset-tooling | — | all |
| P1 | A1 hash and `derive_key` with golden vectors (64-bit) | rust-kernels | — | all |
| P1 | B3 specular anti-aliasing | render-engine | B2 (soft) | |
| P1 | A3 point processes (bounded-rounds dart throwing, Thomas, Matérn) | rust-kernels | A1 | A2, A4 |
| P1 | E2 adopt sampling in worldgen #127 and mmorpg ground | worldgen, mmorpg | B2, C1 | |
| P2 | A2 noise-kernels: hashed lattice (no 256 period), f32, per-octave keys | rust-kernels | A1 | A3 |
| P2 | A4 texture and point-pattern statistics | rust-kernels | — | A1–A3 |
| P2 | B4 evidence scenes and cost bench | render-engine | B2, A4 (or a local port) | |
| P2 | C2 ground materials (grass, dirt, mud, moss, sand, snow) in the procedural kit | asset-tooling | C1 | |
| P2 | E1 worldgen adopts rust-kernels; scatter via A3 | worldgen | A1–A3 | |
| P3 | F1 structured-material sampling (cell layout, corner tiles) | asset-tooling + render-engine | B2 | |
| P3 | camera-relative rendering | render-engine | — | |
| P3 | perception calibration study | shader-lab / owner | B4 | |

The quickest visible wins are D1 (a day, no dependencies) and B1+B2.

## 13. Issues

| Roadmap item | New issue |
| --- | --- |
| B1 anisotropic filtering | moritzbrantner/render-engine#262 |
| B2 non-repetitive material sampling | moritzbrantner/render-engine#263 |
| B3 specular anti-aliasing | moritzbrantner/render-engine#264 |
| A1 hash and key derivation | moritzbrantner/rust-kernels#249 |
| A2 noise-kernels lattice and f32 | moritzbrantner/rust-kernels#250 |
| A3 point processes | moritzbrantner/rust-kernels#251 |
| A4 texture statistics | moritzbrantner/rust-kernels#252 |
| C1 class, sampling metadata, height alpha, normal de-bias | moritzbrantner/asset-tooling#951 |
| C2 one texture stack, ground family | moritzbrantner/asset-tooling#952 |
| D1 hashed per-instance variation | moenarch-games/mmorpg#1675 |
| E2 mmorpg ground layers adopt the sampling | moenarch-games/mmorpg#1676 |
| E1 worldgen adopts the rust-kernels primitives | moritzbrantner/worldgen#130 |

Existing issues updated with the relevant evidence, not duplicated:
- asset-tooling #131 (tileable recipes) and #134 (terrain and scatter);
- worldgen #90 (ecological scatter), #127 (textured ground) and #129 (visual route);
- mmorpg #1392 (seed campaign);
- shader-lab #40 (procedural material curriculum).

F1 (structured-material sampling) and camera-relative rendering are listed but not filed. They wait for B2's evidence and for a consumer that needs them.

## 14. Open questions

1. Is histogram-preserving blending worth its pipeline cost for any of our materials? Contrast is 1.01–1.05 against 0.94–0.99 for weighted blending (stochastic materials), and spectral distance is 0.137 against 0.217 at lattice scale 1, at +0.23 ms and a lookup table per material. Decide with the B4 captures [O].
2. How do the metrics correlate with human judgements of repetition? Calibrate them with a small two-alternative forced-choice study [O].
3. Do corner tiles or a world-space cell layout work better for cobble and bricks? Cell layout costs ALU but needs no new assets; corner tiles cost an asset-tooling generator change [O].
4. Is camera-relative rendering needed before any consumer exceeds ~8 km from its origin? mmorpg's atlas is ±12 km [O].
5. Measure WebGL 2, WebGPU browser, ETC2/ASTC and integrated-GPU costs once B2 lands [O].

## 15. Reproducing

```sh
# GPU cost and CPU/GPU consistency (shader-lab)
bash experiments/non-repetitive-generation/fetch-textures.sh target/pcg-textures
cargo run --release --example sampling_cost -- bench target/pcg-textures
cargo run --release --example sampling_cost -- det
WGPU_FORCE_FALLBACK_ADAPTER=1 cargo run --release --example sampling_cost -- det
# CPU harness: see experiments/non-repetitive-generation/README.md
```

**Inputs:**
- asset-tooling `greyhaven-terrain`, tar sha256 `024f3eed…`.
- asset-tooling `procedural-materials`, tar sha256 `b9fddc04…`.
- Pins are in `fetch-textures.sh`. BC7 via `ktx transcode` 4.4.2.

**Recorded outputs:** `non-repetitive-generation/results/`.

**Environment:** Ubuntu with Linux 7.0, RTX 3060 Ti, driver 595.99.02, Mesa 26.2.4 lavapipe, Python 3 with NumPy 2.3.5, SciPy 1.16.3 and Pillow 12.1.1.

## Sources

**Stochastic texturing**
- Heitz, E., Neyret, F. (2018). High-Performance By-Example Noise using a Histogram-Preserving Blending Operator. PACMCGIT 1(2). https://doi.org/10.1145/3233304
- Burley, B. (2019). On Histogram-preserving Blending for Randomized Texture Tiling. JCGT 8(4). https://jcgt.org/published/0008/04/02/
- Mikkelsen, M. S. (2022). Practical Real-Time Hex-Tiling. JCGT 11. https://jcgt.org/published/0011/03/05/
- Deliot, T., Heitz, E. Procedural Stochastic Textures by Tiling and Blending. GPU Zen 2.
- Quilez, I. Texture repetition. https://iquilezles.org/articles/texturerepetition/
- Lefebvre, S., Neyret, F. (2003). Pattern Based Procedural Textures. I3D. https://doi.org/10.1145/641480.641518
- Glanville, R. S. (2004). Texture Bombing. GPU Gems, ch. 20.

**Tiling**
- Cohen, M. F., Shade, J., Hiller, S., Deussen, O. (2003). Wang Tiles for Image and Texture Generation. ACM TOG 22(3). https://doi.org/10.1145/882262.882265
- Lagae, A., Dutré, P. (2006). An Alternative for Wang Tiles: Colored Edges versus Colored Corners. ACM TOG 25(4). https://doi.org/10.1145/1183287.1183296
- Kopf, J., Cohen-Or, D., Deussen, O., Lischinski, D. (2006). Recursive Wang Tiles for Real-Time Blue Noise. ACM TOG 25(3). https://doi.org/10.1145/1141911.1141916
- Smith, D., Myers, J. S., Kaplan, C. S., Goodman-Strauss, C. (2024). An aperiodic monotile. Combinatorial Theory 4(1). https://doi.org/10.5070/C64163843
- Gardner, M. (1977). Extraordinary nonperiodic tiling that enriches the theory of tiles. Scientific American 236(1) (Conway's theorem).

**Noise**
- Lagae, A. et al. (2010). A Survey of Procedural Noise Functions. CGF 29(8). https://doi.org/10.1111/j.1467-8659.2010.01827.x
- Lagae, A., Lefebvre, S., Drettakis, G., Dutré, P. (2009). Procedural Noise using Sparse Gabor Convolution. ACM TOG 28(3). https://doi.org/10.1145/1531326.1531360
- Tricard, T. et al. (2019). Procedural Phasor Noise. ACM TOG 38(4). https://doi.org/10.1145/3306346.3322990
- Perlin, K. (2002). Improving Noise. ACM TOG 21(3). https://doi.org/10.1145/566654.566636
- Galerne, B., Lagae, A., Lefebvre, S., Drettakis, G. (2012). Gabor Noise by Example. ACM TOG 31(4). https://doi.org/10.1145/2185520.2185569
- Guehl, P. et al. (2020). Semi-Procedural Textures Using Point Process Texture Basis Functions. CGF 39(4). https://doi.org/10.1111/cgf.14061

**Hashing and precision**
- Jarzynski, M., Olano, M. (2020). Hash Functions for GPU Rendering. JCGT 9(3). https://jcgt.org/published/0009/03/02/
- Salmon, J. K. et al. (2011). Parallel Random Numbers: As Easy as 1, 2, 3. SC'11. https://doi.org/10.1145/2063384.2063405
- W3C WGSL, Candidate Recommendation Draft, §15.7 Floating Point Evaluation. https://www.w3.org/TR/WGSL/#floating-point-accuracy

**Sampling**
- Bridson, R. (2007). Fast Poisson Disk Sampling in Arbitrary Dimensions. SIGGRAPH Sketches. https://doi.org/10.1145/1278780.1278807
- Blelloch, G. E., Fineman, J. T., Shun, J. (2012). Greedy Sequential Maximal Independent Set and Matching are Parallel on Average. SPAA, 308–317. https://arxiv.org/abs/1202.3205 (dependence length O(log² n) w.h.p. for a random order)
- Öztireli, A. C., Gross, M. (2012). Analysis and Synthesis of Point Distributions based on Pair Correlation. ACM TOG 31(6). https://doi.org/10.1145/2366145.2366189
- Illian, J., Penttinen, A., Stoyan, H., Stoyan, D. (2008). Statistical Analysis and Modelling of Spatial Point Patterns. Wiley. https://doi.org/10.1002/9780470725160

**Synthesis**
- Efros, A. A., Freeman, W. T. (2001). Image Quilting for Texture Synthesis and Transfer. SIGGRAPH. https://doi.org/10.1145/383259.383296
- Lefebvre, S., Hoppe, H. (2005). Parallel Controllable Texture Synthesis. ACM TOG 24(3). https://doi.org/10.1145/1073204.1073261
- Portilla, J., Simoncelli, E. P. (2000). A Parametric Texture Model Based on Joint Statistics of Complex Wavelet Coefficients. IJCV 40(1). https://doi.org/10.1023/A:1026553619983
- Heitz, E., Vanhoey, K., Chambon, T., Belcour, L. (2021). A Sliced Wasserstein Loss for Neural Texture Synthesis. CVPR. https://doi.org/10.1109/CVPR46437.2021.00929

**Geometry and placement**
- Müller, P., Wonka, P., Haegler, S., Ulmer, A., Van Gool, L. (2006). Procedural Modeling of Buildings. ACM TOG 25(3). https://doi.org/10.1145/1141911.1141931
- Runions, A., Lane, B., Prusinkiewicz, P. (2007). Modeling Trees with a Space Colonization Algorithm. NPH. https://doi.org/10.2312/NPH/NPH07/063-070
- Deussen, O. et al. (1998). Realistic Modeling and Rendering of Plant Ecosystems. SIGGRAPH. https://doi.org/10.1145/280814.280898
- Gain, J., Long, H., Cordonnier, G., Cani, M.-P. (2017). EcoBrush. CGF 36(2). https://doi.org/10.1111/cgf.13107
- Galin, E. et al. (2019). A Review of Digital Terrain Modeling. CGF 38(2). https://doi.org/10.1111/cgf.13657
- van Muijden, J. (2017). GPU-Based Run-Time Procedural Placement in Horizon Zero Dawn. GDC. https://gdcvault.com/play/1024120/

**Perception, metrics, anti-aliasing**
- Andersson, P. et al. (2020). FLIP: A Difference Evaluator for Alternating Images. PACMCGIT 3(2). https://doi.org/10.1145/3406183
- Rodriguez-Pardo, C. et al. (2024). TexTile: A Differentiable Metric for Texture Tileability. CVPR. https://arxiv.org/abs/2403.12961
- Swamy, Butler, Chandler, Hemami (2011). Parametric Quality Assessment of Synthesized Textures. Proc. SPIE 7865. https://doi.org/10.1117/12.876743
- Kolář, M., Debattista, K., Chalmers, A. (2017). A Subjective Evaluation of Texture Synthesis Methods. CGF 36(2). https://doi.org/10.1111/cgf.13118
- Norman et al. (2025). Visual Sensitivity to Irregularities in Periodic Tiling Patterns. Scientific Reports. https://doi.org/10.1038/s41598-025-16718-7
- Toksvig, M. (2005). Mipmapping Normal Maps. JGT 10(3). https://doi.org/10.1080/2151237X.2005.10129203
- Kaplanyan, A. S., Hill, S., Patney, A., Lefohn, A. (2016). Filtering Distributions of Normals for Shading Antialiasing. HPG. https://doi.org/10.2312/hpg.20161201

**Large worlds and engines**
- Epic Games. Large World Coordinates Rendering in Unreal Engine 5. https://dev.epicgames.com/documentation/en-us/unreal-engine/large-world-coordinates-rendering-in-unreal-engine-5
- Bevy 0.20.1 `bevy_pbr` (no triplanar, stochastic or hex sampling); three.js r187 MaterialX `hextiledimage` (examples/jsm, July 2026).
