#!/usr/bin/env bash
# Puts the web build of the current release of $CHANNEL (stable or rc) into <site>.
set -euo pipefail
site="${1:?site directory required}"

# Version order, newest last: 0.31.0-rc.2 sorts after 0.31.0-rc.1 and before 0.31.0.
version_sort() { sed 's/-/~/' | sort -V | sed 's/~/-/'; }

stable="$(gh api "repos/$SOURCE/releases?per_page=100" \
  --jq '[.[] | select(.draft == false and .prerelease == false)][0].tag_name // empty')"
test -n "$stable"
tag="$stable"
if [ "$CHANNEL" = rc ]; then
  tag="$(gh api "repos/$SOURCE/releases?per_page=100" \
    --jq '.[] | select(.draft == false and .prerelease == true) | .tag_name' \
    | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+-rc\.[0-9]+$' | version_sort | tail -n1 || true)"
  if [ -n "$tag" ] && [ "$(printf '%s\n%s\n' "${stable#v}" "${tag#v}" | version_sort | tail -n1)" = "${stable#v}" ]; then
    tag=""
  fi
fi
wanted="${tag:-none}"
echo "wanted: $wanted"

if [ -n "${PAGE_URL:-}" ] && [ "${FORCE:-false}" != true ]; then
  live="$(curl -fsSL --max-time 20 "$PAGE_URL/release-tag.txt" 2>/dev/null || true)"
  if [ "$live" = "$wanted" ]; then
    echo "$wanted is already live"
    echo "changed=false" >>"$GITHUB_OUTPUT"
    exit 0
  fi
fi

mkdir -p "$site"
if [ -n "$tag" ]; then
  tmp="$(mktemp -d)"
  gh release download "$tag" --repo "$SOURCE" --pattern "solidcraft-web-*.zip" --pattern SHA256SUMS.txt --dir "$tmp"
  zip="$(find "$tmp" -name 'solidcraft-web-*.zip' | head -n1)"
  test -n "$zip"
  (cd "$tmp" && grep -E "[ *]$(basename "$zip")\$" SHA256SUMS.txt | sha256sum --check --strict)
  unzip -q "$zip" -d "$tmp/unpacked"
  cp -R "$tmp"/unpacked/*/. "$site"/
  test -s "$site/index.html"
  test -s "$site/sw.js"
  # A brotli copy of the wasm at the highest quality (about 57 MB instead of the 84 MB that
  # on-the-fly compression gives): <name>_bg.wasm.br, for the edge to serve to browsers that take
  # br. The wasm itself stays as it is for everything else. Checked by decompressing it again.
  command -v brotli >/dev/null || { sudo apt-get update -qq && sudo apt-get install -y -qq brotli >/dev/null; }
  for wasm in "$site"/*_bg.wasm; do
    brotli -f -q 11 -w 24 -o "$wasm.br" "$wasm"
    cmp <(brotli -d -c "$wasm.br") "$wasm"
    echo "brotli: $(basename "$wasm") $(stat -c %s "$wasm") -> $(stat -c %s "$wasm.br") bytes"
  done
  # The page that brings designs over from the old address. Only stable: the old address hands them
  # to this origin alone. The page warns about designs newer than the highest format this release reads.
  if [ "$CHANNEL" = stable ]; then
    cp extra/move-designs.html extra/move-designs.js "$site"/
    reads="$(gh api "repos/$SOURCE/contents/crates/doc/src/format?ref=$tag" --jq '[.[] | select(.name | test("^v[0-9]+$")) | .name[1:] | tonumber] | max // empty' || true)"
    if [ -n "$reads" ]; then
      pending="$(gh api "repos/$SOURCE/contents/crates/doc/src/format/pending?ref=$tag" --jq '[.[] | select(.name | endswith(".rs"))] | length' || echo 0)"
      [ "$pending" -gt 0 ] && reads=$((reads + 1))
      sed -i "s/data-reads-format=\"\"/data-reads-format=\"$reads\"/" "$site/move-designs.html"
    fi
    echo "move page: release reads design formats up to ${reads:-unknown}"
  fi
else
  cat >"$site/index.html" <<'HTML'
<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>SolidCraft release candidate</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 16px}</style></head><body><h1>No release candidate right now</h1><p><a href="https://app.solidcraft.io/">Open SolidCraft</a> or <a href="https://solidcraft.io/download/">see the downloads</a>.</p></body></html>
HTML
fi
if [ "$CHANNEL" = rc ]; then
  printf 'User-agent: *\nDisallow: /\n' >"$site/robots.txt"
fi
printf '%s' "$wanted" >"$site/release-tag.txt"
echo "changed=true" >>"$GITHUB_OUTPUT"
