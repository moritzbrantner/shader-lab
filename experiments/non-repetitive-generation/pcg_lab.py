"""Prototype harness: non-repetitive texture sampling, repetition metrics and renders.

Everything is deterministic: integer hashing (pcg3d, Jarzynski & Olano 2020) keyed by
(seed, cell coordinates); no global RNG stream is consumed in an order-dependent way.
Float maths is float64 in numpy for clarity; the GPU-cost and CPU/GPU consistency
experiments live in ../gpubench.
"""
from __future__ import annotations

import numpy as np

U32 = np.uint32
M32 = 0xFFFFFFFF


# --------------------------------------------------------------------------------------
# Hashing (counter-based, order-independent)
# --------------------------------------------------------------------------------------

def pcg3d(x, y, z):
    """pcg3d from Jarzynski & Olano, "Hash Functions for GPU Rendering", JCGT 2020."""
    with np.errstate(over="ignore"):
        v = [np.asarray(x).astype(U32), np.asarray(y).astype(U32), np.asarray(z).astype(U32)]
        v = [a * U32(1664525) + U32(1013904223) for a in v]
        v[0] = v[0] + v[1] * v[2]
        v[1] = v[1] + v[2] * v[0]
        v[2] = v[2] + v[0] * v[1]
        v = [a ^ (a >> U32(16)) for a in v]
        v[0] = v[0] + v[1] * v[2]
        v[1] = v[1] + v[2] * v[0]
        v[2] = v[2] + v[0] * v[1]
    return v


def to_signed_u32(a):
    return np.asarray(a).astype(np.int64).astype(U32)


def hash_cell(ix, iy, seed, stream=0):
    """Three uniform floats in [0,1) per integer cell, keyed by (seed, stream)."""
    key = (int(seed) * 0x9E3779B1 + int(stream) * 0x85EBCA77) & M32
    h = pcg3d(to_signed_u32(ix), to_signed_u32(iy), np.full(np.shape(ix), key, dtype=U32))
    return [a.astype(np.float64) / 4294967296.0 for a in h]


# --------------------------------------------------------------------------------------
# Noise (periodic-capable gradient noise, fBm, Worley)
# --------------------------------------------------------------------------------------

def _fade(t):
    return t * t * t * (t * (t * 6 - 15) + 10)


def gradient_noise(x, y, seed, period=None):
    """2-D gradient noise in [-1,1]; optional integer lattice period for tileable output."""
    ix = np.floor(x).astype(np.int64)
    iy = np.floor(y).astype(np.int64)
    fx = x - ix
    fy = y - iy

    def grad(cx, cy, dx, dy):
        if period is not None:
            cx = np.mod(cx, period)
            cy = np.mod(cy, period)
        a, _, _ = hash_cell(cx, cy, seed, 101)
        ang = a * 2 * np.pi
        return np.cos(ang) * dx + np.sin(ang) * dy

    n00 = grad(ix, iy, fx, fy)
    n10 = grad(ix + 1, iy, fx - 1, fy)
    n01 = grad(ix, iy + 1, fx, fy - 1)
    n11 = grad(ix + 1, iy + 1, fx - 1, fy - 1)
    u = _fade(fx)
    v = _fade(fy)
    return 1.41421356 * ((n00 * (1 - u) + n10 * u) * (1 - v) + (n01 * (1 - u) + n11 * u) * v)


def fbm(x, y, seed, octaves=6, lacunarity=2.0, gain=0.5, period=None):
    total = np.zeros_like(x, dtype=np.float64)
    amp, freq, norm = 1.0, 1.0, 0.0
    for o in range(octaves):
        p = None if period is None else int(round(period * freq))
        total += amp * gradient_noise(x * freq, y * freq, seed + 7919 * o, p)
        norm += amp
        amp *= gain
        freq *= lacunarity
    return total / norm


