# Corrected original NPC action recovery

This additive source-only command recovers the complete original EM1022 and EM1023 motion banks onto their own unchanged bodies. It proves exact original-body compatibility with CHAR12 and CHAR13, respectively. That compatibility permits a later binding review; it does not classify the motions, approve a weapon, or activate a runtime mapping.

The original five-character `character-actions.mjs` command and the 30-bank EMW command retain their existing selection and output behavior. The shared corrected animation writer has two strictly scoped callers. The original caller still accepts only CHAR10, CHAR11, CHAR12, CHAR13 and EM1024. The new caller accepts only EM1022 and EM1023.

## Run the fixed bounded command

```sh
node --test tools/native-emw/export.test.mjs tools/native-emw/character-actions.test.mjs tools/native-emw/npc-character-actions.test.mjs

node tools/native-emw/npc-character-actions.mjs \
  --disc /path/to/original.bin \
  --base-glbs /path/to/LocalRE1/Source \
  --out /path/to/LocalRE1/NpcCharacterActions
```

The source folder must contain exactly one original GLB for each of EM1022, CHAR12, EM1023 and CHAR13, in its existing nested directories or in a bounded extraction of those four files. The source disc is opened read-only. Only the two exact `PSX/ENEMY/EM1022.EMD` and `PSX/ENEMY/EM1023.EMD` entries are read, with an 8 MiB limit per entry. Both 2048-byte ISO sectors and supported 2352-byte raw BIN layouts use the existing bounded disc reader.

The output folder must be named `NpcCharacterActions` and must be outside the original GLB directory, including after resolving symlinks. There is no model-selection or FPS flag. The command writes only:

- `EM1022-source-actions.glb`
- `EM1023-source-actions.glb`
- `npc-character-actions-manifest.json`

It does not read or rewrite the existing `WeaponBanks` or `CharacterActions` outputs. A model failure produces a failed batch manifest and a nonzero exit code. Existing unrelated files are never deleted. A recovery workflow must require `failures: 0`, `exportedCharacters: 2`, both expected model IDs and matching output hashes before publishing any result.

## Exact original-body proof

| Original NPC | Compatible playable original | Native animated joints | Complete skin entries | Required original headers |
|---|---|---:|---:|---:|
| EM1022 | CHAR12 | 15 | 15 | 59 |
| EM1023 | CHAR13 | 15 | 16 | 65 |

`proveNpcBodyCompatibility` compares the complete original bodies before creating a derivative. It checks every node, node order and hierarchy, rest transform, skin entry and inverse bind matrix; every mesh primitive, material slot, packed attribute and index byte; and materials, samplers, textures, embedded image bytes, scene roots and other body metadata. It uses exact comparison, with no float tolerance. Buffer storage offsets and strides are normalized only after validating the bounds and comparing the actual packed bytes. The unrelated animation banks are excluded.

Each original GLB must independently declare its actual `PSX/ENEMY/<ID>.EMD` identity. Both body labels must have the exact source-derived form. Only these two source labels are ignored for body equivalence, and their original values are retained in the proof:

- `nodes[1].name`: `PSX_ENEMY_EM1022.EMD` versus `PSX_ENEMY_CHAR12.EMD`, or the corresponding EM1023/CHAR13 values.
- `meshes[0].name`: the same source-specific name pair.

The derivative preserves the NPC labels and identity. It never relabels EM1022 as CHAR12 or EM1023 as CHAR13. The original full hand, all auxiliary geometry and all skin entries remain present. No native weapon is attached, no hand geometry is removed, and no retargeting or procedural pose correction occurs in this recovery.

The proof was also run against the actual original GLBs from game commit `e46e52468dda2faa28558626ea976776fa4aa333`, with exact success for both pairs:

| Original | SHA-256 |
|---|---|
| EM1022 | `7446919b04c6606d5f44cc0e49061ff9314561610b312ad24f6d7d398827bccc` |
| CHAR12 | `ec1209771af09ffa745dd08dd1137bb248ebce7feb1a47b29fb99fad6ee6368c` |
| EM1023 | `c82e75ccb3c7cb0c0d2547b0f50fcdad13b2277f66c887713a34877a01c069ba` |
| CHAR13 | `a313140c09b28cc72240658009106722f9a1f0f15d6fa6108c9917b6cfa5bdf5` |

