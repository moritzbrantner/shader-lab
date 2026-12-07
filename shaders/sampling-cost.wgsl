// Full-screen ground plane (y = 0) seen from an eye-level camera; every pixel shades the
// material through one sampling strategy chosen at pipeline-creation time (VARIANT, a
// pipeline-overridable constant, so the backend compiles only the selected branch).
// Experiment: docs/experiments/non-repetitive-generation.md; driver: examples/sampling_cost.rs.
override VARIANT: u32 = 0u;

struct U {
    eye: vec4<f32>,
    fwd: vec4<f32>,
    right: vec4<f32>,
    up: vec4<f32>,
    p0: vec4<f32>, // tan_x, tan_y, repeat_m, macro_m
    p1: vec4<f32>, // origin_x, origin_z, seed, hex_scale
    res: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var t_alb: texture_2d<f32>;
@group(0) @binding(2) var t_nrm: texture_2d<f32>;
@group(0) @binding(3) var t_arm: texture_2d<f32>;
@group(0) @binding(4) var s: sampler;
@group(0) @binding(5) var t_lut: texture_2d<f32>;
@group(0) @binding(6) var t_macro: texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}

// pcg3d, Jarzynski & Olano 2020 (JCGT 9(3)): integer-only, bit-exact on every backend.
fn pcg3d(v0: vec3<u32>) -> vec3<u32> {
    var v = v0 * 1664525u + 1013904223u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    v = v ^ (v >> vec3<u32>(16u));
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    return v;
}
fn hash3f(c: vec2<i32>, salt: u32) -> vec3<f32> {
    let h = pcg3d(vec3<u32>(bitcast<u32>(c.x), bitcast<u32>(c.y), salt));
    return vec3<f32>(h >> vec3<u32>(8u)) * (1.0 / 16777216.0);
}
fn value_noise(p: vec2<f32>, salt: u32) -> f32 {
    let i = vec2<i32>(floor(p));
    let f = fract(p);
    let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    let a = hash3f(i, salt).x;
    let b = hash3f(i + vec2<i32>(1, 0), salt).x;
    let c = hash3f(i + vec2<i32>(0, 1), salt).x;
    let d = hash3f(i + vec2<i32>(1, 1), salt).x;
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y) * 2.0 - 1.0;
}
fn fbm(p: vec2<f32>, oct: i32, salt: u32) -> f32 {
    var a = 0.5; var q = p; var sum = 0.0;
    for (var o = 0; o < oct; o++) {
        sum += a * value_noise(q, salt + u32(o) * 7919u);
        q = mat2x2<f32>(1.6, 1.2, -1.2, 1.6) * q;
        a *= 0.5;
    }
    return sum;
}

struct M { alb: vec3<f32>, n: vec3<f32>, arm: vec3<f32> };
fn madd(a: M, b: M, w: f32) -> M { return M(a.alb + b.alb * w, a.n + b.n * w, a.arm + b.arm * w); }
fn mzero() -> M { return M(vec3<f32>(0.0), vec3<f32>(0.0), vec3<f32>(0.0)); }

fn fetch(uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>) -> M {
    return M(textureSampleGrad(t_alb, s, uv, dx, dy).rgb,
             textureSampleGrad(t_nrm, s, uv, dx, dy).rgb * 2.0 - 1.0,
             textureSampleGrad(t_arm, s, uv, dx, dy).rgb);
}
fn rot2(a: f32) -> mat2x2<f32> { let c = cos(a); let sn = sin(a); return mat2x2<f32>(c, sn, -sn, c); }
// One tap of a randomly offset and rotated copy; the normal is rotated back.
fn fetch_rot(uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>, h: vec3<f32>) -> M {
    let r = rot2(h.z * 6.2831853);
    var m = fetch(r * uv + h.xy, r * dx, r * dy);
    let nxy = transpose(r) * m.n.xy;
    m.n = vec3<f32>(nxy, m.n.z);
    return m;
}

struct Tri { w: vec3<f32>, v1: vec2<i32>, v2: vec2<i32>, v3: vec2<i32> };
fn tri_grid(uv0: vec2<f32>) -> Tri {
    let uv = uv0 * 3.4641016;
    // Equilateral lattice: (u - v/sqrt(3), 2v/sqrt(3)) has integer coordinates at its vertices.
    let sk = vec2<f32>(uv.x - 0.57735027 * uv.y, 1.15470054 * uv.y);
    let b = vec2<i32>(floor(sk));
    let f = fract(sk);
    let z = 1.0 - f.x - f.y;
    if (z > 0.0) {
        return Tri(vec3<f32>(z, f.y, f.x), b, b + vec2<i32>(0, 1), b + vec2<i32>(1, 0));
    }
    return Tri(vec3<f32>(-z, 1.0 - f.y, 1.0 - f.x), b + vec2<i32>(1, 1), b + vec2<i32>(1, 0), b + vec2<i32>(0, 1));
}
fn lum(c: vec3<f32>) -> f32 { return dot(c, vec3<f32>(0.299, 0.587, 0.114)); }

