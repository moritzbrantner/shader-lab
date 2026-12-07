"""Experiment 2: fixed-camera ground-plane renders (CPU reference, supersampled, mip-filtered).

Identical cameras, sun, material parameters and spatial scale for every sampler; several seeds.
Also: chunk-keyed vs world-keyed seeding (seams), and f32 world-coordinate precision.

Usage: python3 exp_render.py <out_dir> <terrain_png_dir> <kit_png_dir> [--quick]
"""
import json
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

import pcg_lab as L
from exp_textures import srgb_to_linear, to_srgb8

CAMERAS = {
    # name: eye (x, y, z), pitch deg (negative = down), horizontal fov deg
    "eye": ((0.0, 1.7, 0.0), -9.0, 75.0),
    "aerial": ((0.0, 45.0, 0.0), -42.0, 60.0),
    "close": ((0.0, 0.9, 0.0), -50.0, 60.0),
}
SUN = np.array([0.55, 0.42, 0.72])  # (x, y-up, z); fixed for every render
SUN = SUN / np.linalg.norm(SUN)
SKY = np.array([0.55, 0.66, 0.80])


def load_set(d, base, normal, arm, size=512):
    def ld(p, srgb):
        im = Image.open(p).convert("RGB")
        if im.size[0] != size:
            im = im.resize((size, size), Image.LANCZOS)
        a = np.asarray(im, dtype=np.float64) / 255.0
        return srgb_to_linear(a) if srgb else a
    return {"albedo": ld(Path(d) / base, True), "normal": ld(Path(d) / normal, False),
            "arm": ld(Path(d) / arm, False)}


def camera_rays(cam, W, H, ss):
    (ex, ey, ez), pitch, fov = cam
    p = np.radians(pitch)
    fwd = np.array([0.0, np.sin(p), np.cos(p)])
    right = np.array([1.0, 0.0, 0.0])
    up = np.cross(right, fwd) * -1
    tx = np.tan(np.radians(fov) / 2)
    ty = tx * H / W
    xs = ((np.arange(W * ss) + 0.5) / (W * ss) * 2 - 1) * tx
    ys = (1 - (np.arange(H * ss) + 0.5) / (H * ss) * 2) * ty
    X, Y = np.meshgrid(xs, ys)
    d = fwd[None, None] + X[..., None] * right[None, None] + Y[..., None] * up[None, None]
    d /= np.linalg.norm(d, axis=-1, keepdims=True)
    return np.array([ex, ey, ez]), d


def render(mat, sampler, cam, W=800, H=450, ss=2, seed=0, max_dist=600.0, origin=(0.0, 0.0),
           f32_world=False, seed_fn=None):
    eye, d = camera_rays(cam, W, H, ss)
    t = np.where(d[..., 1] < -1e-6, -eye[1] / np.minimum(d[..., 1], -1e-6), np.inf)
    hit = t < max_dist
    wx = eye[0] + t * d[..., 0]
    wz = eye[2] + t * d[..., 2]
    wx = np.where(hit, wx, 0.0)
    wz = np.where(hit, wz, 0.0)
    # Texture LOD from the subsample footprint (screen-space derivatives of world position).
    gx_x = np.gradient(wx, axis=1)
    gx_y = np.gradient(wx, axis=0)
    gz_x = np.gradient(wz, axis=1)
    gz_y = np.gradient(wz, axis=0)
    n = mat.size()
    s = 1.0 / mat.repeat_m
    lod = L.footprint_lod(n, gx_x * s, gz_x * s, gx_y * s, gz_y * s)
    X = wx + origin[0]
    Z = wz + origin[1]
    if f32_world:
        # What a shader sees when world positions are carried in f32 far from the origin.
        X = X.astype(np.float32).astype(np.float64)
        Z = Z.astype(np.float32).astype(np.float64)
    m = hit
    sub = {}
    xs, zs, ls = X[m], Z[m], lod[m]
    if seed_fn is None:
        sub = L.SAMPLERS[sampler](mat, xs, zs, ls, seed)
    else:
        # seed derived per chunk (anti-pattern) -> evaluate each chunk separately
        keys = seed_fn(xs, zs)
        sub = {k: np.zeros((xs.size, 3)) for k in mat.tex}
        for kk in np.unique(keys):
            mm = keys == kk
            r = L.SAMPLERS[sampler](mat, xs[mm], zs[mm], ls[mm], int(kk))
            for k in r:
                sub[k][mm] = r[k]
    alb = sub["albedo"]
    nt = sub["normal"] * 2 - 1
    nt /= np.linalg.norm(nt, axis=-1, keepdims=True) + 1e-9
    # Ground plane: tangent +x, bitangent +z, normal +y.
    nw = np.stack([nt[:, 0], nt[:, 2], nt[:, 1]], -1)
    ndl = np.clip(nw @ SUN, 0, 1)
    ao = sub["arm"][:, 0] if "arm" in sub else 1.0
    col = alb * (3.0 * ndl[:, None] + 0.45 * ao[:, None] * SKY[None])
    img = np.tile(SKY[None, None] * 1.2, (H * ss, W * ss, 1))
    dist = t[m]
    fog = 1 - np.exp(-dist / 900.0)
    img[m] = col * (1 - fog[:, None]) + SKY[None] * 1.2 * fog[:, None]
    img = img / (1 + img)  # Reinhard
    img = img.reshape(H, ss, W, ss, 3).mean((1, 3))
    return img