def worley(x, y, seed, period=None):
    """Returns (F1, F2, cell id hash) for a jittered-grid point process."""
    ix = np.floor(x).astype(np.int64)
    iy = np.floor(y).astype(np.int64)
    f1 = np.full(x.shape, 9.0)
    f2 = np.full(x.shape, 9.0)
    idh = np.zeros(x.shape)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            cx, cy = ix + dx, iy + dy
            kx, ky = (cx, cy) if period is None else (np.mod(cx, period), np.mod(cy, period))
            jx, jy, h = hash_cell(kx, ky, seed, 202)
            px = cx + 0.1 + 0.8 * jx - x
            py = cy + 0.1 + 0.8 * jy - y
            d = np.sqrt(px * px + py * py)
            closer = d < f1
            f2 = np.where(closer, f1, np.minimum(f2, d))
            idh = np.where(closer, h, idh)
            f1 = np.where(closer, d, f1)
    return f1, f2, idh


# --------------------------------------------------------------------------------------
# Synthetic material processes (ground truth for "non-repetitive" = one realisation of the
# same stochastic process over the whole area, never tiled)
# --------------------------------------------------------------------------------------

def rock_process(x, y, seed, period=None):
    """Isotropic stochastic stone: fBm + Worley crevices. x,y in pattern units."""
    h = 0.6 * fbm(x * 4, y * 4, seed, 6, period=None if period is None else period * 4)
    f1, f2, _ = worley(x * 3, y * 3, seed + 1, None if period is None else period * 3)
    h += 0.5 * np.clip((f2 - f1) * 3.0, 0, 1)
    tint = fbm(x * 1.5 + 11, y * 1.5 + 3, seed + 2, 3, period=None if period is None else period * 1.5)
    base = np.stack([0.50 + 0.08 * tint, 0.48 + 0.06 * tint, 0.45 + 0.03 * tint], -1)
    shade = 0.55 + 0.45 * np.clip(h, -1, 1)
    alb = np.clip(base * shade[..., None] * 1.25, 0, 1)
    return alb, h


def bark_process(x, y, seed, period=None):
    """Anisotropic: vertical furrows (stretched noise along y)."""
    p = None if period is None else period
    h = fbm(x * 10, y * 1.2, seed, 5, period=None if p is None else p * 10)
    h = 1 - np.abs(h) * 2.2
    h += 0.25 * fbm(x * 30, y * 6, seed + 5, 3, period=None if p is None else p * 30)
    alb = np.stack([0.30 + 0.12 * h, 0.24 + 0.09 * h, 0.17 + 0.05 * h], -1)
    return np.clip(alb, 0, 1), h


# --------------------------------------------------------------------------------------
# Texture sampling
# --------------------------------------------------------------------------------------

class Texture:
    """Wrapped, mip-mapped texture (float64, HxWxC, linear values)."""

    def __init__(self, img):
        img = np.asarray(img, dtype=np.float64)
        if img.ndim == 2:
            img = img[..., None]
        self.levels = [img]
        while self.levels[-1].shape[0] > 1:
            a = self.levels[-1]
            a = 0.25 * (a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2])
            self.levels.append(a)
        self.size = img.shape[0]

    def _bilinear(self, level, u, v):
        a = self.levels[level]
        n = a.shape[0]
        x = u * n - 0.5
        y = v * n - 0.5
        x0 = np.floor(x).astype(np.int64)
        y0 = np.floor(y).astype(np.int64)
        fx = (x - x0)[..., None]
        fy = (y - y0)[..., None]
        x0m, x1m = np.mod(x0, n), np.mod(x0 + 1, n)
        y0m, y1m = np.mod(y0, n), np.mod(y0 + 1, n)
        return ((a[y0m, x0m] * (1 - fx) + a[y0m, x1m] * fx) * (1 - fy)
                + (a[y1m, x0m] * (1 - fx) + a[y1m, x1m] * fx) * fy)

    def sample(self, u, v, lod):
        """Trilinear sample; lod is per-pixel (array) in texels of level 0."""
        lod = np.clip(lod, 0, len(self.levels) - 1)
        l0 = np.floor(lod).astype(np.int64)
        t = (lod - l0)[..., None]
        out = np.zeros(u.shape + (self.levels[0].shape[2],))
        for L in np.unique(l0):
            m = l0 == L
            a = self._bilinear(int(L), u[m], v[m])
            b = self._bilinear(int(min(L + 1, len(self.levels) - 1)), u[m], v[m])
            out[m] = a * (1 - t[m]) + b * t[m]
        return out


