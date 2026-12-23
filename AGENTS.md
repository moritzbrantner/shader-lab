# AGENTS.md

## Repository purpose

`shader-lab` is a learning and experiment repository for GPU rendering concepts. Prefer small numbered/explicit experiments and transparent graphics code over framework abstraction.

## Boundaries

- Keep native Rust + `wgpu` + WGSL as the reference implementation path for rendering experiments.
- The website runs browser WebGPU directly for explanations, small equivalent experiments, WGSL editing, and capability analysis. React renders the page around the GPU code, never the GPU code itself.
- Do not add Three.js or another rendering framework. Use WASM to share a Rust implementation with the browser, as `crates/shader-lab-wasm` does with the CPU reference, not merely as a bridge.
- Keep native and browser experiments conceptually aligned. When code is intentionally duplicated across presentation surfaces, keep the source relationship obvious enough that later divergence can be detected and repaired.
- Use an established math crate rather than turning this repository into a linear-algebra implementation project.
- Keep deterministic correctness checks independent of a physical GPU where practical: validate shader source and CPU-side layout/math without requiring display hardware.
- Hardware/driver performance evidence is canary evidence until a controlled benchmark environment exists.

## Validation

Run the narrowest affected checks first, then:

```sh
cargo test
cargo clippy --all-targets -- -D warnings
cargo fmt --all -- --check
./scripts/performance.py check
./scripts/build-wasm.sh && cd web && bun install && bun run check && bun run test:browser
```

`performance.py check` compares the texture reads per pixel with `.performance/results.json`. Run `update` only for an intended change and explain the difference in the pull request.

Before interpreting native/GPU setup failures as product regressions, verify the declared environment fingerprint when `coding-tooling` is available.

Do not make required gates green by retrying deterministic failures. Do not use cross-machine pixel-perfect screenshots as a universal correctness oracle.

## Website

`web/` uses the stack shared by all labs: a Next.js static export with React, TypeScript, Tailwind 4 and `@moritzbrantner/ui`, and Bun for installs, scripts and unit tests. Next.js prerenders the pages. The shared frame is described in [project sites](https://github.com/moritzbrantner/ui/blob/main/docs/project-sites.md). `web/wasm/` is generated.

The editor's examples are the files in `shaders/browser/`, which the Rust tests validate. `web/test/journeys/model.ts` states what visitors can do and must see. It imports nothing from the site. Playwright runs journeys generated from it on software WebGPU, so extend the model with each new page or control.

## Repository knowledge

- `CONTEXT.md` owns the concise graphics vocabulary and project boundary.
- Durable experiment notes belong under `docs/experiments/` when the experiment exists.
- Consequential, expensive-to-reverse architecture decisions belong under `docs/adr/`.
- TODOs must be actionable: `TODO: <action>` or `TODO(#123): <action>`.

## Shared conventions

`conventions.json` selects this repository's modules from
[`coding-agent-conventions`](https://github.com/moritzbrantner/coding-agent-conventions).
No copy is kept here: read the current rules that cover your change at the source,
or list them with `coding-tooling conventions resolve`. This file wins where they
conflict.
