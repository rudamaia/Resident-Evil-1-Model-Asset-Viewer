# Corrected original character action derivatives

The existing character GLBs used an incorrect compound Euler order: `Rz * Ry * Rx` instead of native RE1's `Rx * Ry * Rz`. Direct accessor comparison found the same incorrect torso/arm quaternions in the old EMD ready pose and first recovered EMW ready pose.

This utility creates separate review derivatives from the actual EMD bytes and corresponding original full-body GLB. It reuses corrected `psxQuaternion` and preserves the original complete mesh, materials, rig hierarchy, inverse bind matrices and auxiliary `UnmappedPart_XX` joints. It replaces animation channels and adds provenance in the derivative; source inputs remain unchanged.

```sh
node tools/native-emw/character-actions.mjs \
  --disc '/path/to/Resident Evil (USA).bin' \
  --base-glbs /path/to/Assets/Residence/LocalRE1/Source \
  --out /path/to/Assets/Residence/LocalRE1/CharacterActions

node --test tools/native-emw/character-actions.test.mjs
```

Default scope: `CHAR10`, `CHAR11`, `CHAR12`, `CHAR13`, `EM1024`. Optional `--models` accepts a distinct subset. `--fps` defaults to 30 and controls uniform preview timing; source speed words are retained but not applied. Output uses sibling `LocalRE1/CharacterActions`, keeping weapon-bank replacement isolated.

Source pelvis height is applied on Bone_00 using
`bindLocalY - unitScale * (Origin.y - character.restRoot.y)`. Bind X/Z,
all child rest positions, geometry, bind poses and actor/world movement stay
unchanged. Complete source XYZ offsets and movement vectors remain available
for audit. Batch, per-model and GLB/animation extras record
`rootPoseHeightApplied: true`, while `rootMotionApplied: false` explicitly
keeps gameplay locomotion outside the source pose. Model provenance includes
the native rest-root position and original GLB bind-root translation. The
native EMW README documents PC `Joint_move` and bio-lib evidence for this
absolute pose height; the exporter does not accumulate it or add Speed.x/z.

Outputs are five `<ID>-source-actions.glb` files plus `character-actions-manifest.json`. The batch format is `RE1 corrected character actions batch v1`, with `exportedCharacters`, `failures`, `errors`, requested IDs, disc layout, `rotationOrder: "RxRyRz"`, and pending review/timing/root-motion flags. Model records include raw EMD/base GLB/output GLB SHA256, output bytes, complete/native joint counts, frame stride/offset, original/exported clip counts and filename.

Every original header retains its index. Empty headers remain explicit records with `status: "empty-native-header"` and no zero-key animation. Nonempty clips use `Clip_###_OriginalSource`; the previous GLB name is recorded as `originalExportClipName`. Records retain frame references, unsigned high16 words, signed Euler triples, root offsets and movement vectors. A one-pose clip receives a second identical preview key for importer compatibility without changing the recorded source count. Export labels do not approve gameplay semantics.

The existing read-only random-access ISO/raw-BIN adapter reads input. Per-model failures appear in the manifest and return exit code 2 after remaining models are processed; partial exports are diagnostic failures. Input/CLI failures also return nonzero.

Synthetic tests cover bounded parsing, malformed offsets/strides/references, empty headers, untouched whole rig/geometry/BIN prefix, independent compound-axis matrix action, absolute source height with a nonzero bind shift and preserved children/horizontal position, both disc layouts, all-five scope and partial failure. Actual source rendering and gameplay validation remain necessary. Primary rotation-order evidence and the independent basis-vector regression are in the native EMW README and `export.test.mjs`.
