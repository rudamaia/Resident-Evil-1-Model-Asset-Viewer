# Corrected original enemy source derivatives

The legacy browser exporter used `Rz * Ry * Rx`, omitted source vertical root
pose tracks and left auxiliary objects outside the native joint table fixed at
the model origin. `enemy-actions.mjs` creates separate derivatives for all 36
original enemy IDs. It reuses the corrected native quaternion, GLB and read-only
disc helpers without changing the existing character/weapon exporters.

```sh
node tools/native-emw/enemy-actions.mjs \
  --disc '/path/to/Resident Evil (USA).bin' \
  --base-glbs /path/to/Assets/Residence/LocalRE1/Source \
  --out /path/to/Assets/Residence/LocalRE1/EnemyActions

node --test tools/native-emw/enemy-actions.test.mjs
```

The default scope is the 18 original enemy IDs in each Chris/Jill scenario,
excluding the separate armed Security profile. `--models` permits a distinct
subset; `--fps` defaults to 30 for uniform preview timing. Source speed words
remain recorded and are not applied as certified original-game timing. The
source disc and legacy GLBs are read-only; output must be outside the legacy
source directory. Each failed model is reported and causes exit code 2.

## Source and geometry contract

The bounded decoder accepts native skeletons with up to 64 connected joints,
checks parent graphs and section/frame bounds, and retains every native header,
source frame reference, unsigned high16 word, signed Euler triple, root offset
and movement vector. All source rotations use the existing `RxRyRz` helper.
Each existing source clip name is retained in its corrected bank; the bank path
and hashes distinguish it from the legacy asset without breaking own-source
Death/GroundMove identity guards. Newly recovered headers without a legacy name
use `Clip_###_OriginalSource` and remain explicitly unreviewed.
Source vertical root position is applied relative to the source rest root and
the legacy normalization shift. Actor movement and horizontal root motion remain
game-owned. Empty native headers remain explicit records, never invented clips.

Mesh attributes, triangle indices, materials, textures and the legacy BIN prefix
remain unchanged. Native joint identities, rest transforms and inverse binds
remain unchanged. Auxiliary assembly changes are explicit exceptions described
by [enemy-assemblies.json](enemy-assemblies.json); unknown extra parts retain
their original static behavior and are listed as unresolved.

## Tyrant heart assembly

All four Tyrant sources expose object 15 as `UnmappedPart_15`, outside their 15
animated native joints. The old exporter gave it an identity inverse bind and
left it under `ModelRoot`, which explains the stationary heart at the feet in
the historical Unity sheet.

The [pinned PC reverse engineering](https://github.com/ecruells/resident-evil-pc-decomp/blob/01730553e0a6430048f9043a5fe3a3de28654208/src/game/entities/Tyrant.cpp)
provides a specific assembly reference: `tyrant_init` clones object 15 at local
source offset `(312, -760, -287)` with zero rotation; `tyrant_draw_heart` uses
joint 1's world matrix. The derivative applies that offset in the matching PSX
source basis and keeps the source-sized part attached. Native pulsing and the
scripted heart-drop sequence are separate behaviors and are not reproduced.

For an auxiliary vertex, the legacy buffer contains `rawPartVertex + shift`.
The new auxiliary inverse bind removes only `shift`, while its parent and local
transform supply `torsoWorld * nativeOffset`. The resulting placement is
`torsoWorld * (nativeOffset + rawPartVertex)`. Recomputing the inverse of the new
world bind would cancel the intended correction and is deliberately avoided.

## Output and review limits

Each `<ID>-source-actions.glb` and `enemy-actions-manifest.json` records raw EMD,
legacy GLB and output SHA256, original indices/counts, complete source records,
rotation/root-height policy and attachment provenance. The manifest format is
`RE1 corrected enemy actions batch v1`; all output has `visualReview: pending`.
Export does not admit new gameplay semantics or claim complete enemy behavior.

Tests cover all current bone-count layouts, independent compound-axis matrix
action, root height, immutable geometry/native joints, four Tyrant attachments,
unknown auxiliary preservation, malformed input, ISO/raw BIN and partial failure.
Actual-source geometry verification and individual Unity Editor images remain
required before acceptance. The legacy reviewed images retain their old source
scope; they do not automatically approve these corrected derivatives.
