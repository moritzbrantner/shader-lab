#!/usr/bin/env bash
# Fetch the CC0 inputs of the non-repetitive generation experiment, pinned by SHA-256, and
# decode them: asset-tooling's `greyhaven-terrain` (Poly Haven ground materials, the textures
# mmorpg's ground layers use) and `procedural-materials` rolling releases.
#
#   bash experiments/non-repetitive-generation/fetch-textures.sh [out_dir]   # default target/pcg-textures
#
# Needs: gh (authenticated), sha256sum, tar, ktx (KTX-Software 4.4+), python3.
# The rolling releases may be replaced; the pins make that fail loudly instead of silently
# measuring different textures.
set -euo pipefail

out="${1:-target/pcg-textures}"
repo="moritzbrantner/asset-tooling"
mkdir -p "$out"

fetch() { # release tar sha256
  local release="$1" tar="$2" sha="$3" dir="$out/$1"
  mkdir -p "$dir"
  if [[ ! -f "$dir/$tar" ]] || ! echo "$sha  $dir/$tar" | sha256sum --check --quiet; then
    gh release download "$release" -R "$repo" -D "$dir" --pattern "$tar" --clobber
    echo "$sha  $dir/$tar" | sha256sum --check --quiet || {
      echo "$release: $tar no longer matches its pin $sha (the rolling release was replaced)" >&2
      exit 1
    }
  fi
  tar -xf "$dir/$tar" -C "$dir"
}

fetch greyhaven-terrain greyhaven.terrain.tar 024f3eede7a346664075bbb7de36fcb4b8fafaee5c1b1720f8d5be6eefe26a92
fetch procedural-materials procedural-materials.tar b9fddc04945ba188c2b6d5ce1668a968f0ad7ddd46e31f419915f4fbf83db1e1

# Level 0 as PNG (CPU harness) and the full mip chain as BC7 KTX2 (GPU benchmark).
python3 - "$out" <<'PY'
import json, os, subprocess, sys
out = sys.argv[1]
def images(scene):
    g = json.load(open(scene))
    for im in g["images"]:
        yield im["name"], os.path.normpath(os.path.join(os.path.dirname(scene), im["uri"]))
for layer in ["grass", "rock", "gravel", "mud", "sand", "forest", "path"]:
    scene = f"{out}/greyhaven-terrain/scenes/greyhaven.terrain.{layer}/default.gltf"
    for name, src in images(scene):
        os.makedirs(f"{out}/png", exist_ok=True)
        subprocess.run(["ktx", "extract", "--transcode", "rgba8", "--level", "0", src, f"{out}/png/{name}.png"], check=True)
        if layer == "grass":
            subprocess.run(["ktx", "transcode", "--target", "bc7", src, f"{out}/{name}.bc7.ktx2"], check=True)
for mat in ["stone.rock", "stone.cobble", "wood.bark.oak", "wood.planks.oak", "cloth.linen", "cloth.wool"]:
    scene = f"{out}/procedural-materials/scenes/procedural.{mat}/1024.gltf"
    for name, src in images(scene):
        subprocess.run(["ktx", "extract", "--transcode", "rgba8", "--level", "0", src, f"{out}/png/{name}.png"], check=True)
PY
echo "textures in $out"
