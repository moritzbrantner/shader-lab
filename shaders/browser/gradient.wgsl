@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4<f32> {
    let pulse = 0.5 + 0.5 * sin(params.time * params.speed + input.uv.x * 6.283185);
    return vec4<f32>(input.uv.x, input.uv.y, pulse, 1.0);
}
