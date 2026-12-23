//! CPU reference for the functions in `shaders/sampling-consistency.wgsl`, and the
//! comparison of a GPU run with it. Plain f32 without fused multiply-add.

// Bit-level arithmetic on small, known ranges.
#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    clippy::cast_possible_wrap,
    clippy::many_single_char_names,
    clippy::similar_names
)]

use std::fmt::Write as _;

/// Bytes per result of the shader's `Out` struct.
pub const RESULT_BYTES: usize = 32;

const NAMES: [&str; 4] = [
    "gradient noise (8 fixed gradients)",
    "fBm, 5 octaves",
    "fract(sin(dot)) hash",
    "Worley F1^2 (pcg3d jitter)",
];

/// pcg3d, Jarzynski & Olano, "Hash Functions for GPU Rendering", JCGT 9(3), 2020.
#[must_use]
pub fn pcg3d(v: [u32; 3]) -> [u32; 3] {
    let mut v = v.map(|a| a.wrapping_mul(1_664_525).wrapping_add(1_013_904_223));
    v[0] = v[0].wrapping_add(v[1].wrapping_mul(v[2]));
    v[1] = v[1].wrapping_add(v[2].wrapping_mul(v[0]));
    v[2] = v[2].wrapping_add(v[0].wrapping_mul(v[1]));
    v = v.map(|a| a ^ (a >> 16));
    v[0] = v[0].wrapping_add(v[1].wrapping_mul(v[2]));
    v[1] = v[1].wrapping_add(v[2].wrapping_mul(v[0]));
    v[2] = v[2].wrapping_add(v[0].wrapping_mul(v[1]));
    v
}

/// The hash used for a lattice cell.
#[must_use]
pub fn cell_hash(cx: i32, cy: i32, salt: u32) -> u32 {
    pcg3d([cx as u32, cy as u32, salt])[0]
}

fn gradient(cx: i32, cy: i32, salt: u32, dx: f32, dy: f32) -> f32 {
    const D: f32 = 0.707_106_77;
    let (gx, gy) = match cell_hash(cx, cy, salt) >> 29 {
        0 => (1.0, 0.0),
        1 => (-1.0, 0.0),
        2 => (0.0, 1.0),
        3 => (0.0, -1.0),
        4 => (D, D),
        5 => (-D, D),
        6 => (D, -D),
        _ => (-D, -D),
    };
    gx * dx + gy * dy
}

fn fade(f: f32) -> f32 {
    f * f * f * (f * (f * 6.0 - 15.0) + 10.0)
}

/// Gradient noise with eight fixed gradients and no transcendental functions.
#[must_use]
pub fn gradient_noise(px: f32, py: f32, salt: u32) -> f32 {
    let (flx, fly) = (px.floor(), py.floor());
    let (ix, iy) = (flx as i32, fly as i32);
    let (fx, fy) = (px - flx, py - fly);
    let (ux, uy) = (fade(fx), fade(fy));
    let n00 = gradient(ix, iy, salt, fx, fy);
    let n10 = gradient(ix + 1, iy, salt, fx - 1.0, fy);
    let n01 = gradient(ix, iy + 1, salt, fx, fy - 1.0);
    let n11 = gradient(ix + 1, iy + 1, salt, fx - 1.0, fy - 1.0);
    let a = n00 + (n10 - n00) * ux;
    let b = n01 + (n11 - n01) * ux;
    a + (b - a) * uy
}

/// Five octaves of [`gradient_noise`].
#[must_use]
pub fn fbm5(px: f32, py: f32) -> f32 {
    let (mut sum, mut amplitude, mut qx, mut qy) = (0.0f32, 0.5f32, px, py);
    for octave in 0..5u32 {
        sum += amplitude * gradient_noise(qx, qy, 17 + octave);
        qx *= 2.0;
        qy *= 2.0;
        amplitude *= 0.5;
    }
    sum
}

/// Squared distance to the nearest jittered lattice point.
#[must_use]
pub fn worley_f1_squared(px: f32, py: f32) -> f32 {
    let (ix, iy) = (px.floor() as i32, py.floor() as i32);
    let mut best = 9.0f32;
    for y in -1..=1 {
        for x in -1..=1 {
            let (cx, cy) = (ix + x, iy + y);
            let h = pcg3d([cx as u32, cy as u32, 202]);
            let jx = (h[0] >> 8) as f32 * (1.0 / 16_777_216.0);
            let jy = (h[1] >> 8) as f32 * (1.0 / 16_777_216.0);
            let dx = cx as f32 + jx - px;
            let dy = cy as f32 + jy - py;
            best = best.min(dx * dx + dy * dy);
        }
    }
    best
}

