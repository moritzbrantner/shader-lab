# Non-repetitive generation: CPU harness

The CPU half of [the experiment](../../docs/experiments/non-repetitive-generation.md): texture
sampling strategies, repetition and identity metrics, fixed-camera ground-plane renders and
placement processes. The GPU half (sampling cost, CPU/GPU consistency) is
`examples/sampling_cost.rs`.

Everything is a function of `(seed, integer cell)` through `pcg3d`; nothing consumes an
order-dependent random stream. Probe-patch locations in the metrics come from a fixed NumPy
generator seed and are identical for every sampler.

```sh
bash experiments/non-repetitive-generation/fetch-textures.sh target/pcg-textures
python3 -m venv target/pcg-venv && target/pcg-venv/bin/pip install -r experiments/non-repetitive-generation/requirements.txt
cd experiments/non-repetitive-generation
P=../../target/pcg-venv/bin/python T=../../target/pcg-textures/png O=../../target/pcg-out
$P exp_textures.py $T $O/exp1          # metrics per material x sampler x 5 seeds (~15 min)
$P exp_cellsize.py $O/exp1b            # hex lattice scale against a non-periodic ground truth
$P exp_render.py $O/exp2 $T $T         # fixed cameras, 3 materials x 5 samplers, seeds, chunks, f32
$P exp_render2.py $O/exp2b $T          # the same with the grass normal map de-biased
$P exp_scatter.py $O/exp3              # placement processes, chunk-order invariance
$P summarise.py $O                     # tables used in the report
```

| File | Content |
| --- | --- |
| `pcg_lab.py` | `pcg3d` hashing, gradient/fBm/Worley noise, mip-mapped texture sampling, the samplers (tile, macro, 2-tap index offset, hex linear / histogram-preserving / luminance-weighted), metrics (autocorrelation peak, spectral spike share, patch NCC duplicates, Welch spectra, histogram W1, seam ratio) |
| `exp_textures.py` | Experiment 1: orthographic 8 x 8-repeat surfaces at constant texel density |
| `exp_cellsize.py` | Experiment 1b: hex lattice scale, with an area-averaged non-periodic reference |
| `exp_render.py` | Experiment 2: perspective renders (2x2 supersampled, footprint mip selection), chunk-keyed seeds, f32 world coordinates |
| `exp_render2.py` | Experiment 2b: normal de-biasing |
| `exp_scatter.py` | Experiment 3: white, jittered grid, Matérn II, priority dart throwing, Bridson, Thomas clusters |
| `summarise.py` | Aggregates the JSON outputs into the report tables |

The renderer is a CPU reference for comparing samplers under identical conditions, not the
engine: no shadows, image-based light or tone-mapping parity with render-engine.
