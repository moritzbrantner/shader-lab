# Unaligned compressed textures (`texture-compression-unaligned`)

Chrome 155–156 added the optional WebGPU feature `texture-compression-unaligned`
([announcement](https://developer.chrome.com/blog/new-in-webgpu-155-156)). With it, a BC/ETC2/ASTC
texture may be created at a size that is not a multiple of its block size, such as 251 × 189 for
4 × 4 BC7. Without it, `createTexture` rejects that size. The question here is whether keeping the
true size helps the KTX2 assets that MMORPG/ARPG ship, without touching their Three.js/WebGL paths.

The experiment runs on the Pages [Your GPU page](https://moritzbrantner.github.io/shader-lab/analysis/)
(`web/lib/unaligned.ts`). Add `?unaligned=off` to leave the feature unrequested and see the fallback
lane on any adapter.

## Fixture

`web/public/fixtures/castle-wall-slates-251x189.bc7.ktx2` (48,592 B, SHA-256 `4234a936…3ddfd7`). It is
Poly Haven's CC0 `castle_wall_slates` diffuse (2k JPEG, pinned by SHA-256), cropped to the 251:189
aspect and resized to 251 × 189. It was encoded as UASTC (quality 2) and transcoded to BC7 sRGB
with KTX-Software 4.4. It has one mip level and no supercompression. The UASTC → BC7 step is the
same Basis transcode that Three.js `KTX2Loader` runs in the browser, so the bytes match what a
production page would upload, including the padding texels of the partial edge blocks.
`experiments/unaligned-compressed-textures/make-fixture.sh` rebuilds it byte for byte. The
manifest beside it (`castle-wall-slates-251x189.json`) records the encoding, sizes and block grid.

## Two lanes, same bytes

| Lane | Texture size | Sampling | Needs |
| --- | --- | --- | --- |
| Unaligned | 251 × 189 | `uv` | `texture-compression-bc` + `texture-compression-unaligned` |
| Padded control | 252 × 192 (63 × 48 blocks) | `uv × (251/252, 189/192)` | `texture-compression-bc` |

Both lanes upload the same 48,384 level-0 bytes. The page records the following:

- `createTexture` and `writeTexture` validation errors, captured with error scopes. Support is
  not inferred from the browser version.
- Nearest sampling over the full view, read back in both lanes, to check UV/crop parity.
- Linear sampling of the last 6 × 6 texels, magnified 16 times. This is where the control could
  blend padding texels into the edge.
- How far the padding texels are from the last real row and column.
- Asset bytes and an estimate of the GPU allocation.

`tests/unaligned_fixture.rs` checks the GPU-independent part with the `ktx2` crate and wgpu's
format table: the format, the unaligned size, the block grid, the level-0 byte count, the padded
size and the UV crop. It also checks that the manifest matches the KTX2 bytes.

## Results (canary, 2026-12-21)

The hardware runs used an NVIDIA Ampere GPU on Linux through Vulkan, in Playwright's
`chrome-headless-shell` 161.0.8219.4 and 156.0.8078.4. A software run used SwiftShader, Chrome's
fallback adapter, in the same 161 build. All three runs exposed both `texture-compression-bc` and
`texture-compression-unaligned`. With the same flags, new-headless Google Chrome 159 returned no
adapter. In that case the page reports "WebGPU unavailable" after it has already shown the
fixture rows.

| Measurement | Feature on | `?unaligned=off` |
| --- | --- | --- |
| `createTexture` 251 × 189 BC7 | no validation error | validation error: size is not a multiple of the block width (4) and height (4) |
| `writeTexture` extent 252 × 192 (physical) | no validation error | not run |
| `writeTexture` extent 251 × 189 (logical) | validation error: `copySize.width (251) is not a multiple of … block width (4)` | not run |
| Nearest, full view, unaligned vs control | 0 of 47,439 pixels differ | control only |
| Linear, outer 6 × 6 texels × 16 | 0 of 9,216 pixels differ | control only |
| Padding texels vs edge texels | mean \|Δ\| 0.00/255 | 0.00/255 |

The SwiftShader run gave the same table.

- **Uploads still cover whole blocks.** The feature relaxes only the texture size. A copy into
  level 0 must still use the block-aligned extent, 252 × 192, with `bytesPerRow` = 63 × 16. Copies
  into mip levels above 0 already worked that way.
- **No byte or memory saving.** Both the file and the GPU allocation hold 63 × 48 blocks of 16 B
  each (48,384 B). The padding sits in the same blocks either way. The feature changes only the
  texture's logical size.
- **No visible fidelity gain for this asset path.** The Basis encoder fills the padding by
  repeating the edge texels. A UV-cropped padded texture therefore matches the unaligned one even
  under linear filtering at the border. The unaligned lane would be ahead only if the padding held
  unrelated colour, which this encoder does not produce. Mip chains and texture repeat are other
  possible cases, but the fixture has one level and uses clamp-to-edge, so neither was measured.
- **What it does simplify.** The texture's size is its true size, so `textureDimensions`, texel
  fetches and UVs need no crop factor. That is a code-ergonomics benefit, not a delivery one.

## Production loaders

The checked consumers pin Three.js r186 (3d-lab) and r187 (asset-tooling and others). Neither
version's `WebGPUConstants.GPUFeatureName` lists `texture-compression-unaligned`, and
`WebGPURenderer` requests only the features in that list. So it never enables this feature.
`WebGLRenderer` is unaffected, because WebGL has no such feature. `KTX2Loader` handles sizes that
are not a multiple of four in its own way. It logs "ETC1S and UASTC textures should use
multiple-of-four dimensions". For textures with a single mip level, it hands the renderer the
block-padded size (`levelInfo.width`/`height`) without a UV crop, so the padding texels are
sampled as image. Using the feature in production would require changing Three.js's loader and
renderer, not only enabling the feature in the browser.

## Go/no-go

**No-go for `humanoid-ranger-male`.** This is the Ranger figure that MMORPG and ARPG load through
`KTX2Loader`. Its shipped KTX2 textures are all Basis (ETC1S or UASTC) at 1024², 512² or 256² with
full mip chains, so level 0 is already a multiple of 4 × 4. Every other production KTX2 found on
this machine was block-aligned as well, apart from a 2 × 2 white test fixture. The feature has
nothing to correct for these assets and saves no bytes. The current Three.js loaders cannot use it.

Revisit if an asset ships with a deliberately non-aligned size that is visible in UI or decals
(for example atlases cropped to their content). Revisit also if Three.js adds the feature to its
WebGPU backend. Until then, block-aligned (power-of-two) authoring stays the delivery rule.
