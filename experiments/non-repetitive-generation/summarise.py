"""Aggregate experiment outputs into Markdown tables.

Usage: python3 summarise.py <out_root>   (expects exp1/metrics.json, exp3/scatter.json)
"""
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

COLS = [
    ("acf_peak", "ACF peak", "{:.3f}"),
    ("spectral_spike_share", "spike share", "{:.3f}"),
    ("dup_rate", "dup. patches", "{:.2f}"),
    ("contrast_ratio", "contrast", "{:.2f}"),
    ("hist_w1", "hist. W1", "{:.3f}"),
    ("psd_log_rmse", "PSD log-RMSE", "{:.3f}"),
    ("hf_energy_ratio", "HF energy", "{:.2f}"),
]


def fmt(vals, f):
    vals = [v for v in vals if v is not None and np.isfinite(v)]
    if not vals:
        return "–"
    if len(vals) == 1:
        return f.format(vals[0])
    return f.format(np.mean(vals)) + " ± " + f.format(np.std(vals)).lstrip("0")


def main():
    root = Path(sys.argv[1])
    rows = json.loads((root / "exp1" / "metrics.json").read_text())
    groups = defaultdict(list)
    order = []
    for r in rows:
        k = (r["material"], r["sampler"])
        if k not in groups:
            order.append(k)
        groups[k].append(r)
    print("| material | sampler | n | " + " | ".join(c[1] for c in COLS) + " |")
    print("|" + "---|" * (3 + len(COLS)))
    for k in order:
        g = groups[k]
        cells = [fmt([x.get(c[0]) for x in g], c[2]) for c in COLS]
        print(f"| {k[0]} | {k[1]} | {len(g)} | " + " | ".join(cells) + " |")
    print()
    sc = root / "exp3" / "scatter.json"
    if sc.exists():
        s = json.loads(sc.read_text())
        print("| process | points/m² | NN min (m) | NN mean (m) | NN CV | violations | lattice spike | chunk-order invariant |")
        print("|---|---|---|---|---|---|---|---|")
        for name, r in s.items():
            ci = r.get("chunk_invariant")
            ci = "–" if ci is None else ("yes" if ci[0] else f"no ({ci[1]} vs {ci[2]})")
            print(f"| {name} | {r['density_per_m2']:.3f} | {r['nn_min']:.3f} | {r['nn_mean']:.3f} | {r['nn_cv']:.3f} | {r['violations_lt_r']} | {r['lattice_spectrum_peak']:.1f} | {ci} |")


if __name__ == "__main__":
    main()