## Source conversion and evidence schema

The correction is the same existing source conversion used by the five-character recovery: native `RxRyRz` rotations, original rig and mesh, and source-authored Bone00 pelvis height. Bone00 X/Z remain bound to their original local values. Actor/world locomotion is not exported.

All 59 or 65 original header indices are retained, including empty headers. Every nonempty source clip is named `Clip_NNN_OriginalSource`. The catalog preserves source pose indices, unsigned high-16 frame metadata, signed raw joint angles, source root offsets and movement records. Empty headers have `status: "empty-native-header"` and no invented animation. One-pose source clips remain recorded as one source pose; their two playback keys only provide a positive clip length for import.

Playback uses an explicit uniform 30 FPS preview. The original frame-speed metadata is recorded without claiming that its native timing has been decoded. The conversion and review fields are:

```json
{
  "rotationOrder": "RxRyRz",
  "previewFps": 30,
  "sourceTimingApplied": false,
  "rootPoseHeightApplied": true,
  "rootMotionApplied": false,
  "visualReview": "pending"
}
```

The animation extras carry the conversion flags; visual review is recorded at batch/model/GLB level. The batch format is `RE1 corrected NPC character actions batch v1`, and each model/GLB format is `RE1 corrected NPC character actions v1`.

Each model retains `id`, `sourceCharacter`, `sourceEmdSha256`, `baseGlbSha256`, `characterGlbSha256`, `outputBytes`, `characterFile`, full clip records and source conversion provenance. It adds:

```json
{
  "playableCharacterId": "CHAR12",
  "playableBaseGlbSha256": "<verified original playable GLB hash>",
  "bodyCompatibility": {
    "format": "RE1 NPC/playable full-body compatibility v1",
    "exact": true,
    "nativeJointCount": 15,
    "skinJointCount": 15,
    "attributesExact": true,
    "indicesExact": true,
    "materialsExact": true,
    "texturesExact": true,
    "restTransformsExact": true,
    "bindMatricesExact": true,
    "hierarchyExact": true,
    "completeBodyPreserved": true,
    "sourceProvenanceValidated": true,
    "animationBanksCompared": false,
    "ignoredSourceNameFields": [
      {"path": "nodes[1].name", "npcValue": "PSX_ENEMY_EM1022.EMD", "playableValue": "PSX_ENEMY_CHAR12.EMD"},
      {"path": "meshes[0].name", "npcValue": "PSX_ENEMY_EM1022.EMD", "playableValue": "PSX_ENEMY_CHAR12.EMD"}
    ]
  }
}
```

For EM1023, the compatible playable ID is CHAR13 and the complete skin count is 16. Source identity and both original-body hashes stay explicit even though the body comparison succeeds.

## Validation and next review

The seven new synthetic fixture cases cover exact complete-body compatibility; rejection of changed vertices, normals, UVs, indices, hand bindings, skin weights, bind matrices, rest transforms, materials, images, scene roots and unrelated labels; complete source headers and raw metadata; identity/count failures; ISO/raw BIN CLI behavior; and explicit failed manifests. The CLI test hashes all four original bases, the source disc and pre-existing sibling manifests/GLBs before and after recovery.

Five deterministic output hashes were generated with the original exporter at `eb70c17b00026b3e1d54463974bd5590f6343a30` and independently compared before and after the shared-writer extraction. They remain identical. All 16 existing exporter tests and seven new cases pass locally. Those fixtures and the actual original-body proof do not replace extraction of the real EMD banks or native GPU playback review.

Next, render the corrected NPC actions at exact source frame ordinals with full-body front/side views, a visible ground plane and truthful static/repeated-frame labels. Inspect locomotion, hit/death grounding, draw/fire/held transitions and any weapon-specific unknown actions. Source weapon props require separate textured attachment and grip review. Neither compatible bodies nor source filenames establish approval for a gameplay weapon kit.