def footprint_lod(tex_size, du_dx, dv_dx, du_dy, dv_dy):
    """Isotropic LOD from UV derivatives (as GPUs do without anisotropy)."""
    px = np.sqrt((du_dx * tex_size) ** 2 + (dv_dx * tex_size) ** 2)
    py = np.sqrt((du_dy * tex_size) ** 2 + (dv_dy * tex_size) ** 2)
    return np.log2(np.maximum(np.maximum(px, py), 1e-8))


# --------------------------------------------------------------------------------------
# Gaussianisation for histogram-preserving blending (Heitz & Neyret 2018)
# --------------------------------------------------------------------------------------

class Gaussianizer:
    """Per-channel transform T: exemplar histogram -> N(0.5, 1/6) in a decorrelated basis."""

    def __init__(self, img, decorrelate=True):
        flat = img.reshape(-1, img.shape[-1])
        self.mean = flat.mean(0)
        if decorrelate and flat.shape[1] >= 3:
            cov = np.cov((flat - self.mean).T)
            _, vecs = np.linalg.eigh(cov)
            self.basis = vecs
        else:
            self.basis = np.eye(flat.shape[1])
        proj = (flat - self.mean) @ self.basis
        self.sorted = np.sort(proj, axis=0)
        self.n = proj.shape[0]

    def forward(self, img):
        from scipy.special import ndtri
        flat = img.reshape(-1, img.shape[-1])
        proj = (flat - self.mean) @ self.basis
        out = np.empty_like(proj)
        for c in range(proj.shape[1]):
            r = np.searchsorted(self.sorted[:, c], proj[:, c])
            q = (np.clip(r, 0, self.n - 1) + 0.5) / self.n
            out[:, c] = 0.5 + ndtri(q) / 6.0
        return out.reshape(img.shape)

    def inverse(self, g):
        from scipy.special import ndtr
        flat = g.reshape(-1, g.shape[-1])
        out = np.empty_like(flat)
        for c in range(flat.shape[1]):
            q = ndtr((flat[:, c] - 0.5) * 6.0)
            idx = np.clip(q * self.n - 0.5, 0, self.n - 1)
            i0 = np.floor(idx).astype(np.int64)
            i1 = np.minimum(i0 + 1, self.n - 1)
            t = idx - i0
            out[:, c] = self.sorted[i0, c] * (1 - t) + self.sorted[i1, c] * t
        return (out @ self.basis.T + self.mean).reshape(g.shape)


# --------------------------------------------------------------------------------------
# Samplers: world position (metres) -> material channels
# --------------------------------------------------------------------------------------

def _rot(u, v, ang):
    c, s = np.cos(ang), np.sin(ang)
    return c * u - s * v, s * u + c * v


def triangle_grid(u, v):
    """Heitz & Neyret / Deliot & Heitz equilateral triangle grid: barycentrics and vertex ids.

    Skew (u - v/sqrt(3), 2v/sqrt(3)) maps the equilateral lattice to integer coordinates
    (the GLSL column-major reading of their gridToSkewedGrid). Triangle edge = scale/(2 sqrt 3)
    in input units; each vertex's hexagon has a diameter of about 0.58 * scale.
    """
    su = u * 3.4641016
    sv = v * 3.4641016
    gx = su - 0.57735027 * sv
    gy = 1.15470054 * sv
    bx = np.floor(gx).astype(np.int64)
    by = np.floor(gy).astype(np.int64)
    fx, fy = gx - bx, gy - by
    fz = 1.0 - fx - fy
    up = fz > 0
    w1 = np.where(up, fz, -fz)
    w2 = np.where(up, fy, 1 - fy)
    w3 = np.where(up, fx, 1 - fx)
    v1 = (np.where(up, bx, bx + 1), np.where(up, by, by + 1))
    v2 = (np.where(up, bx, bx + 1), np.where(up, by + 1, by))
    v3 = (np.where(up, bx + 1, bx), np.where(up, by, by + 1))
    return (w1, w2, w3), (v1, v2, v3)


