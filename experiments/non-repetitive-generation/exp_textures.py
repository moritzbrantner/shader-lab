"""Experiment 1: repetition and identity metrics per sampler, per material, over seeds.

Usage: python3 exp_textures.py <kit_png_dir> <out_dir> [--quick]
Planar orthographic synthesis at constant texel density (no perspective), albedo luminance.
"""
import json
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

import pcg_lab as L

KIT = {
    # material: (repeat metres, rotation policy, class)
    "stone.rock": (3.0, "free", "stochastic-isotropic"),
    "wood.bark.oak": (1.5, "none", "stochastic-anisotropic"),
    "cloth.wool": (0.7, "flip", "periodic-weave+stochastic"),
    "stone.cobble": (2.0, "free", "cellular-structure"),
    "wood.planks.oak": (2.0, "none", "regular-structure"),
}
SAMPLERS = ["tile", "tile+macro", "iq-2tap", "hex-linear", "hex-hpb", "hex-mikkelsen"]


def srgb_to_linear(a):
    return np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)


def load_albedo(d, name, size):
    im = Image.open(Path(d) / f"{name}.baseColor.png").convert("RGB")
    if im.size[0] != size:
        im = im.resize((size, size), Image.LANCZOS)
    return srgb_to_linear(np.asarray(im, dtype=np.float64) / 255.0)


def to_srgb8(a):
    a = np.clip(a, 0, 1)
    s = np.where(a <= 0.0031308, a * 12.92, 1.055 * a ** (1 / 2.4) - 0.055)
    return (s * 255 + 0.5).astype(np.uint8)


def analyse(img_l, period_px, null_tau, patch, n_patches):
    acf, lag = L.acf_peak(img_l)
    spike = L.spectral_peakiness(img_l)
    ncc = L.patch_max_ncc(img_l, patch, n_patches, rng_seed=1234)
    return {
        "acf_peak": acf,
        "acf_peak_lag_px": lag,
        "spectral_spike_share": spike,
        "dup_rate": float((ncc > null_tau).mean()),
        "ncc_median": float(np.median(ncc)),
    }


def main():
    kit_dir, out_dir = sys.argv[1], Path(sys.argv[2])
    quick = "--quick" in sys.argv
    out_dir.mkdir(parents=True, exist_ok=True)
    seeds = [0, 1] if quick else [0, 1, 2, 3, 4]
    px = 512 if quick else 768
    repeats = 8          # surface spans 8 x 8 repeats -> 96 px per repeat at px=768
    patch = 24
    n_patches = 12 if quick else 24
    exemplar_px = 512
    results = []
    for name, (rep, rot, cls) in KIT.items():
        alb = load_albedo(kit_dir, name, exemplar_px)
        mat = L.Material({"albedo": alb}, rep, rot)
        extent = rep * repeats
        per_rep = px // repeats
        # Exemplar-internal null: the exemplar at the analysis density tiled 3x3, lattice
        # offsets excluded -> its own self-similarity (intentional structure included).
        ex = L.synth_plane(mat, "tile", rep * 3, per_rep * 3, 0)["albedo"]
        null = L.patch_max_ncc(L.luminance(ex), patch, 48, rng_seed=99, lattice_period=per_rep)
        tau = float(np.quantile(null, 0.95))
        ref = L.luminance(L.synth_plane(mat, "tile", extent, px, 0)["albedo"])
        for s in SAMPLERS:
            for seed in (seeds if s != "tile" else [0]):
                t0 = time.time()
                out = L.synth_plane(mat, s, extent, px, seed)["albedo"]
                lum = L.luminance(out)
                m = analyse(lum, per_rep, tau, patch, n_patches)
                m.update({
                    "material": name, "class": cls, "sampler": s, "seed": seed,
                    "contrast_ratio": L.contrast_ratio(lum, ref),
                    "hist_w1": L.w1_histogram(lum, ref),
                    "psd_log_rmse": L.psd_distance(lum, ref, per_rep),
                    "hf_energy_ratio": L.hf_energy_ratio(lum, ref, per_rep),
                    "null_tau_p95": tau,
                    "secs": time.time() - t0,
                })
                results.append(m)
                print(json.dumps({k: (round(v, 4) if isinstance(v, float) else v) for k, v in m.items()}), flush=True)
                if seed == 0:
                    Image.fromarray(to_srgb8(out)).save(out_dir / f"{name}__{s}.png")
    # Synthetic process with ground truth (non-periodic realisation of the same process).
    for proc_name, proc, rot in [("synthetic.rock", L.rock_process, "free"), ("synthetic.bark", L.bark_process, "none")]:
        n_ex = 256
        u = (np.arange(n_ex) + 0.5) / n_ex
        U, V = np.meshgrid(u, u)
        tile_alb, _ = proc(U, V, 7, period=1)
        mat = L.Material({"albedo": tile_alb}, 1.0, rot)
        extent = repeats
        g = (np.arange(px) + 0.5) / px * extent
        GX, GY = np.meshgrid(g, g)
        gt_alb, _ = proc(GX, GY, 7, period=None)
        gt = L.luminance(gt_alb)
        null = L.patch_max_ncc(gt, patch, 48, rng_seed=99)
        tau = float(np.quantile(null, 0.95))
        gm = analyse(gt, px // repeats, tau, patch, n_patches)
        gm.update({"material": proc_name, "class": "ground-truth", "sampler": "ground-truth", "seed": 7,
                   "contrast_ratio": 1.0, "hist_w1": 0.0, "psd_log_rmse": 0.0, "null_tau_p95": tau})
        results.append(gm)
        print(json.dumps(gm), flush=True)
        Image.fromarray(to_srgb8(gt_alb)).save(out_dir / f"{proc_name}__ground-truth.png")
        for s in SAMPLERS:
            for seed in (seeds if s != "tile" else [0]):
                out = L.synth_plane(mat, s, extent, px, seed)["albedo"]
                lum = L.luminance(out)
                m = analyse(lum, px // repeats, tau, patch, n_patches)
                m.update({
                    "material": proc_name, "class": "synthetic", "sampler": s, "seed": seed,
                    "contrast_ratio": L.contrast_ratio(lum, gt),
                    "hist_w1": L.w1_histogram(lum, gt),
                    "psd_log_rmse": L.psd_distance(lum, gt, px // repeats),
                    "hf_energy_ratio": L.hf_energy_ratio(lum, gt, px // repeats),
                    "null_tau_p95": tau,
                })
                results.append(m)
                print(json.dumps({k: (round(v, 4) if isinstance(v, float) else v) for k, v in m.items()}), flush=True)
                if seed == 0:
                    Image.fromarray(to_srgb8(out)).save(out_dir / f"{proc_name}__{s}.png")
    (out_dir / "metrics.json").write_text(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
