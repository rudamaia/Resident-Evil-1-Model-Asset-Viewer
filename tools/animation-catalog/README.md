# Retro animation catalog (pre-Unity CLI)

This tool accepts **self-contained glTF 2.0 GLBs**, from the RE1 Export All ZIP, OpenKumite or another extractor. No game discs, converted assets or previews belong in this repository. No Unity editor or custom user interface is required.

## macOS setup

Use Node 22+ and FFmpeg (only needed for MP4).

```sh
cd tools/animation-catalog
npm install
npx playwright install chromium
brew install ffmpeg
npm test
PREVIEW_TEST=1 npm test
```

The analyzer itself uses only Node's standard library, so `--analyze-only` works without npm install.

## First Tekken 3 test

From a separately cloned copy of [OpenKumite](https://github.com/openkumite/kumite_converter), use your own supported USA PS1 raw BIN disc (SLUS-00402), not an ISO:

```sh
cargo build --release
target/release/kumite_convert --t3 "/path/to/Tekken 3 (USA) (Track 1).bin" "/path/to/tekken3-export"
```

Then from this directory:

```sh
node catalog.mjs "/path/to/tekken3-export" "$HOME/retro-catalog/tekken3" --game tekken3 --analyze-only
node catalog.mjs "/path/to/tekken3-export" "$HOME/retro-catalog/tekken3" --game tekken3 --limit 100 --video
```

The limit applies to evenly spaced **unique** animations, not the entire analysis; remove it to render all unique animations. Initial pass: front/+Z and side/+X contact sheets (six evenly spaced time samples, 192px per view), optional 12 FPS two-view MP4, timing summaries, and exact duplicate sharing. Repeated runs reuse existing PNG/MP4 files keyed by model and clip fingerprints and rendering settings. Use `--size`, `--frames`, `--fps` or `--browser /path/to/Chromium` to adjust. Use a separate output directory; do not commit it. The full disc conversion is upstream, not performed by this tool.

## Catalog

`catalog.json` is machine-readable. Each model includes its relative source path and content hash, mesh/skin/joint counts, clip index and original name, duration, motion features, exact rig+motion fingerprint, canonical duplicate ID, classification status, and contact sheet/video paths. Non-decodable clips or files are recorded as failures instead of silently omitted. Exit 2 indicates partial failures; exit 1 indicates fatal errors. Exact duplicates share the canonical model's preview; a different costume may look different. Different skeletal layouts are intentionally not merged. Original clips stay untouched for selected Unity imports.

Classification is conservative: recognizable source names produce broad labels, truly static motion produces a static-pose label, anonymous/ambiguous motion remains unknown. Local root delta is not asserted to be world-space movement; loop detection is a sampled endpoint heuristic. No automatic AI service upload occurs. Optional `--classifier /absolute/path/to/executable` invokes a **user-provided executable** for unknown clips only, with JSON (clip metadata and PNG path) on stdin and JSON `{"label":"spinning_kick","review":false,"notes":"..."}` on stdout. It can use a local vision model; classifier results are cached beside previews. Delete the relevant .label.json files if switching classifier models. No API key or paid service is required for the default pass.

Limitations: only embedded BIN GLBs; external glTF, compressed geometry extensions and unusual materials need validation. Model facing is not inferred; +Z/+X are fixed viewpoints. Preview bounds are sampled and may miss brief overshoot. Original moveset JSON linkage, near-duplicate motion clustering, and Unity import validation are future adapters/tests, not claimed by this implementation. Proprietary assets are for authorized research/prototyping; tool licenses do not license game data.
