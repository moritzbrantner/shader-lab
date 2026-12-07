"""Experiment 3: deterministic, order-independent placement.

Compares placement processes on spacing quality, regularity artefacts, achieved density and
chunk-order independence. All randomness is coordinate-hashed (pcg3d), never a stream.

Usage: python3 exp_scatter.py <out_dir>
"""
import json
import sys
import time
from pathlib import Path

import numpy as np

import pcg_lab as L

R = 1.0           # minimum spacing (metres)
EXTENT = 64.0     # square region side (metres)


def cell_rand(cx, cz, seed, stream, k=0):
    a, b, c = L.hash_cell(cx * 8 + k, cz, seed, stream)
    return a, b, c


def white(seed, n, x0=0.0, z0=0.0, ext=EXTENT):
    i = np.arange(n)
    a, b, _ = L.hash_cell(i, np.zeros_like(i), seed, 1)
    return np.stack([x0 + a * ext, z0 + b * ext], -1)


def jittered_grid(seed, spacing, jitter=0.45, x0=0.0, z0=0.0, ext=EXTENT):
    n = int(round(ext / spacing))
    cx, cz = np.meshgrid(np.arange(n) + int(np.floor(x0 / spacing)), np.arange(n) + int(np.floor(z0 / spacing)))
    a, b, _ = L.hash_cell(cx.ravel(), cz.ravel(), seed, 2)
    return np.stack([(cx.ravel() + 0.5 + (a - 0.5) * 2 * jitter) * spacing,
                     (cz.ravel() + 0.5 + (b - 0.5) * 2 * jitter) * spacing], -1)