fn hex(uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>, mode: u32) -> M {
    let hs = u.p1.w;
    let t = tri_grid(uv / hs);
    let seed = u32(u.p1.z);
    let h1 = hash3f(t.v1, seed); let h2 = hash3f(t.v2, seed); let h3 = hash3f(t.v3, seed);
    if (mode == 2u) {
        // Mikkelsen-style sharpened weights with a fast path: taps whose barycentric
        // weight^7 share is negligible are skipped (dynamic branch, non-uniform is fine
        // because textureSampleGrad needs no implicit derivatives).
        var w = pow(t.w, vec3<f32>(7.0));
        w = w / (w.x + w.y + w.z);
        var acc = mzero(); var ws = vec3<f32>(0.0);
        var m1 = mzero(); var m2 = mzero(); var m3 = mzero();
        if (w.x > 1e-3) { m1 = fetch_rot(uv, dx, dy, h1); ws.x = w.x * (0.4 + 0.6 * lum(m1.alb)); }
        if (w.y > 1e-3) { m2 = fetch_rot(uv, dx, dy, h2); ws.y = w.y * (0.4 + 0.6 * lum(m2.alb)); }
        if (w.z > 1e-3) { m3 = fetch_rot(uv, dx, dy, h3); ws.z = w.z * (0.4 + 0.6 * lum(m3.alb)); }
        ws = ws / max(ws.x + ws.y + ws.z, 1e-6);
        acc = madd(madd(madd(acc, m1, ws.x), m2, ws.y), m3, ws.z);
        return acc;
    }
    let m1 = fetch_rot(uv, dx, dy, h1);
    let m2 = fetch_rot(uv, dx, dy, h2);
    let m3 = fetch_rot(uv, dx, dy, h3);
    var w = t.w;
    if (mode == 1u) {
        let d = vec3<f32>(0.4) + 0.6 * vec3<f32>(lum(m1.alb), lum(m2.alb), lum(m3.alb));
        w = d * pow(w, vec3<f32>(7.0));
        w = w / (w.x + w.y + w.z);
    }
    var r = madd(madd(madd(mzero(), m1, w.x), m2, w.y), m3, w.z);
    if (mode == 3u) {
        // Histogram-preserving: blend Gaussianised albedo, restore variance, inverse LUT.
        let g = (m1.alb * w.x + m2.alb * w.y + m3.alb * w.z - 0.5) / length(w) + 0.5;
        r.alb = vec3<f32>(textureSampleLevel(t_lut, s, vec2<f32>(g.x, 0.5), 0.0).r,
                          textureSampleLevel(t_lut, s, vec2<f32>(g.y, 0.5), 0.0).g,
                          textureSampleLevel(t_lut, s, vec2<f32>(g.z, 0.5), 0.0).b);
    }
    return r;
}

fn sample_material(world: vec2<f32>, wdx: vec2<f32>, wdy: vec2<f32>) -> M {
    let rep = u.p0.z;
    let uv = world / rep; let dx = wdx / rep; let dy = wdy / rep;
    switch VARIANT {
        case 0u: { return fetch(uv, dx, dy); }
        case 1u: {
            var m = fetch(uv, dx, dy);
            m.alb *= 1.0 + 0.18 * fbm(world / u.p0.w, 4, 999u);
            return m;
        }
        case 2u: {
            var m = fetch(uv, dx, dy);
            let mm = world / (u.p0.w * 8.0);
            m.alb *= 0.82 + 0.36 * textureSampleGrad(t_macro, s, mm, wdx / (u.p0.w * 8.0), wdy / (u.p0.w * 8.0)).r;
            return m;
        }
        case 3u: {
            let k = (fbm(world / 3.0, 3, 55u) * 0.5 + 0.5) * 8.0;
            let i = floor(k); let f = fract(k);
            let o1 = hash3f(vec2<i32>(i32(i), 0), 7u).xy;
            let o2 = hash3f(vec2<i32>(i32(i) + 1, 0), 7u).xy;
            let b = smoothstep(0.1, 0.9, f);
            return madd(madd(mzero(), fetch(uv + o1, dx, dy), 1.0 - b), fetch(uv + o2, dx, dy), b);
        }
        case 4u: { return hex(uv, dx, dy, 0u); }
        case 5u: { return hex(uv, dx, dy, 1u); }
        case 6u: { return hex(uv, dx, dy, 2u); }
        case 7u: { return hex(uv, dx, dy, 3u); }
        default: { return fetch(uv, dx, dy); }
    }
}

