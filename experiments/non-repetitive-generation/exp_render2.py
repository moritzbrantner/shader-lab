"""Experiment 2b: the same fixed cameras with the grass normal map de-biased.

The shipped grass normal map has a mean tangent-space slope of (0.09, 0.08): a periodic height
field cannot have one, and random per-tile rotation turns it into a ~16 % brightness change.
Removing the mean slope (in slope space, then renormalising) isolates the sampler comparison.

Usage: python3 exp_render2.py <out_dir> <terrain_png_dir>
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

import pcg_lab as L
from exp_render import CAMERAS, load_set, render, strip
from exp_textures import to_srgb8


def debias(normal01):
    n = normal01 * 2 - 1
    sx = n[..., 0] / np.maximum(n[..., 2], 1e-3)
    sy = n[..., 1] / np.maximum(n[..., 2], 1e-3)
    sx -= sx.mean()
    sy -= sy.mean()
    m = np.stack([sx, sy, np.ones_like(sx)], -1)
    m /= np.linalg.norm(m, axis=-1, keepdims=True)
    return m * 0.5 + 0.5


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    chans = load_set(sys.argv[2], "grass-base.png", "grass-normal.png", "grass-arm.png")
    before = (chans["normal"] * 2 - 1).reshape(-1, 3).mean(0)
    chans["normal"] = debias(chans["normal"])
    after = (chans["normal"] * 2 - 1).reshape(-1, 3).mean(0)
    print("mean normal before", before.round(4), "after", after.round(4))
    mat = L.Material(chans, 3.0, "free")
    samplers = ["tile", "tile+macro", "hex-hpb", "hex-mikkelsen", "hex-mikkelsen+macro"]
    for cname in ("eye", "aerial", "close"):
        imgs = [render(mat, s, CAMERAS[cname], 800, 450, seed=0) for s in samplers]
        for s, im in zip(samplers, imgs):
            Image.fromarray(to_srgb8(im ** 2.2)).save(out / f"grassdb__{cname}__{s}.png")
        strip(imgs, samplers, out / f"strip__grassdb__{cname}.jpg")
        lum = [float((im[150:] @ [0.2126, 0.7152, 0.0722]).mean()) for im in imgs]
        print(cname, dict(zip(samplers, np.round(lum, 4))))
    imgs = [render(mat, "hex-mikkelsen+macro", CAMERAS["aerial"], 800, 450, seed=s) for s in range(4)]
    strip(imgs, [f"seed {s}" for s in range(4)], out / "seeds__grassdb__aerial.jpg")


if __name__ == "__main__":
    main()