def strip(imgs, labels, out, pad=6):
    from PIL import ImageDraw
    h, w = imgs[0].shape[:2]
    canvas = Image.new("RGB", (len(imgs) * (w + pad) - pad, h + 22), (20, 20, 20))
    dr = ImageDraw.Draw(canvas)
    for i, (im, lab) in enumerate(zip(imgs, labels)):
        canvas.paste(Image.fromarray(to_srgb8(im ** 2.2)), (i * (w + pad), 22))
        dr.text((i * (w + pad) + 4, 4), lab, fill=(235, 235, 235))
    canvas.save(out, quality=88)


def main():
    out = Path(sys.argv[1])
    tdir, kdir = sys.argv[2], sys.argv[3]
    quick = "--quick" in sys.argv
    out.mkdir(parents=True, exist_ok=True)
    W, H = (480, 270) if quick else (800, 450)
    mats = {
        "grass (mmorpg greyhaven.terrain.grass, 3 m)": (load_set(tdir, "grass-base.png", "grass-normal.png", "grass-arm.png"), 3.0, "free"),
        "rock (mmorpg greyhaven.terrain.rock, 2.7 m)": (load_set(tdir, "rock-base.png", "rock-normal.png", "rock-arm.png"), 2.7, "free"),
        "cobble (procedural-materials stone.cobble, 2 m)": (load_set(kdir, "stone.cobble.baseColor.png", "stone.cobble.normal.png", "stone.cobble.orm.png"), 2.0, "free"),
    }
    samplers = ["tile", "tile+macro", "hex-hpb", "hex-mikkelsen", "hex-mikkelsen+macro"]
    timings = []
    for mname, (chans, rep, rot) in mats.items():
        mat = L.Material(chans, rep, rot)
        short = mname.split(" ")[0]
        for cname, cam in CAMERAS.items():
            imgs = []
            for s in samplers:
                t0 = time.time()
                imgs.append(render(mat, s, cam, W, H, seed=0))
                timings.append({"material": short, "camera": cname, "sampler": s, "cpu_s": time.time() - t0})
                Image.fromarray(to_srgb8(imgs[-1] ** 2.2)).save(out / f"{short}__{cname}__{s}.png")
            strip(imgs, samplers, out / f"strip__{short}__{cname}.jpg")
            print(short, cname, "done", flush=True)
    # Seeds (anti-cherry-picking): grass aerial, hex-mikkelsen+macro, 4 seeds.
    chans, rep, rot = mats["grass (mmorpg greyhaven.terrain.grass, 3 m)"]
    mat = L.Material(chans, rep, rot)
    imgs = [render(mat, "hex-mikkelsen+macro", CAMERAS["aerial"], W, H, seed=s) for s in range(4)]
    strip(imgs, [f"seed {s}" for s in range(4)], out / "seeds__grass__aerial.jpg")
    # Chunk-keyed (anti-pattern) vs world-keyed seeds: 16 m chunks.
    chunk = 16.0
    def per_chunk(x, z):
        cx = np.floor(x / chunk).astype(np.int64)
        cz = np.floor(z / chunk).astype(np.int64)
        return (cx * 73856093 ^ cz * 19349663) & 0x7FFFFFFF
    a = render(mat, "hex-mikkelsen", CAMERAS["aerial"], W, H, seed=0)
    b = render(mat, "hex-mikkelsen", CAMERAS["aerial"], W, H, seed=0, seed_fn=per_chunk)
    strip([a, b], ["world-keyed hash (seamless)", "seed per 16 m chunk (seams)"], out / "chunks__grass__aerial.jpg")
    # f32 world coordinates far from the origin (close-up camera).
    imgs, labs = [], []
    for off in (0.0, 16384.0, 131072.0):
        imgs.append(render(mat, "tile", CAMERAS["close"], W, H, seed=0, origin=(off, off), f32_world=True))
        labs.append(f"f32 world pos, origin +{int(off)} m")
    strip(imgs, labs, out / "precision__grass__close.jpg")
    (out / "render_timings.json").write_text(json.dumps(timings, indent=1))


if __name__ == "__main__":
    main()
