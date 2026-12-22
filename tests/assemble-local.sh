#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
fixture="$(mktemp -d ./KAN-12372-test.XXXXXX)"
trap 'rm -rf "$fixture"' EXIT
node tests/stand-in.mjs "$fixture/build" >/dev/null
node -e "import('./tests/stand-in.mjs').then(s => s.makeShell(process.argv[1]))" "$fixture/shell"
assemble() { bash assemble.sh "$1" --local "$fixture/build" "$fixture/shell"; }
refused() {
  if assemble "$1"; then
    echo "Expected the assembly to refuse: $2" >&2
    exit 1
  fi
}
cp "$fixture/build/index.html" "$fixture/index.html"
printf '<title>SolidCraft</title>\n' >"$fixture/build/index.html"
refused "$fixture/site" "the upstream product title"
test ! -e "$fixture/site"
cp "$fixture/index.html" "$fixture/build/index.html"
touch "$fixture/build/solidcraft-mark.svg"
refused "$fixture/site" "the upstream mark"
test ! -e "$fixture/site"
rm "$fixture/build/solidcraft-mark.svg"
mkdir "$fixture/build/images"
touch "$fixture/build/images/solidcraft-mark-512.png"
refused "$fixture/site" "nested upstream artwork"
test ! -e "$fixture/site"
rm -r "$fixture/build/images"
mkdir "$fixture/stale"
ln -s missing "$fixture/stale/solidcraft-wordmark.svg"
refused "$fixture/stale" "a stale upstream mark"
test ! -e "$fixture/stale/index.html"
mkdir "$fixture/used"
touch "$fixture/used/index.html"
refused "$fixture/used" "a destination that is not empty"
mv "$fixture/build/model.js" "$fixture/model.js"
printf 'changed\n' >"$fixture/build/model.js"
refused "$fixture/site" "a file that build.json does not list so"
test ! -e "$fixture/site"
test -z "$(find "$fixture" -name '.assembling-*')"
mv "$fixture/model.js" "$fixture/build/model.js"
# The old app may already be there, and stays.
mkdir -p "$fixture/site/classic"
echo old >"$fixture/site/classic/index.html"
assemble "$fixture/site"
test "$(cat "$fixture/site/classic/index.html")" = old
# Only the three stamped files differ from the build.
diff -r -x '*.br' -x '*.gz' -x index.html -x sw.js -x build.json -x compute-worker.js "$fixture/build" "$fixture/site/cad"
grep -q '<meta name="muon-editor" content="[0-9a-f]\{16\}">' "$fixture/site/index.html"
grep -q '/\* @build \*/ const RELEASE = "[0-9a-f]\{16\}"' "$fixture/site/sw.js"
echo 'Local assembly rejects upstream branding and puts the shell at / and the editor at /cad/'
