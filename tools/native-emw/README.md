# Native RE1 weapon animation export

The original browser Export All ZIP handles EMD character/enemy models and IVM inventory models. It lists EMW files as unsupported. **RE1's genuine weapon-specific forward walk, run, aim entry, firing and reload animations live in EMW files**, so the earlier export cannot provide a complete playable weapon animation set.

This dependency-free Node command adds the missing bank, together with native held-weapon geometry. It reads an already-owned USA PSX source disc or an extracted EMD/EMW pair. It uses an existing original character GLB from this viewer's export to retain the exact model, skin, bone paths and bind normalization. It writes new files; source GLBs and disc files are never modified.

## Run

Node 22 or later; no browser, Unity, npm install or network connection is needed.

```sh
node tools/export-emw.mjs \
  --disc '/path/Resident Evil (USA).bin' \
  --base-glbs '/path/evilintheresidence/Assets/Residence/LocalRE1/Source' \
  --out '/path/emw-export'
```

For a first bounded Chris-shotgun and Jill-handgun review, add `--weapons W03,W12`. Default: process every matching bank in the source. Raw 2352-byte Mode1/Mode2 BIN and 2048-byte ISO are supported. The extractor reads only requested EMD/EMW records, not the entire disc into memory.

An extracted pair also works:

```sh
node tools/export-emw.mjs \
  --emd /path/CHAR10.EMD --emw /path/W03.EMW \
  --base-glb /path/CHAR10.glb --out /path/emw-export
```

Each bank produces:

- `W03-CHAR10-armed.glb`: existing textured character with native weapon replacing original joint14 geometry; source EMW animations on the original rig.
- `W03-CHAR10-weapon.glb`: native weapon geometry in the original character's joint14 local coordinates. Attach with identity local position/rotation/scale to the original Bone_14 and replace the corresponding body geometry. It is deliberately not centered or independently scaled like an inventory item.
- `emw-manifest.json`: per-bank source hashes, character association, exact original clip indices, original frame references and upper16 speed words, candidate community action labels, counts, failures and pending review status.

Missing requested files, incompatible character rigs, malformed/truncated binary sections, invalid indices and unsupported native primitive variants are explicit failures. Exit 0 means every requested bank exported, exit 2 means partial/per-bank failure, exit 1 means a fatal setup error. Always inspect the manifest; a generated GLB is not evidence of correct visual gameplay.

## Native index evidence

Primary sources inspected:

