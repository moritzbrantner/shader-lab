@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4<f32> {
    let grid = input.uv * 12.0;
    let cell = floor(grid);
    let local = fract(grid) - vec2<f32>(0.5);
    let parity = f32((i32(cell.x) + i32(cell.y)) & 1);
    let circle = smoothstep(0.38, 0.30, length(local));
    let phase = 0.5 + 0.5 * sin(params.time * params.speed + cell.x * 0.7 + cell.y * 0.45);
    let base = mix(vec3<f32>(0.04, 0.06, 0.10), vec3<f32>(0.11, 0.17, 0.25), parity);
    let accent = vec3<f32>(0.16, 0.62, 0.95) * circle * phase;
    return vec4<f32>(base + accent, 1.0);
}
