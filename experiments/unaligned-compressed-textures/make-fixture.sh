#!/usr/bin/env bash
# Rebuild the non-block-aligned BC7 fixture of the unaligned compressed texture experiment.
#
#   bash experiments/unaligned-compressed-textures/make-fixture.sh <castle_wall_slates_diff_2k.jpg>
#
# Source: Poly Haven "castle_wall_slates" diffuse, 2k JPEG (CC0), pinned by SHA-256 below.
# Recipe: crop the top 2048x1542 (the 251:189 aspect), Lanczos-resize to 251x189, encode
# UASTC (quality 2) with KTX-Software, then transcode to BC7 sRGB. The UASTC -> BC7 step is
# the same Basis transcode that Three.js KTX2Loader performs at runtime for the production
# KTX2 assets, so the BC7 blocks (including the padding texels of the partial edge blocks)
# are the ones a browser would actually upload.
#
# Needs: sha256sum, python3 + Pillow, ktx (KTX-Software 4.4+).
set -euo pipefail

src="${1:?usage: make-fixture.sh <castle_wall_slates_diff_2k.jpg>}"
out="web/public/fixtures/castle-wall-slates-251x189.bc7.ktx2"
echo "89e1dce61cf53decf586bd123b9280365e447019ebedaf3b8e48663ab37eab30  $src" | sha256sum --check --quiet

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
python3 - "$src" "$tmp/source.png" <<'PY'
import sys
from PIL import Image
image = Image.open(sys.argv[1]).convert("RGB")
image.crop((0, 0, 2048, 1542)).resize((251, 189), Image.LANCZOS).save(sys.argv[2])
PY
ktx create --format R8G8B8A8_SRGB --assign-tf srgb --encode uastc --uastc-quality 2 "$tmp/source.png" "$tmp/source.uastc.ktx2"
ktx transcode --target bc7 "$tmp/source.uastc.ktx2" "$out"
ktx validate "$out"
sha256sum "$out"