class Material:
    """Texture set sharing one UV transform per tap (keeps channels coherent)."""

    def __init__(self, channels: dict, repeat_m: float, rotate: str = "free"):
        self.tex = {k: Texture(v) for k, v in channels.items()}
        self.repeat_m = repeat_m
        self.rotate = rotate  # "free" | "flip" (0/180 deg, anisotropic) | "none"
        self.gauss = {}
        self.gtex = {}
        if "albedo" in channels:
            a = np.asarray(channels["albedo"], dtype=np.float64)
            g = Gaussianizer(a)
            self.gauss["albedo"] = g
            # Heitz & Neyret store T(exemplar) and filter *that*; the inverse LUT is applied
            # after blending. (Per-LOD LUT correction omitted; see the paper, section 4.)
            self.gtex["albedo"] = Texture(g.forward(a))

    def size(self):
        return next(iter(self.tex.values())).size

    def angle(self, a):
        if self.rotate == "free":
            return a * 2 * np.pi
        if self.rotate == "flip":
            return np.floor(a * 2) * np.pi
        return np.zeros_like(a)


def sample_tile(mat, x, y, lod, seed=0):
    u, v = x / mat.repeat_m, y / mat.repeat_m
    return {k: t.sample(u, v, lod) for k, t in mat.tex.items()}


def macro_field(x, y, seed, scale_m=9.0):
    return fbm(x / scale_m, y / scale_m, seed + 999, 4)


def sample_tile_macro(mat, x, y, lod, seed=0, strength=0.18):
    out = sample_tile(mat, x, y, lod, seed)
    m = macro_field(x, y, seed)
    if "albedo" in out:
        out["albedo"] = np.clip(out["albedo"] * (1 + strength * m)[..., None], 0, 1)
    return out


def sample_iq2(mat, x, y, lod, seed=0, index_scale_m=3.0):
    """Quilez's 'technique 3': a low-frequency index selects 2 random offsets, 2 taps."""
    u, v = x / mat.repeat_m, y / mat.repeat_m
    k = (fbm(x / index_scale_m, y / index_scale_m, seed + 55, 3) * 0.5 + 0.5) * 8.0
    i = np.floor(k)
    f = k - i
    ox1, oy1, _ = hash_cell(i, np.zeros_like(i), seed, 7)
    ox2, oy2, _ = hash_cell(i + 1, np.zeros_like(i), seed, 7)
    b = np.clip((f - 0.1) / 0.8, 0, 1)[..., None]
    b = b * b * (3 - 2 * b)
    out = {}
    for kch, t in mat.tex.items():
        a1 = t.sample(u + ox1, v + oy1, lod)
        a2 = t.sample(u + ox2, v + oy2, lod)
        out[kch] = a1 * (1 - b) + a2 * b
    return out


def _hex_taps(mat, x, y, lod, seed, tile_scale, gauss=False):
    u, v = x / mat.repeat_m, y / mat.repeat_m
    (w1, w2, w3), verts = triangle_grid(u / tile_scale, v / tile_scale)
    taps, taps_g = [], []
    for vx, vy in verts:
        ox, oy, ra = hash_cell(vx, vy, seed, 13)
        ang = mat.angle(ra)
        ru, rv = _rot(u, v, ang)
        tap = {k: t.sample(ru + ox, rv + oy, lod) for k, t in mat.tex.items()
               if not (gauss and k == "albedo")}
        if "normal" in tap:
            # Tangent-space normals must be rotated back by the tap's UV rotation.
            n = tap["normal"] * 2 - 1
            nx, ny = _rot(n[..., 0], n[..., 1], -ang)
            tap["normal"] = np.stack([nx, ny, n[..., 2]], -1) * 0.5 + 0.5
        taps.append(tap)
        if gauss:
            taps_g.append(mat.gtex["albedo"].sample(ru + ox, rv + oy, lod))
    if gauss:
        return (w1, w2, w3), taps, taps_g
    return (w1, w2, w3), taps