def candidates(seed, cell, k, x0, z0, x1, z1, stream=3):
    """k hashed candidates per global cell, each with a hashed priority."""
    cx0, cz0 = int(np.floor(x0 / cell)), int(np.floor(z0 / cell))
    cx1, cz1 = int(np.ceil(x1 / cell)), int(np.ceil(z1 / cell))
    cx, cz = np.meshgrid(np.arange(cx0, cx1), np.arange(cz0, cz1))
    cx = np.repeat(cx.ravel(), k)
    cz = np.repeat(cz.ravel(), k)
    kk = np.tile(np.arange(k), cx.size // k)
    a, b, p = L.hash_cell(cx * 16 + kk, cz, seed, stream)
    pts = np.stack([(cx + a) * cell, (cz + b) * cell], -1)
    return pts, p, (cx, cz, kk)


def conflicts(pts, r):
    from scipy.spatial import cKDTree
    t = cKDTree(pts)
    pairs = t.query_pairs(r, output_type="ndarray")
    return pairs


def matern2(seed, x0, z0, x1, z1, r=R):
    """One candidate per cell, keep if no conflicting *raw* candidate has higher priority
    (Matérn type-II thinning; what worldgen/asset-tooling do today)."""
    cell = r
    m = r * 2
    pts, p, _ = candidates(seed, cell, 1, x0 - m, z0 - m, x1 + m, z1 + m)
    keep = np.ones(len(pts), bool)
    for i, j in conflicts(pts, r):
        if p[i] < p[j]:
            keep[i] = False
        else:
            keep[j] = False
    inside = (pts[:, 0] >= x0) & (pts[:, 0] < x1) & (pts[:, 1] >= z0) & (pts[:, 1] < z1)
    return pts[keep & inside]


def priority_mis(seed, x0, z0, x1, z1, r=R, k=4, rounds=8):
    """Bounded-depth priority dart throwing: k hashed candidates per cell; in each round a
    candidate is accepted if it beats every still-undecided conflicting candidate, and
    neighbours of accepted ones are rejected. The outcome of a point depends only on
    candidates within rounds*r, so a halo of rounds*r makes chunks exactly order-independent."""
    cell = r / np.sqrt(2)
    halo = (rounds + 1) * r
    pts, p, _ = candidates(seed, cell, k, x0 - halo, z0 - halo, x1 + halo, z1 + halo, stream=4)
    pairs = conflicts(pts, r)
    n = len(pts)
    state = np.zeros(n, np.int8)  # 0 undecided, 1 accepted, -1 rejected
    nbr = [[] for _ in range(n)]
    for i, j in pairs:
        nbr[i].append(j)
        nbr[j].append(i)
    for _ in range(rounds):
        und = np.nonzero(state == 0)[0]
        if und.size == 0:
            break
        acc = [i for i in und if all(state[j] != 0 or p[j] < p[i] for j in nbr[i]) and all(state[j] != 1 for j in nbr[i])]
        for i in acc:
            state[i] = 1
        for i in acc:
            for j in nbr[i]:
                if state[j] == 0:
                    state[j] = -1
    inside = (pts[:, 0] >= x0) & (pts[:, 0] < x1) & (pts[:, 1] >= z0) & (pts[:, 1] < z1)
    return pts[(state == 1) & inside], int((state[inside] == 0).sum())


def bridson(seed, x0, z0, ext, r=R, k=30):
    """Classic Bridson (2007), sequential: depends on generation order (seeded stream)."""
    rng = np.random.default_rng(seed)
    cell = r / np.sqrt(2)
    gw = int(np.ceil(ext / cell))
    grid = -np.ones((gw, gw), int)
    p0 = rng.uniform(0, ext, 2)
    pts = [p0]
    grid[int(p0[1] / cell), int(p0[0] / cell)] = 0
    active = [0]
    while active:
        idx = active[rng.integers(len(active))]
        base = pts[idx]
        found = False
        for _ in range(k):
            ang = rng.uniform(0, 2 * np.pi)
            rad = rng.uniform(r, 2 * r)
            q = base + rad * np.array([np.cos(ang), np.sin(ang)])
            if not (0 <= q[0] < ext and 0 <= q[1] < ext):
                continue
            gx, gy = int(q[0] / cell), int(q[1] / cell)
            ok = True
            for yy in range(max(gy - 2, 0), min(gy + 3, gw)):
                for xx in range(max(gx - 2, 0), min(gx + 3, gw)):
                    j = grid[yy, xx]
                    if j >= 0 and np.sum((pts[j] - q) ** 2) < r * r:
                        ok = False
                        break
                if not ok:
                    break
            if ok:
                pts.append(q)
                grid[gy, gx] = len(pts) - 1
                active.append(len(pts) - 1)
                found = True
                break
        if not found:
            active.remove(idx)
    return np.array(pts) + np.array([x0, z0])


def thomas_cluster(seed, x0, z0, x1, z1, parent_cell=8.0, mean_children=9, sigma=1.6, r=0.6):
    """Ecological clustering: hashed parents per cell (Thomas process), children by hashed
    Gaussian offsets, then priority thinning for a small minimum spacing."""
    m = 4 * sigma
    cx0, cz0 = int(np.floor((x0 - m) / parent_cell)), int(np.floor((z0 - m) / parent_cell))
    cx1, cz1 = int(np.ceil((x1 + m) / parent_cell)), int(np.ceil((z1 + m) / parent_cell))
    out, pri = [], []
    for cz in range(cz0, cz1):
        for cx in range(cx0, cx1):
            a, b, c = L.hash_cell(np.array([cx]), np.array([cz]), seed, 5)
            if c[0] > 0.6:
                continue
            px, pz = (cx + a[0]) * parent_cell, (cz + b[0]) * parent_cell
            n = 3 + int(c[0] / 0.6 * 2 * (mean_children - 3))
            i = np.arange(n)
            u1, u2, pr = L.hash_cell(cx * 64 + i, np.full(n, cz), seed, 6)
            g = np.sqrt(-2 * np.log(np.maximum(u1, 1e-12)))
            out.append(np.stack([px + sigma * g * np.cos(2 * np.pi * u2), pz + sigma * g * np.sin(2 * np.pi * u2)], -1))
            pri.append(pr)
    pts = np.concatenate(out)
    p = np.concatenate(pri)
    keep = np.ones(len(pts), bool)
    for i, j in conflicts(pts, r):
        if p[i] < p[j]:
            keep[i] = False
        else:
            keep[j] = False
    inside = (pts[:, 0] >= x0) & (pts[:, 0] < x1) & (pts[:, 1] >= z0) & (pts[:, 1] < z1)
    return pts[keep & inside]


# ------------------------------------------------------------------------------ metrics

def nn_stats(pts, r):
    from scipy.spatial import cKDTree
    d, _ = cKDTree(pts).query(pts, 2)
    nn = d[:, 1]
    return {"n": len(pts), "density_per_m2": len(pts) / EXTENT ** 2, "nn_min": float(nn.min()),
            "nn_mean": float(nn.mean()), "nn_cv": float(nn.std() / nn.mean()),
            "violations_lt_r": int((nn < r * 0.999).sum())}


def pair_correlation(pts, rmax=4.0, nb=40):
    from scipy.spatial import cKDTree
    t = cKDTree(pts)
    edges = np.linspace(0, rmax, nb + 1)
    counts = t.count_neighbors(t, edges)
    shells = np.diff(counts).astype(float)
    lam = len(pts) / EXTENT ** 2
    area = np.pi * (edges[1:] ** 2 - edges[:-1] ** 2)
    # edge-corrected approximation: interior points only weigh fully; fine for comparison
    g = shells / (len(pts) * lam * area)
    return ((edges[1:] + edges[:-1]) / 2).tolist(), g.tolist()


def lattice_spectrum_peak(pts, res=256):
    """Max of the point-pattern periodogram (excluding DC), normalised: lattices -> spikes."""
    img = np.zeros((res, res))
    ij = np.clip((pts / EXTENT * res).astype(int), 0, res - 1)
    np.add.at(img, (ij[:, 1], ij[:, 0]), 1)
    P = np.abs(np.fft.fftshift(np.fft.fft2(img - img.mean()))) ** 2 / len(pts)
    c = res // 2
    P[c - 1:c + 2, c - 1:c + 2] = 0
    return float(P.max())


def chunk_invariance(fn, chunk, order_seed):
    """Generate EXTENT in chunks of `chunk` in a shuffled order; compare with one-shot."""
    whole = fn(0.0, 0.0, EXTENT, EXTENT)
    n = int(EXTENT / chunk)
    order = np.random.default_rng(order_seed).permutation(n * n)
    parts = []
    for o in order:
        x0, z0 = (o % n) * chunk, (o // n) * chunk
        parts.append(fn(x0, z0, x0 + chunk, z0 + chunk))
    pieced = np.concatenate(parts)
    a = np.unique(np.round(whole, 9), axis=0)
    b = np.unique(np.round(pieced, 9), axis=0)
    same = a.shape == b.shape and np.array_equal(a, b)
    return bool(same), len(a), len(b)


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    seed = 11
    res = {}
    sets = {}
    t = time.time(); sets["white noise"] = white(seed, 2600); res["white noise"] = {"secs": time.time() - t}
    t = time.time(); sets["jittered grid (mmorpg-style, ±0.45)"] = jittered_grid(seed, 1.25); res["jittered grid (mmorpg-style, ±0.45)"] = {"secs": time.time() - t}
    t = time.time(); sets["Matérn II, 1 candidate/cell (worldgen today)"] = matern2(seed, 0, 0, EXTENT, EXTENT); res["Matérn II, 1 candidate/cell (worldgen today)"] = {"secs": time.time() - t}
    t = time.time(); pm, und = priority_mis(seed, 0, 0, EXTENT, EXTENT); sets["priority dart throwing, 4 cand/cell, 8 rounds"] = pm
    res["priority dart throwing, 4 cand/cell, 8 rounds"] = {"secs": time.time() - t, "undecided_after_rounds": und}
    t = time.time(); sets["Bridson (sequential, whole region)"] = bridson(seed, 0, 0, EXTENT); res["Bridson (sequential, whole region)"] = {"secs": time.time() - t}
    # Bridson per 16 m chunk, independently seeded: seam violations
    parts = []
    for cz in range(4):
        for cx in range(4):
            parts.append(bridson(seed * 1000 + cz * 4 + cx, cx * 16.0, cz * 16.0, 16.0))
    sets["Bridson per 16 m chunk (independent)"] = np.concatenate(parts)
    res["Bridson per 16 m chunk (independent)"] = {}
    sets["Thomas clusters + 0.6 m thinning"] = thomas_cluster(seed, 0, 0, EXTENT, EXTENT)
    res["Thomas clusters + 0.6 m thinning"] = {}
    for name, pts in sets.items():
        rmin = 0.6 if "Thomas" in name else R
        res[name].update(nn_stats(pts, rmin))
        res[name]["lattice_spectrum_peak"] = lattice_spectrum_peak(pts)
        rr, g = pair_correlation(pts)
        res[name]["pcf_r"], res[name]["pcf_g"] = rr, g
        np.save(out / f"pts_{len(res[name]['pcf_r'])}_{abs(hash(name)) % 100000}.npy", pts)
    # chunk-order independence (16 m chunks, shuffled order)
    res["Matérn II, 1 candidate/cell (worldgen today)"]["chunk_invariant"] = chunk_invariance(lambda a, b, c, d: matern2(seed, a, b, c, d), 16.0, 3)
    res["priority dart throwing, 4 cand/cell, 8 rounds"]["chunk_invariant"] = chunk_invariance(lambda a, b, c, d: priority_mis(seed, a, b, c, d)[0], 16.0, 3)
    res["Thomas clusters + 0.6 m thinning"]["chunk_invariant"] = chunk_invariance(lambda a, b, c, d: thomas_cluster(seed, a, b, c, d), 16.0, 3)
    # Bridson: whole vs per-chunk obviously differ; record the seam violations instead.
    (out / "scatter.json").write_text(json.dumps(res, indent=1))
    # Plot
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    names = list(sets)
    fig, axs = plt.subplots(2, 4, figsize=(20, 10.5))
    for ax, name in zip(axs.ravel(), names):
        pts = sets[name]
        m = (pts[:, 0] < 24) & (pts[:, 1] < 24)
        ax.scatter(pts[m, 0], pts[m, 1], s=4, c="#1f4e79")
        if "per 16 m" in name:
            ax.axvline(16, color="#c0392b", lw=0.8); ax.axhline(16, color="#c0392b", lw=0.8)
        r = res[name]
        ax.set_title(f"{name}\nn/m²={r['density_per_m2']:.2f}  NNmin={r['nn_min']:.2f} m  viol={r['violations_lt_r']}  spike={r['lattice_spectrum_peak']:.1f}", fontsize=9)
        ax.set_xlim(0, 24); ax.set_ylim(0, 24); ax.set_aspect("equal"); ax.set_xticks([]); ax.set_yticks([])
    ax = axs.ravel()[-1]
    for name in names:
        ax.plot(res[name]["pcf_r"], res[name]["pcf_g"], label=name, lw=1.2)
    ax.axhline(1, color="#888", lw=0.6)
    ax.set_xlabel("r (m)"); ax.set_ylabel("pair correlation g(r)"); ax.set_ylim(0, 3); ax.legend(fontsize=6)
    fig.tight_layout()
    fig.savefig(out / "scatter.png", dpi=80)
    print(json.dumps({k: {kk: vv for kk, vv in v.items() if not kk.startswith("pcf")} for k, v in res.items()}, indent=1))


if __name__ == "__main__":
    main()
