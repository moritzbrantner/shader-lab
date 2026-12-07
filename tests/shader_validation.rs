const TRIANGLE_SHADER: &str = include_str!("../shaders/triangle.wgsl");
const VERTEX_BUFFER_SHADER: &str = include_str!("../shaders/vertex-buffer.wgsl");
const GAUSSIAN_SPLAT_SHADER: &str = include_str!("../shaders/gaussian-splat.wgsl");
const SAMPLING_COST_SHADER: &str = include_str!("../shaders/sampling-cost.wgsl");
const SAMPLING_CONSISTENCY_SHADER: &str = include_str!("../shaders/sampling-consistency.wgsl");

fn parse_and_validate(label: &str, source: &str) -> naga::Module {
    let module = match naga::front::wgsl::parse_str(source) {
        Ok(module) => module,
        Err(error) => panic!("{label} WGSL failed to parse: {error}"),
    };

    if let Err(error) = naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::all(),
    )
    .validate(&module)
    {
        panic!("{label} WGSL failed semantic validation: {error}");
    }

    module
}

fn assert_entry_point(module: &naga::Module, name: &str, stage: naga::ShaderStage) {
    assert!(
        module
            .entry_points
            .iter()
            .any(|entry| entry.name == name && entry.stage == stage),
        "expected {stage:?} entry point {name}"
    );
}

#[test]
fn triangle_shader_is_valid_wgsl_with_expected_entry_points() {
    let module = parse_and_validate("triangle", TRIANGLE_SHADER);

    assert_entry_point(&module, "vs_main", naga::ShaderStage::Vertex);
    assert_entry_point(&module, "fs_main", naga::ShaderStage::Fragment);
}

#[test]
fn vertex_buffer_shader_is_valid_wgsl_with_expected_entry_points() {
    let module = parse_and_validate("vertex-buffer", VERTEX_BUFFER_SHADER);

    assert_entry_point(&module, "vs_main", naga::ShaderStage::Vertex);
    assert_entry_point(&module, "fs_main", naga::ShaderStage::Fragment);
}

#[test]
fn gaussian_splat_shader_is_valid_wgsl_with_expected_entry_points() {
    let module = parse_and_validate("gaussian-splat", GAUSSIAN_SPLAT_SHADER);

    assert_entry_point(&module, "vs_main", naga::ShaderStage::Vertex);
    assert_entry_point(&module, "fs_main", naga::ShaderStage::Fragment);
}

#[test]
fn sampling_cost_shader_is_valid_wgsl_with_a_variant_override() {
    let module = parse_and_validate("sampling-cost", SAMPLING_COST_SHADER);

    assert_entry_point(&module, "vs", naga::ShaderStage::Vertex);
    assert_entry_point(&module, "fs", naga::ShaderStage::Fragment);
    assert!(
        module
            .overrides
            .iter()
            .any(|(_, o)| o.name.as_deref() == Some("VARIANT")),
        "the sampling strategy is selected by the VARIANT pipeline override"
    );
}

#[test]
fn sampling_consistency_shader_is_valid_wgsl_with_a_compute_entry_point() {
    let module = parse_and_validate("sampling-consistency", SAMPLING_CONSISTENCY_SHADER);

    assert_entry_point(&module, "main", naga::ShaderStage::Compute);
}