/// The ubiquitous `fract(sin(dot(p, (12.9898, 78.233))) * 43758.5453)` shader hash.
#[must_use]
pub fn sine_hash(px: f32, py: f32) -> f32 {
    let v = (px * 12.9898 + py * 78.233).sin() * 43_758.547;
    v - v.floor()
}

/// One probe result, laid out like `Out` in `shaders/sampling-consistency.wgsl` (32 bytes).
#[derive(Clone, Copy)]
struct Probe {
    hash: u32,
    values: [f32; 4], // gradient noise, fBm, sine hash, Worley F1^2
}

fn decode(bytes: &[u8]) -> Probe {
    let word = |i: usize| u32::from_ne_bytes(bytes[i * 4..i * 4 + 4].try_into().expect("4 bytes"));
    Probe {
        hash: word(0),
        values: [1, 2, 3, 4].map(|i| f32::from_bits(word(i))),
    }
}

/// The sample positions, as `x, y` pairs.
#[must_use]
pub fn probe_points(n: u32) -> Vec<f32> {
    // Coordinates at three magnitudes (1, 100 and 10 000 lattice units) from the same hash.
    (0..n)
        .flat_map(|i| {
            let h = pcg3d([i, 77, 5]);
            let scale = [1.0f32, 100.0, 10_000.0][(i % 3) as usize];
            [h[0], h[1]].map(|v| (v >> 8) as f32 / 16_777_216.0 * scale - scale * 0.5)
        })
        .collect()
}

/// The CPU results for one position, in the order of the shader's `Out` struct.
#[must_use]
pub fn evaluate(x: f32, y: f32) -> (u32, [f32; 4]) {
    (
        cell_hash(x.floor() as i32, y.floor() as i32, 12_345),
        [
            gradient_noise(x, y, 3),
            fbm5(x, y),
            sine_hash(x, y),
            worley_f1_squared(x, y),
        ],
    )
}

/// How often a GPU run produced exactly the CPU's bits.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Comparison {
    /// Compared positions.
    pub points: u32,
    /// Positions with the same integer hash.
    pub hash_identical: u32,
    /// Positions with the same bits, per float function.
    pub identical: [u32; 4],
    /// Largest absolute difference, per float function.
    pub max_abs: [f32; 4],
    /// Positions where the sine hash is off by more than 0.001.
    pub sine_far: u32,
}

impl Comparison {
    /// Compares raw shader output with the CPU at the same `x, y` pairs.
    #[must_use]
    pub fn of(points: &[f32], gpu: &[u8]) -> Self {
        let mut result = Self::default();
        for (point, bytes) in points
            .as_chunks::<2>()
            .0
            .iter()
            .zip(gpu.as_chunks::<RESULT_BYTES>().0)
        {
            let probe = decode(bytes);
            let (hash, cpu) = evaluate(point[0], point[1]);
            result.points += 1;
            result.hash_identical += u32::from(hash == probe.hash);
            for (k, expected) in cpu.iter().enumerate() {
                let error = (expected - probe.values[k]).abs();
                result.identical[k] += u32::from(expected.to_bits() == probe.values[k].to_bits());
                result.max_abs[k] = result.max_abs[k].max(error);
            }
            result.sine_far += u32::from((cpu[2] - probe.values[2]).abs() > 1e-3);
        }
        result
    }

    /// The report format of `docs/experiments/non-repetitive-generation/results/consistency-*.json`.
    #[must_use]
    pub fn json(&self, adapter: &str) -> String {
        let adapter = adapter.replace('\\', "\\\\").replace('"', "\\\"");
        let mut json = format!(
            "{{\"adapter\": \"{adapter}\", \"points\": {}, \"pcg3d_bit_identical\": {}, \"sine_hash_abs_error_above_1e-3\": {}, \"functions\": [",
            self.points, self.hash_identical, self.sine_far
        );
        for (k, name) in NAMES.iter().enumerate() {
            let separator = if k == 0 { "" } else { ", " };
            let _ = write!(
                json,
                "{separator}{{\"name\": \"{name}\", \"bit_identical\": {}, \"max_abs\": {:e}}}",
                self.identical[k], self.max_abs[k]
            );
        }
        json.push_str("]}\n");
        json
    }
}
