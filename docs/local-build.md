# Building the browser editor locally

Use the matching revisions of the two Muon forks in sibling directories. Run the
editor's build from `solidcraft/apps/solidcraft-web`. The post-build hook writes
the offline manifest and service worker. Keep the editor output together,
including the hashed preload links that let a CAD worker load the same build.

```sh
cd ../solidcraft/apps/solidcraft-web
trunk build --release --public-url ./
cd ../..
cargo xtask web-api-test --site dist/web --smoke
cargo xtask web-api-test --site dist/web
cargo xtask web-offline-test --site dist/web
cd ../solidcraft-app
npm ci --ignore-scripts
npm test
bash assemble.sh site --local ../solidcraft/dist/web
npm run test:build
npm run test:editor
python3 -m http.server 8080 --bind 127.0.0.1 --directory site
```

Use a clean output directory when switching builds. Visit
[localhost](http://127.0.0.1:8080/) in a browser with WebGPU or WebGL 2.
The test server binds to loopback. The local assembly path skips release lookup
and deployment.

The browser test uses the development dependency `playwright-core` 1.62.1
(Apache-2.0) with an installed Chromium. Set `CHROME` to its executable if
needed. The test starts a loopback server, checks the title and body count
in each view, resizes the sample and exercises undo, redo and save/reopen in
the embedded editor. It blocks nonlocal requests. To take fresh screenshots
in a separate directory, run `npm run test:editor -- site captures`.

## On a machine with limited memory

The editor links a large CAD kernel and the complete feature and UI crates.
A host with enough memory for the default release profile is preferable for
release measurements. The 16 GiB Linux development machine used for KAN-12372
needed some extra steps. In the prepared workspace, run
`source /workspace/solidcraft/target-muon/run.env` in a fresh Bash shell
before using the commands above. This environment is local to the checkout.

The development build used Rust 1.99.1 with `wasm32-unknown-unknown`, Clang and
LLVM 19.1.7, Trunk 0.21.14, wasm-bindgen CLI 0.2.129 and Binaryen 129. Match the
wasm-bindgen version to the workspace lockfile. The important Cargo settings were

```sh
export CARGO_BUILD_JOBS=1 CARGO_INCREMENTAL=0 NO_COLOR=true
export CARGO_PROFILE_WEB_RELEASE_LTO=off CARGO_PROFILE_WEB_RELEASE_CODEGEN_UNITS=128
export CARGO_PROFILE_CI_DEBUG=0 CARGO_PROFILE_CI_STRIP=debuginfo CARGO_PROFILE_CI_CODEGEN_UNITS=128
export BINARYEN_CORES=2 RAYON_NUM_THREADS=3 NEXTEST_TEST_THREADS=3
```

Keep large compilers, binding and optimization jobs from overlapping. Cargo
pipelining can overlap compilers even with one job. The local build wrapper
serializes them with a file lock. Disabling LTO raises the size of the input to
the binder. On this machine, the unmodified binder exceeded the memory budget.

The local `target-muon/bin/bind-optimized` wrapper runs Binaryen's
`--strip-debug --remove-unused-module-elements --duplicate-function-elimination
--vacuum --dce --remove-unused-module-elements` passes before binding. It compares
every exported name and kind and the full `__wasm_bindgen_unstable` section with
the linker output. The CLI receives `--no-demangle --remove-name-section`
along with Trunk's arguments. Trunk still runs its normal final size optimization.

The CLI was compiled separately with two host-only memory changes. In
`id-arena` 2.3.0, indices are checked on conversion to 32 bits and returned
and hashed as `usize`. In `walrus` 0.27.2 the parser shrinks instruction
vectors after validation. It collects debug offsets only when preserving the
code transform or using a position callback. These private copies under
`target-muon/cli` both use MIT OR Apache-2.0. The editor's Cargo dependencies,
lockfile and the release workflow are unchanged. On the same full input,
`cmp` confirmed that both the JS and Wasm matched the output of the stock
CLI, which needed disk-backed working memory and failed during cleanup.

Use the normal release toolchain for publishing. Timing data from a development
build should identify its build settings and graphics backend.

The local CI run also had a 32 GiB disk limit. The initial workspace test build
linked examples and released their large executables as it went. Cargo lists
107 examples with `test = false`. Subsequent nextest builds used `--tests` to
build the native test targets without relinking those examples. This leaves
the workspace, test filters, Clippy targets and pass criteria intact. Linker
symbols were stripped from native test binaries to save space.
