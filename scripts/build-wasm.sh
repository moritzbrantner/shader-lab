#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

WASM_BINDGEN_VERSION="$(sed -n 's/^wasm-bindgen = "=\([0-9.]*\)"$/\1/p' crates/shader-lab-wasm/Cargo.toml)"
if [[ ! "$WASM_BINDGEN_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "shader-lab-wasm must declare one exact wasm-bindgen version" >&2
  exit 1
fi

rustup target add wasm32-unknown-unknown
if ! command -v wasm-bindgen >/dev/null 2>&1 || [[ "$(wasm-bindgen --version)" != "wasm-bindgen ${WASM_BINDGEN_VERSION}" ]]; then
  cargo install wasm-bindgen-cli --version "${WASM_BINDGEN_VERSION}" --locked
fi

cargo build --release --target wasm32-unknown-unknown -p shader-lab-wasm
rm -rf web/wasm
mkdir -p web/wasm
wasm-bindgen \
  target/wasm32-unknown-unknown/release/shader_lab_wasm.wasm \
  --out-dir web/wasm \
  --target web