- [MeganGrass/bio-lib animation enums](https://github.com/MeganGrass/bio-lib/blob/6309a92c454a37d4ddec8d0f0c6c1ca49f265545/Common/animation/bio1_anim_state.h).
- [BioClone RE1 state initialization](https://github.com/MeganGrass/bioclone-remake/blob/5345c9ac3a8de6a2f848fb804a6b2812394b72e1/Visual%20Studio%202022/bioclone-remake/Source/app_controller.cpp), `InitPlayerStateBio1`.
- [Native model/weapon loading and joint14 rendering](https://github.com/MeganGrass/bio-lib/blob/6309a92c454a37d4ddec8d0f0c6c1ca49f265545/Common/bio_model.cpp).
- [EDD/EMR parser](https://github.com/MeganGrass/bio-lib/blob/6309a92c454a37d4ddec8d0f0c6c1ca49f265545/Common/bio_animation.cpp).
- [Community EMW filename list](https://www.tapatalk.com/groups/residentevil123/re1-emw-list-t466.html).

Filename prefixes identify matching body geometry: **W0 Chris/CHAR10, W1 Jill/CHAR11, W2 Barry/CHAR12, W3 Rebecca/CHAR13**. Standard suffixes 02/03/04/06 map to handgun/shotgun/revolver/bazooka. Standard firearm clip indices are 2 forward walk, 3 run, 5 aim entry, 6 fire, 7 aim hold, 14 reload when present. Knife, movement/radio, flamethrower and rocket-launcher banks have different maps. Unknown suffixes retain unknown actions. The output calls these community-sourced candidates until native visual review; no numbered NPC/story clip is relabeled by analogy.

The normal player EMD bank is different: EMD002/003 are backward movements in the community implementation, and EMD032 is rocket-launcher aim. They must not be treated as generic forward gait/pistol readiness merely because their rendered poses look plausible.

In `GetDataPtr`, the six logical EMD pointers include an implicit first offset of zero; the stored footer has only five u32 words (20 bytes). EMW likewise has two stored u32 words (8 bytes), for EDD and TMD, with implicit EMR offset zero. Payloads can end directly at these boundaries. The real USA source recovery exposed this distinction, and exact-boundary fixtures now cover TIM pixels and the final TMD polygon without relaxing corruption checks.

## Timing, coordinates and scope

Native EDD frame references encode a low16 pose index and high16 timing/speed word. Both are retained. **Animation timestamps currently use explicit uniform preview FPS (default 30, configurable with `--fps`). Native timing metadata is not applied or certified.** This is recorded in every animation and manifest.

The original frame's pelvis height is applied as a **local Bone_00 translation**:
`localY = bindLocalY - unitScale * (frame.Origin.y - character.restRoot.y)`.
This retains the source GLB normalization shift and original bind hierarchy.
It replaces an absolute source pose height; it is not added repeatedly each
frame. Bind X/Z stay unchanged, gameplay owns actor/world movement, and the
complete original XYZ offsets and movement vectors remain recorded. Batch,
model and animation evidence states `rootPoseHeightApplied: true` and
`rootMotionApplied: false`. Model records also include the source rest-root
position and unchanged GLB bind-root translation used in that equation.

The PC decompilation's [ResetJointTransforms](https://github.com/ecruells/resident-evil-pc-decomp/blob/01730553e0a6430048f9043a5fe3a3de28654208/src/game/EntityModelLoader.cpp)
initializes joints from their rest positions, while [Joint_move](https://github.com/ecruells/resident-evil-pc-decomp/blob/01730553e0a6430048f9043a5fe3a3de28654208/src/game/PlayerAnimations.cpp)
replaces the root translation with the source frame Origin. The linked bio-lib
`DrawFrame` likewise uses source Origin for root height; its extra Speed.y is
zero in every recovered human frame reviewed. Their treatment of Speed.x/z
differs, so those components are preserved as evidence and are not applied.
This local height is required for source crouch/collapse poses to approach the
floor; actual grounding remains a visual review requirement.

Native source Euler rotations compose **Rx × Ry × Rz**, as documented by [PSn00bSDK's RotMatrix matrix definition](https://github.com/Lameguy64/PSn00bSDK/blob/master/libpsn00b/include/psxgte.h) and implemented in the linked bio-lib `DrawFrame` renderer. The native exporter conjugates that matrix into the original character's `diag(-1,-1,+1)` coordinate basis and keeps quaternion antipodal continuity. Native Unity review exposed that copying the browser exporter's reversed Rz × Ry × Rx order caused severe whole-body roll in the shotgun aim pose. A compound-axis matrix-vector regression now guards this difference. This correction is limited to native EMW export; existing original character GLBs and the browser viewer are unchanged. Regenerated native banks still require visual review before gameplay acceptance.

Weapon mesh coordinates inherit the exact character normalization, validated against the source EMD joint positions, parent graph and GLB bone order. Native weapon polygons use their actual CLUT and texture page within the character TIM, with bounds checks. Character body triangles belonging to joint14 are removed in the derivative armed preview to avoid duplicate hands. Original source GLBs remain unchanged.

The implementation supports embedded or omitted 15-joint RE1 weapon skeletons, a single native weapon object, and textured lit triangle/quad TMD primitives. The real USA banks contain embedded skeletons. Their tables are decoded and checked for compatible topology; rest-offset differences are retained in the manifest. Following bio-lib `OpenWeapon`, playback stays bound to the matching original character skeleton rather than replacing its bind positions. Unsupported variants fail instead of silently dropping geometry. It does not retarget incompatible skeletons, generate new motion, synthesize fingers/IK, or assign Wesker a nonexistent W4 bank. PC bonus W08/W18 presence must be checked against the actual input; they are absent from the known USA PSX import manifest.

## Verification

```sh
node --test tools/native-emw/export.test.mjs
```

Tests generate their own binary fixtures: EMD parent graph and TIM, EMW headers/poses/TMD, source skinned GLB, and both ISO and raw BIN images. They check native clip order despite an empty row, high16 timing preservation, source rotation channels, joint14 replacement, shared bind scale, texture origin/palette bounds, input corruption, source rig mismatch, CLI output and partial-failure reporting. No game bytes are committed as fixtures.

After a real export, preview the armed character's entire temporal AimEnter/Fire/Reload and locomotion from side and three-quarter views. Confirm both hands, stock/barrel alignment, transitions and source timing in actual gameplay before promoting candidate labels to verified mappings. The existing `tools/animation-catalog/catalog.mjs` can preview the new self-contained GLBs without Unity.
