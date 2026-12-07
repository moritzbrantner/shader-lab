"""Experiment 1b: hex cell size against repetition and identity, with ground truth.

Synthetic rock (fBm + Worley cells, 3 cells per repeat): hex cell sizes of 0.25, 0.5, 1 and 2
repeats, three seeds; repetition (ACF peak, duplicate patches) and identity (PSD log-RMSE,
histogram W1 against a non-periodic realisation of the same process, both area-averaged from a
2x supersampled evaluation so the reference is not aliased).

Usage: python3 exp_cellsize.py <out_dir>
"""
import json
import sys
from pathlib import Path

import numpy as np

import pcg_lab as L


def supersampled(proc, px, extent, seed, period=None):
    g = (np.arange(px * 2) + 0.5) / (px * 2) * extent
    X, Y = np.meshgrid(g, g)
    a, _ = proc(X, Y, seed, period=period)
    return a.reshape(px, 2, px, 2, 3).mean((1, 3))


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    px, repeats, patch = 768, 8, 24
    per = px // repeats
    gt = L.luminance(supersampled(L.rock_process, px, repeats, 7))
    tile_alb = supersampled(L.rock_process, 256, 1.0, 7, period=1)
    mat = L.Material({"albedo": tile_alb}, 1.0, "free")
    null = L.patch_max_ncc(gt, patch, 48, rng_seed=99)
    tau = float(np.quantile(null, 0.95))
    rows = [{"sampler": "ground-truth", "cell": None, "seed": 7, "acf": L.acf_peak(gt)[0],
             "dup": float((L.patch_max_ncc(gt, patch, 24, 1234) > tau).mean()), "psd": 0.0, "w1": 0.0}]
    for name in ("hex-hpb", "hex-mikkelsen"):
        for cell in (0.25, 0.5, 1.0, 2.0):
            for seed in (0, 1, 2):
                xs = (np.arange(px) + 0.5) / px * repeats
                X, Y = np.meshgrid(xs, xs)
                lod = np.full(X.shape, np.log2(256 / per))
                fn = L.sample_hex_hpb if name == "hex-hpb" else L.sample_hex_mikkelsen
                img = L.luminance(fn(mat, X, Y, lod, seed, tile_scale=cell)["albedo"])
                rows.append({"sampler": name, "cell": cell, "seed": seed, "acf": L.acf_peak(img)[0],
                             "dup": float((L.patch_max_ncc(img, patch, 24, 1234) > tau).mean()),
                             "psd": L.psd_distance(img, gt, per), "w1": L.w1_histogram(img, gt)})
                print(json.dumps(rows[-1]), flush=True)
    (out / "cellsize.json").write_text(json.dumps({"tau": tau, "rows": rows}, indent=1))


if __name__ == "__main__":
    main()
