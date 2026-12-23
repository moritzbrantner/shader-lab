//! GPU-independent checks of the unaligned compressed texture experiment's fixture.
//!
//! `web/public/fixtures/castle-wall-slates-251x189.json` is the manifest `web/lib/unaligned.ts` trusts at
//! runtime (dimensions, block layout, padded control size). These tests keep it honest against
//! the KTX2 bytes it describes and against wgpu's view of the BC7 block format.

const FIXTURE: &[u8] = include_bytes!("../web/public/fixtures/castle-wall-slates-251x189.bc7.ktx2");
const MANIFEST: &str = include_str!("../web/public/fixtures/castle-wall-slates-251x189.json");

/// Reads an unsigned integer field from the flat manifest without a JSON dependency.
fn manifest_u32(key: &str) -> u32 {
    let needle = format!("\"{key}\":");
    let start = MANIFEST
        .find(&needle)
        .unwrap_or_else(|| panic!("manifest is missing {key}"))
        + needle.len();
    MANIFEST[start..]
        .trim_start()
        .split(|c: char| !c.is_ascii_digit())
        .next()
        .and_then(|digits| digits.parse().ok())
        .unwrap_or_else(|| panic!("manifest {key} is not an unsigned integer"))
}

fn manifest_str(key: &str) -> &'static str {
    let needle = format!("\"{key}\": \"");
    let start = MANIFEST
        .find(&needle)
        .unwrap_or_else(|| panic!("manifest is missing {key}"))
        + needle.len();
    let len = MANIFEST[start..].find('"').expect("unterminated string");
    &MANIFEST[start..start + len]
}

#[test]
fn fixture_is_a_single_level_bc7_texture_that_is_not_block_aligned() {
    let reader = ktx2::Reader::new(FIXTURE).expect("fixture parses as KTX2");
    let header = reader.header();

    assert_eq!(header.format, Some(ktx2::Format::BC7_SRGB_BLOCK));
    assert_eq!(header.supercompression_scheme, None);
    assert_eq!(header.level_count, 1);
    assert_eq!(header.pixel_width, manifest_u32("pixelWidth"));
    assert_eq!(header.pixel_height, manifest_u32("pixelHeight"));
    assert_eq!(FIXTURE.len(), manifest_u32("fileBytes") as usize);
    assert_eq!(manifest_str("webgpuFormat"), "bc7-rgba-unorm-srgb");
    assert_eq!(manifest_str("requiredFeature"), "texture-compression-bc");

    let (block_w, block_h) = wgpu::TextureFormat::Bc7RgbaUnormSrgb.block_dimensions();
    assert_ne!(header.pixel_width % block_w, 0, "width must be unaligned");
    assert_ne!(header.pixel_height % block_h, 0, "height must be unaligned");
}

#[test]
fn level_zero_holds_exactly_the_partial_edge_blocks() {
    let reader = ktx2::Reader::new(FIXTURE).expect("fixture parses as KTX2");
    let header = reader.header();
    let format = wgpu::TextureFormat::Bc7RgbaUnormSrgb;
    let (block_w, block_h) = format.block_dimensions();
    let bytes_per_block = format.block_copy_size(None).expect("BC7 has a block size");

    assert_eq!(block_w, manifest_u32("blockWidth"));
    assert_eq!(block_h, manifest_u32("blockHeight"));
    assert_eq!(bytes_per_block, manifest_u32("bytesPerBlock"));

    let blocks_x = header.pixel_width.div_ceil(block_w);
    let blocks_y = header.pixel_height.div_ceil(block_h);
    assert_eq!(blocks_x, manifest_u32("blocksX"));
    assert_eq!(blocks_y, manifest_u32("blocksY"));
    assert_eq!(blocks_x * block_w, manifest_u32("physicalWidth"));
    assert_eq!(blocks_y * block_h, manifest_u32("physicalHeight"));

    let level0 = reader.levels().next().expect("one level");
    let expected = blocks_x * blocks_y * bytes_per_block;
    assert_eq!(level0.data.len(), expected as usize);
    assert_eq!(expected, manifest_u32("level0Bytes"));
}

#[test]
fn padded_control_uv_crop_maps_the_visible_region_onto_logical_texel_centers() {
    // The aligned control samples a physicalWidth x physicalHeight texture with
    // uv * (pixel / physical); the unaligned lane samples a pixel-sized texture with uv.
    // Both must hit the same texel centre for every logical texel.
    let (pixel_w, pixel_h) = (manifest_u32("pixelWidth"), manifest_u32("pixelHeight"));
    let (physical_w, physical_h) = (
        manifest_u32("physicalWidth"),
        manifest_u32("physicalHeight"),
    );
    for (pixel, physical) in [(pixel_w, physical_w), (pixel_h, physical_h)] {
        let scale = f64::from(pixel) / f64::from(physical);
        for texel in 0..pixel {
            let uv = (f64::from(texel) + 0.5) / f64::from(pixel);
            let control_texel = (uv * scale * f64::from(physical)).floor();
            let unaligned_texel = (uv * f64::from(pixel)).floor();
            assert!((control_texel - f64::from(texel)).abs() < f64::EPSILON);
            assert!((unaligned_texel - f64::from(texel)).abs() < f64::EPSILON);
        }
        assert!(pixel < physical, "the control must contain padding texels");
    }
}