def sample_hex_linear(mat, x, y, lod, seed=0, tile_scale=0.5):
    (w1, w2, w3), taps = _hex_taps(mat, x, y, lod, seed, tile_scale)
    return {k: taps[0][k] * w1[..., None] + taps[1][k] * w2[..., None] + taps[2][k] * w3[..., None]
            for k in taps[0]}


def sample_hex_hpb(mat, x, y, lod, seed=0, tile_scale=0.5):
    """Histogram-preserving blend (Heitz & Neyret 2018) for albedo; linear for others.

    Note: sampling Gaussianised values through mips is an approximation (the paper filters
    the Gaussianised texture and adjusts the LUT per level); adequate for this comparison.
    """
    (w1, w2, w3), taps, taps_g = _hex_taps(mat, x, y, lod, seed, tile_scale, gauss=True)
    out = {}
    for k in list(taps[0]) + ["albedo"]:
        if k == "albedo":
            g = mat.gauss[k]
            G = taps_g
            Gb = G[0] * w1[..., None] + G[1] * w2[..., None] + G[2] * w3[..., None]
            Gb = (Gb - 0.5) / np.sqrt(w1 ** 2 + w2 ** 2 + w3 ** 2)[..., None] + 0.5
            out[k] = np.clip(g.inverse(Gb), 0, 1)
        else:
            out[k] = taps[0][k] * w1[..., None] + taps[1][k] * w2[..., None] + taps[2][k] * w3[..., None]
    return out


def sample_hex_mikkelsen(mat, x, y, lod, seed=0, tile_scale=0.5, falloff_contrast=0.6, exp=7.0,
                         weight_channel="albedo"):
    """Luminance/height-weighted sharpening of hex weights (Mikkelsen 2022, JCGT 11(3))."""
    (w1, w2, w3), taps = _hex_taps(mat, x, y, lod, seed, tile_scale)
    lw = np.array([0.299, 0.587, 0.114])
    def lum(t):
        a = t[weight_channel]
        return a[..., 0] if a.shape[-1] == 1 else a[..., :3] @ lw
    D = np.stack([lum(t) for t in taps], -1)
    D = (1 - falloff_contrast) + falloff_contrast * D
    W = D * np.stack([w1, w2, w3], -1) ** exp
    W = W / np.maximum(W.sum(-1, keepdims=True), 1e-12)
    return {k: sum(taps[i][k] * W[..., i:i + 1] for i in range(3)) for k in taps[0]}


SAMPLERS = {
    "tile": sample_tile,
    "tile+macro": sample_tile_macro,
    "iq-2tap": sample_iq2,
    "hex-linear": sample_hex_linear,
    "hex-hpb": sample_hex_hpb,
    "hex-mikkelsen": sample_hex_mikkelsen,
}


def sample_hex_mikkelsen_macro(mat, x, y, lod, seed=0):
    out = sample_hex_mikkelsen(mat, x, y, lod, seed)
    m = macro_field(x, y, seed)
    out["albedo"] = np.clip(out["albedo"] * (1 + 0.18 * m)[..., None], 0, 1)
    return out


SAMPLERS["hex-mikkelsen+macro"] = sample_hex_mikkelsen_macro


# --------------------------------------------------------------------------------------
# Planar synthesis (orthographic, constant texel density) for metrics
# --------------------------------------------------------------------------------------

def synth_plane(mat, sampler, extent_m, px, seed, lod=None):
    xs = (np.arange(px) + 0.5) / px * extent_m
    X, Y = np.meshgrid(xs, xs)
    if lod is None:
        texels_per_px = mat.size() * (extent_m / px) / mat.repeat_m
        lod = np.log2(max(texels_per_px, 1e-8))
    L = np.full(X.shape, lod)
    return SAMPLERS[sampler](mat, X, Y, L, seed)


