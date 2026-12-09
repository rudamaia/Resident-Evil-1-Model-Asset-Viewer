# Native RE1 sound-bank recovery

This tool recovers source sound-bank samples into an audition catalog. It does not assign gameplay events or replace the owner's existing audio. The current game needs firearm shots and handling, knife swing/contact, footsteps, player reactions, enemy reactions and menu/item feedback.

## Inputs and execution

Use Python 3.9 or newer. The decoder uses the standard library; FFmpeg is optional for one independent synthetic PCM test. Actual extraction belongs on core-01 under CoreWerk's runner allocation policy.

The preferred input is a verified audio-only staging archive. Its schema-2 `audio-inputs.json` names content-addressed blobs and original HED/VB or RDT provenance. Whole HED/VB sound files are retained; RDT files are represented by only their sound slot table, VAB header and sample body. The archive is produced on the original source host only after the owner's explicit staging exception, with source hashes before and after. Core-01 verifies all transported bytes and explicitly records that it did not independently rehash the original disc.

```bash
python3 tools/native-sfx/extract.py \
  --containers /absolute/new-run/audio \
  --input-manifest /absolute/new-run/audio/audio-inputs.json \
  --out /absolute/new-run/catalog
```

The decoder also accepts an already authorized local original disc with `--disc PATH --expected-sha256 HASH`, or the older explicit schema-1 whole-container manifest. It never searches the filesystem for sources. Output must be a new directory.

Limits are 16 MiB per source container, 512 MiB cumulative selected reads, 20,000 decoded native slots and 256 MiB of generated WAVs. The CoreWerk job adds a 512 MiB process address-space limit and a 300-second CPU limit. It publishes only a private audition archive, with runtime publication disabled.

## Outputs and approval state

- `sfx-catalog.json`: every recovered source/slot/tone, raw ADPCM hash, original/source-slice hashes, WAV hashes and decoding details. `gameplayApproved` and `listeningReviewed` remain false.
- `samples/<sha256>.wav`: deduplicated 16-bit mono PCM. The content key includes PCM bytes and the preview sample rate. No gain normalization, program/tone gain, envelope or reverb is synthesized.
- `slice-audition.json`: actual USA PSX record comparisons against the primary cross-platform candidate table, plus a first listening pass of at most 29 distinct previews across firearms/handling, knife, footsteps, character reactions, Cerberus, zombie and UI/item sounds. All additional variants remain in the full catalog. These groups organize review and do not approve event meanings.

Candidate matches require original folder/file/slot and ADPCM length. Where the primary table documents program/tone fields, those must match too. Missing/different records are reported rather than replaced by approximate matches. Unmatched samples retain native identities and receive no invented names.

Exit 0 means the catalog was recovered for audition. Exit 2 means some native containers remain unresolved; the available catalog is retained and clearly marked partial. Any input-integrity failure is fatal. None of these statuses is gameplay acceptance.

## Pitch, envelopes and timing

Raw ADPCM decoding alone does not establish original audible playback. Each native record retains the complete four-byte Capcom slot, complete program/tone records, program/tone volume and pan, center note, fine tuning, minimum/maximum note, pitch-bend bounds, ADSR1/2 and ADPCM loop flags.

The preview rate is calculated as `44100 * 2 ** ((minNote - centerNote + fineTune / 128) / 12)`, rounded to an integer WAV rate. This follows the primary migration project's audition convention. The choice of the tone's minimum note is an audition assumption: the actual original game key-on note, SPU pitch register, pitch bend, event volume, envelope and reverb have not been independently verified. The two unclassified slot bytes are retained without assigning them guessed meanings. The catalog marks this explicitly for every row.

Before production use, verify the actual source event and audition the result at an evidenced pitch/envelope. Match the gameplay event timing separately: a knife contact sound must follow confirmed blade contact; a shotgun pump belongs to cycling; reload may contain several distinct cues. Event naming, playback fidelity and contact timing are separate checks.

## Reproducible primary metadata

`candidate-slot-names.json` contains 1,391 source alternatives for 378 candidate names from `ecruells/resident-evil-pc-decomp`, immutable commit `01730553e0a6430048f9043a5fe3a3de28654208`. These are PC-to-PSX correspondence candidates, not proof of a native event's meaning on the owned USA image. The exact source header has Git blob `909d886c5dcdc8fb72631112528c8988f1782ca0` and SHA256 `ac491e04187ed0265ef4befc05738252c577a82e620ffb95e2f5583d72e7b3ee`.

To rebuild the metadata from that exact source file:

```bash
python3 tools/native-sfx/build_candidate_map.py /path/to/Ps1AudioManifest.h
```

The mapping is adapted from GPL-3.0 metadata; the license is included in `candidate-slot-names.LICENSE.txt`, attribution is to the `ecruells/resident-evil-pc-decomp` contributors, and the original corresponding source is linked below. The decoder and bounded staging implementation were written independently from documented formats. No third-party runtime code is linked into the Unity game by this recovery work.

Primary references:

- [Native bank parser, slot rules and migration behavior](https://github.com/ecruells/resident-evil-pc-decomp/blob/01730553e0a6430048f9043a5fe3a3de28654208/tools/asset_migrator/src/core/Ps1Audio.cpp)
- [VAB programs, tones, ADPCM and pitch implementation](https://github.com/ecruells/resident-evil-pc-decomp/blob/01730553e0a6430048f9043a5fe3a3de28654208/tools/asset_migrator/src/core/Spu.cpp)
- [Exact corresponding candidate metadata source](https://github.com/ecruells/resident-evil-pc-decomp/blob/01730553e0a6430048f9043a5fe3a3de28654208/tools/asset_migrator/src/core/Ps1AudioManifest.h)
- [How the primary project compared native and PC audio](https://github.com/ecruells/resident-evil-pc-decomp/blob/01730553e0a6430048f9043a5fe3a3de28654208/tools/gen_ps1_audio_manifest.py)
- [PlayStation SPU reference](https://psx-spx.consoledev.net/soundprocessingunitspu/)

## Verification

```bash
python3 -m unittest discover -s tools/native-sfx -p 'test_*.py' -v
```

Synthetic fixtures cover signed nibble order, predictor history, clipping, explicit ends/loops, malformed blocks, sparse VAB program packing, all-zero valid slot records, HED/RDT equivalence, source bounds, raw/2048-byte ISO layouts, source mutation, audio-only slice provenance, deduplication and rejection of unsafe staged paths. One fixture compares PCM byte-for-byte with FFmpeg's independent VAG decoder. These tests do not claim that real game audio has already been extracted or heard.

Music/HSB sequencing, XA/XAS voice streams and STR movies are deliberately outside this source-bank recovery. They require separate native timing/channel work if the slice needs them later.
