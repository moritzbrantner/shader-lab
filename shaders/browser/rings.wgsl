@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4<f32> {
    let safe_height = max(params.resolution.y, 1.0);
    let aspect = params.resolution.x / safe_height;
    let p = (input.uv - vec2<f32>(0.5)) * vec2<f32>(aspect, 1.0);
    let radius = length(p);
    let wave = 0.5 + 0.5 * cos(radius * 42.0 - params.time * params.speed * 4.0);
    let fade = exp(-radius * 2.4);
    return vec4<f32>(0.08 + wave * 0.22, 0.18 + wave * 0.52, 0.34 + fade * 0.62, 1.0);
}
