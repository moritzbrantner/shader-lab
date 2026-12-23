//! Lets the browser compare its own GPU with the CPU reference.

use noise_reference::Comparison;
use wasm_bindgen::prelude::wasm_bindgen;

/// The sample positions for the shader, as `x, y` pairs.
#[wasm_bindgen]
#[must_use]
pub fn probe_points(count: u32) -> Vec<f32> {
    noise_reference::probe_points(count)
}

/// Compares the shader's raw output with the CPU and returns the report as JSON.
#[wasm_bindgen]
#[must_use]
pub fn compare(points: &[f32], gpu: &[u8], adapter: &str) -> String {
    Comparison::of(points, gpu).json(adapter)
}
