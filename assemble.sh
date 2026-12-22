#!/usr/bin/env bash
# assemble.sh SITE --local BUILD [SHELL]
#   the Muon CAD site: the shell (SHELL, default web/dist) at /, the editor build BUILD at /cad/.
# assemble.sh SITE
#   the editor alone, from the current release of $CHANNEL (stable or rc), as the Pages workflow runs it.
set -euo pipefail
site="${1:?site directory required}"
mode="${2:-}"
export SOURCE=Muon-3D/solidcraft
CHANNEL="${CHANNEL:-stable}"

has_upstream_mark() {
  [[ -d "$1" ]] && [[ -n "$(find "$1" \( -iname 'solidcraft-mark*' -o -iname 'solidcraft-wordmark*' -o -iname 'solidcraft-lockup*' \) -print -quit)" ]]
}

validate_build() {
  local source="$1"
  test -s "$source/index.html" && test -s "$source/sw.js" &&
    test -s "$source/manifest.webmanifest" && test -s "$source/muon-cad-mark.svg" &&
    grep -Eq '<title>Muon CAD</title>' "$source/index.html" &&
    grep -Eq '"name"[[:space:]]*:[[:space:]]*"Muon CAD"' "$source/manifest.webmanifest" &&
    ! has_upstream_mark "$source" || {
      echo "Expected a Muon CAD web build with its manifest, mark and service worker" >&2
      return 1
    }
  # Copying on top of an older deployment must never leave the old mark public.
  if has_upstream_mark "$site"; then
    echo "The destination contains an upstream mark. Assemble into a clean directory." >&2
    return 1
  fi
}

if [ "$mode" = --local ]; then
  source="${3:?local build directory required}"
  validate_build "$source"
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  node "$here/assemble-site.mjs" "$site" "$source" ${4:+"$4"}
  exit 0
fi
if [ -n "$mode" ]; then
  echo "Usage: $0 SITE [--local BUILD [SHELL]]" >&2
  exit 2
fi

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
  release_dirs=("$tmp"/unpacked/*)
  test "${#release_dirs[@]}" -eq 1
  validate_build "${release_dirs[0]}"
  cp -R "${release_dirs[0]}/." "$site/"
  node "$(dirname "${BASH_SOURCE[0]}")/brand.mjs" "$site"
else
  cat >"$site/index.html" <<'HTML'
<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Design release candidate</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 16px}</style></head><body><h1>No release candidate right now</h1></body></html>
HTML
fi
if [ "$CHANNEL" = rc ]; then
  printf 'User-agent: *\nDisallow: /\n' >"$site/robots.txt"
fi
printf '%s' "$wanted" >"$site/release-tag.txt"
echo "changed=true" >>"$GITHUB_OUTPUT"
