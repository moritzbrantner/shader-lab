@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4<f32> {
    let p = input.uv - params.pointer;
    let distance_to_pointer = length(p);
    let glow = exp(-distance_to_pointer * 14.0);
    let stripes = 0.5 + 0.5 * sin((input.uv.x + input.uv.y) * 28.0 + params.time * params.speed * 2.0);
    return vec4<f32>(0.08 + glow * 0.82, 0.12 + stripes * 0.28, 0.22 + glow * 0.55, 1.0);
}