# --------------------------------------------------------------------------------------
# Metrics
# --------------------------------------------------------------------------------------

def luminance(rgb):
    return rgb[..., :3] @ np.array([0.2126, 0.7152, 0.0722])


def acf2d(img):
    a = img - img.mean()
    F = np.fft.rfft2(a)
    ac = np.fft.irfft2(np.abs(F) ** 2, s=a.shape)
    ac /= ac[0, 0]
    return np.fft.fftshift(ac)


def correlation_length(ac):
    """Radius (px) where the radially averaged ACF first falls below 1/e."""
    n = ac.shape[0]
    c = n // 2
    yy, xx = np.indices(ac.shape)
    r = np.hypot(yy - c, xx - c).astype(int)
    prof = np.bincount(r.ravel(), ac.ravel()) / np.bincount(r.ravel())
    below = np.nonzero(prof < 1 / np.e)[0]
    return int(below[0]) if len(below) else n // 4


def acf_peak(img, exclude_px=None):
    """Highest off-centre autocorrelation peak outside the central lobe (repetition score)."""
    ac = acf2d(img)
    n = ac.shape[0]
    c = n // 2
    if exclude_px is None:
        exclude_px = max(4, 3 * correlation_length(ac))
    yy, xx = np.indices(ac.shape)
    r = np.hypot(yy - c, xx - c)
    valid = (r > exclude_px) & (r < n * 0.45)
    i = np.argmax(np.where(valid, ac, -np.inf))
    return float(ac.ravel()[i]), float(r.ravel()[i])


def spectral_peakiness(img):
    """Share of (non-DC) power in isolated spectral spikes: max(P / local median) style score.

    Periodic tiling concentrates energy on the reciprocal lattice; we report the fraction
    of total power in bins exceeding 25x the median of their radial annulus.
    """
    a = img - img.mean()
    P = np.abs(np.fft.fftshift(np.fft.fft2(a))) ** 2
    n = P.shape[0]
    c = n // 2
    yy, xx = np.indices(P.shape)
    r = np.hypot(yy - c, xx - c).astype(int)
    med = np.zeros(r.max() + 1)
    for k in range(r.max() + 1):
        m = r == k
        if m.any():
            med[k] = np.median(P[m])
    ratio = P / np.maximum(med[r], 1e-30)
    ratio[c, c] = 0
    spikes = ratio > 25
    return float(P[spikes].sum() / max(P.sum() - P[c, c], 1e-30))


def patch_max_ncc(img, patch, n_patches, rng_seed, min_sep=None, lattice_period=None, lattice_tol=3):
    """Best normalised cross-correlation of random probe patches against every other location
    at distance >= min_sep. With lattice_period, offsets congruent to the exemplar period are
    excluded: that yields the exemplar's *internal* self-similarity (the null for intentional
    structure such as weave, bricks or cobbles)."""
    from scipy.signal import fftconvolve
    h, w = img.shape
    min_sep = patch * 1.5 if min_sep is None else min_sep
    rs = np.random.default_rng(rng_seed)  # only picks probe locations; deterministic per seed
    out = []
    img2 = img * img
    ones = np.ones((patch, patch))
    S = fftconvolve(img, ones, mode="valid")
    S2 = fftconvolve(img2, ones, mode="valid")
    npx = patch * patch
    var = np.maximum(S2 - S * S / npx, 1e-12)
    for _ in range(n_patches):
        y0 = rs.integers(0, h - patch)
        x0 = rs.integers(0, w - patch)
        p = img[y0:y0 + patch, x0:x0 + patch]
        p = p - p.mean()
        pn = np.sqrt((p * p).sum()) + 1e-12
        cc = fftconvolve(img, p[::-1, ::-1], mode="valid")
        ncc = cc / (pn * np.sqrt(var))
        yy, xx = np.indices(ncc.shape)
        far = np.hypot(yy - y0, xx - x0) >= min_sep
        if lattice_period is not None:
            dy = np.abs(((yy - y0 + lattice_period / 2) % lattice_period) - lattice_period / 2)
            dx = np.abs(((xx - x0 + lattice_period / 2) % lattice_period) - lattice_period / 2)
            far &= ~((dy <= lattice_tol) & (dx <= lattice_tol))
        out.append(float(ncc[far].max()))
    return np.array(out)


