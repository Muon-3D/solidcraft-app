#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
fixture="$(mktemp -d ./KAN-12372-test.XXXXXX)"
trap 'rm -rf "$fixture"' EXIT
mkdir "$fixture/build"
printf '<title>SolidCraft</title>\n' >"$fixture/build/index.html"
printf '{"name":"Muon CAD"}\n' >"$fixture/build/manifest.webmanifest"
printf '<svg/>\n' >"$fixture/build/muon-cad-mark.svg"
printf '// Service worker fixture\n' >"$fixture/build/sw.js"
if bash assemble.sh "$fixture/site" --local "$fixture/build"; then
  echo "Expected the assembly to reject the upstream product title" >&2
  exit 1
fi
test ! -e "$fixture/site"
printf '<title>Muon CAD</title>\n' >"$fixture/build/index.html"
touch "$fixture/build/solidcraft-mark.svg"
if bash assemble.sh "$fixture/site" --local "$fixture/build"; then
  echo "Expected the assembly to reject the upstream mark" >&2
  exit 1
fi
test ! -e "$fixture/site"
rm "$fixture/build/solidcraft-mark.svg"
bash assemble.sh "$fixture/site" --local "$fixture/build"
diff -r "$fixture/build" "$fixture/site"
echo 'Local assembly rejects upstream branding and copies the Muon CAD build'
