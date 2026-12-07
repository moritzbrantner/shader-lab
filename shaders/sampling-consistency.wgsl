// CPU/GPU consistency probe: the same functions are implemented on the CPU in
// examples/sampling_cost.rs (f32, no fused multiply-add) and compared bit for bit.
struct Out { hash: u32, grad: f32, fbm: f32, sinhash: f32, worley: f32, pad0: f32, pad1: f32, pad2: f32 };
@group(0) @binding(0) var<storage, read> pts: array<vec2<f32>>;
@group(0) @binding(1) var<storage, read_write> outs: array<Out>;

fn pcg3d(v0: vec3<u32>) -> vec3<u32> {
    var v = v0 * 1664525u + 1013904223u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    v = v ^ (v >> vec3<u32>(16u));
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    return v;
}
fn h(c: vec2<i32>, salt: u32) -> u32 { return pcg3d(vec3<u32>(bitcast<u32>(c.x), bitcast<u32>(c.y), salt)).x; }
// 8 fixed gradients (no transcendental functions).
fn g8(c: vec2<i32>, salt: u32, d: vec2<f32>) -> f32 {
    let k = h(c, salt) >> 29u;
    var g = vec2<f32>(1.0, 0.0);
    switch k {
        case 0u: { g = vec2<f32>(1.0, 0.0); } case 1u: { g = vec2<f32>(-1.0, 0.0); }
        case 2u: { g = vec2<f32>(0.0, 1.0); } case 3u: { g = vec2<f32>(0.0, -1.0); }
        case 4u: { g = vec2<f32>(0.70710677, 0.70710677); } case 5u: { g = vec2<f32>(-0.70710677, 0.70710677); }
        case 6u: { g = vec2<f32>(0.70710677, -0.70710677); } default: { g = vec2<f32>(-0.70710677, -0.70710677); }
    }
    return g.x * d.x + g.y * d.y;
}
fn grad_noise(p: vec2<f32>, salt: u32) -> f32 {
    let fl = floor(p);
    let i = vec2<i32>(fl);
    let f = p - fl;
    let ux = f.x * f.x * f.x * (f.x * (f.x * 6.0 - 15.0) + 10.0);
    let uy = f.y * f.y * f.y * (f.y * (f.y * 6.0 - 15.0) + 10.0);
    let n00 = g8(i, salt, f);
    let n10 = g8(i + vec2<i32>(1, 0), salt, f - vec2<f32>(1.0, 0.0));
    let n01 = g8(i + vec2<i32>(0, 1), salt, f - vec2<f32>(0.0, 1.0));
    let n11 = g8(i + vec2<i32>(1, 1), salt, f - vec2<f32>(1.0, 1.0));
    let a = n00 + (n10 - n00) * ux;
    let b = n01 + (n11 - n01) * ux;
    return a + (b - a) * uy;
}
fn fbm5(p: vec2<f32>) -> f32 {
    var s = 0.0; var a = 0.5; var q = p;
    for (var o = 0u; o < 5u; o++) { s = s + a * grad_noise(q, 17u + o); q = q * 2.0; a = a * 0.5; }
    return s;
}
fn worley_f1(p: vec2<f32>) -> f32 {
    let fl = floor(p); let i = vec2<i32>(fl); var best = 9.0;
    for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
        let c = i + vec2<i32>(x, y);
        let hv = pcg3d(vec3<u32>(bitcast<u32>(c.x), bitcast<u32>(c.y), 202u));
        let j = vec2<f32>(vec2<u32>(hv.x >> 8u, hv.y >> 8u)) * (1.0 / 16777216.0);
        let d = vec2<f32>(c) + j - p;
        best = min(best, d.x * d.x + d.y * d.y);
    } }
    return best;
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= arrayLength(&pts)) { return; }
    let p = pts[i];
    var o: Out;
    o.hash = h(vec2<i32>(floor(p)), 12345u);
    o.grad = grad_noise(p, 3u);
    o.fbm = fbm5(p);
    o.sinhash = fract(sin(dot(p, vec2<f32>(12.9898, 78.233))) * 43758.5453);
    o.worley = worley_f1(p);
    outs[i] = o;
}