// Triplanar over a synthetic, slowly varying surface normal so all three projections are live.
fn triplanar(world3: vec3<f32>, wdx: vec3<f32>, wdy: vec3<f32>, use_hex: bool) -> M {
    let tilt = vec2<f32>(fbm(world3.xz / 40.0, 2, 3u), fbm(world3.xz / 40.0 + 17.0, 2, 4u));
    let n = normalize(vec3<f32>(tilt.x * 1.5, 1.0, tilt.y * 1.5));
    var b = pow(abs(n), vec3<f32>(4.0));
    b = b / (b.x + b.y + b.z);
    var r = mzero();
    if (use_hex) {
        let rep = u.p0.z;
        r = madd(r, hex(world3.zy / rep, wdx.zy / rep, wdy.zy / rep, 1u), b.x);
        r = madd(r, hex(world3.xz / rep, wdx.xz / rep, wdy.xz / rep, 1u), b.y);
        r = madd(r, hex(world3.xy / rep, wdx.xy / rep, wdy.xy / rep, 1u), b.z);
    } else {
        let rep = u.p0.z;
        r = madd(r, fetch(world3.zy / rep, wdx.zy / rep, wdy.zy / rep), b.x);
        r = madd(r, fetch(world3.xz / rep, wdx.xz / rep, wdy.xz / rep), b.y);
        r = madd(r, fetch(world3.xy / rep, wdx.xy / rep, wdy.xy / rep), b.z);
    }
    return r;
}

// Per-pixel procedural stone (no textures): 6-octave fBm + Worley, normal from 3 height taps.
fn worley(p: vec2<f32>) -> vec2<f32> {
    let i = vec2<i32>(floor(p)); var f1 = 9.0; var f2 = 9.0;
    for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
        let c = i + vec2<i32>(x, y);
        let q = vec2<f32>(c) + 0.1 + 0.8 * hash3f(c, 202u).xy;
        let d = distance(q, p);
        if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
    } }
    return vec2<f32>(f1, f2);
}
fn stone_h(p: vec2<f32>) -> f32 {
    let w = worley(p * 3.0);
    return 0.6 * fbm(p * 4.0, 6, 11u) + 0.5 * clamp((w.y - w.x) * 3.0, 0.0, 1.0);
}
fn procedural(world: vec2<f32>) -> M {
    let p = world / u.p0.z;
    let e = 0.004;
    let h = stone_h(p);
    let hx = stone_h(p + vec2<f32>(e, 0.0));
    let hy = stone_h(p + vec2<f32>(0.0, e));
    let n = normalize(vec3<f32>(-(hx - h) / e * 0.02, -(hy - h) / e * 0.02, 1.0));
    let tint = fbm(p * 1.5, 3, 12u);
    let alb = vec3<f32>(0.5 + 0.08 * tint, 0.48 + 0.06 * tint, 0.45) * (0.55 + 0.45 * clamp(h, -1.0, 1.0));
    return M(alb, n, vec3<f32>(1.0, 0.8, 0.0));
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let ndc = vec2<f32>(pos.x / u.res.x * 2.0 - 1.0, 1.0 - pos.y / u.res.y * 2.0);
    let dir = normalize(u.fwd.xyz + ndc.x * u.p0.x * u.right.xyz + ndc.y * u.p0.y * u.up.xyz);
    // Derivatives must be taken in uniform control flow: no early return before them.
    let t = min(-u.eye.y / min(dir.y, -1e-4), 4000.0);
    let w3 = u.eye.xyz + dir * t + vec3<f32>(u.p1.x, 0.0, u.p1.y);
    let world = w3.xz;
    let wdx = dpdx(world); let wdy = dpdy(world);
    let w3dx = dpdx(w3); let w3dy = dpdy(w3);
    var m: M;
    switch VARIANT {
        case 8u: { m = triplanar(w3, w3dx, w3dy, false); }
        case 9u: { m = triplanar(w3, w3dx, w3dy, true); }
        case 10u: { m = procedural(world); }
        default: { m = sample_material(world, wdx, wdy); }
    }
    let n = normalize(vec3<f32>(m.n.x, m.n.z, m.n.y));
    let sun = normalize(vec3<f32>(0.55, 0.42, 0.72));
    let c = m.alb * (3.0 * max(dot(n, sun), 0.0) + 0.45 * m.arm.r);
    let fog = 1.0 - exp(-t / 900.0);
    let col = mix(c / (1.0 + c), vec3<f32>(0.55, 0.66, 0.8), fog);
    return vec4<f32>(select(col, vec3<f32>(0.55, 0.66, 0.8), dir.y > -1e-4), 1.0);
}