def radial_psd(img, bins=48):
    a = img - img.mean()
    P = np.abs(np.fft.fftshift(np.fft.fft2(a))) ** 2
    n = P.shape[0]
    c = n // 2
    yy, xx = np.indices(P.shape)
    r = np.hypot(yy - c, xx - c) / (n / 2)
    edges = np.logspace(np.log10(2 / n), 0, bins + 1)
    out = []
    for i in range(bins):
        m = (r >= edges[i]) & (r < edges[i + 1])
        out.append(P[m].mean() if m.any() else np.nan)
    return np.array(out)


def welch_radial_psd(img, win, bins=24):
    """Radially averaged power spectrum, Hann-windowed, averaged over non-overlapping
    win x win windows (Welch). With win = one repeat, a tiled image yields the exemplar's
    own spectrum, so tiled and stochastic outputs are compared on equal terms."""
    h, w = img.shape
    hann = np.outer(np.hanning(win), np.hanning(win))
    acc = np.zeros((win, win))
    k = 0
    for y in range(0, h - win + 1, win):
        for x in range(0, w - win + 1, win):
            a = img[y:y + win, x:x + win]
            a = (a - a.mean()) * hann
            acc += np.abs(np.fft.fftshift(np.fft.fft2(a))) ** 2
            k += 1
    P = acc / k
    c = win // 2
    yy, xx = np.indices(P.shape)
    r = np.hypot(yy - c, xx - c) / (win / 2)
    edges = np.logspace(np.log10(1.5 / win), 0, bins + 1)
    out = np.array([P[(r >= edges[i]) & (r < edges[i + 1])].mean() if ((r >= edges[i]) & (r < edges[i + 1])).any()
                    else np.nan for i in range(bins)])
    return out, np.sqrt(edges[:-1] * edges[1:])


def psd_distance(a, b, win=None):
    """RMS difference (in dB/10, i.e. log10 units) of the Welch radial spectra."""
    win = win or min(a.shape[0], 128)
    pa, _ = welch_radial_psd(a, win)
    pb, _ = welch_radial_psd(b, win)
    m = np.isfinite(pa) & np.isfinite(pb) & (pa > 0) & (pb > 0)
    return float(np.sqrt(np.mean((np.log10(pa[m]) - np.log10(pb[m])) ** 2)))


def hf_energy_ratio(a, b, win=None, frac=0.25):
    """Share of spectral energy above `frac` of Nyquist, a over b (blur/ghosting -> < 1)."""
    win = win or min(a.shape[0], 128)
    pa, f = welch_radial_psd(a, win)
    pb, _ = welch_radial_psd(b, win)
    hi = f >= frac
    m = np.isfinite(pa) & np.isfinite(pb)
    return float(np.nansum(pa[hi & m]) / np.nansum(pa[m]) / (np.nansum(pb[hi & m]) / np.nansum(pb[m])))


def contrast_ratio(img, ref):
    return float(img.std() / ref.std())


def w1_histogram(a, b):
    qa = np.quantile(a.ravel(), np.linspace(0.005, 0.995, 199))
    qb = np.quantile(b.ravel(), np.linspace(0.005, 0.995, 199))
    return float(np.mean(np.abs(qa - qb)) / (b.std() + 1e-12))


def seam_ratio(img, period_px):
    """Mean |gradient| on lines at multiples of period_px relative to all lines."""
    gx = np.abs(np.diff(img, axis=1))
    cols = np.arange(gx.shape[1])
    on = (np.mod(cols + 1, period_px) == 0)
    return float(gx[:, on].mean() / gx.mean())
