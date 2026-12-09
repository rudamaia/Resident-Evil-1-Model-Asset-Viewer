# Native NPC weapon source recovery

This entrypoint recovers five omitted USA PSX TMD models as textured, unapproved
source derivatives. It changes no inventory, animation mapping, source body,
calibration or approval record.

| TMD | Original NPC EMD / GLB | Playable correspondence | Original rigid Bone_14 hand triangles |
| --- | --- | --- | ---: |
| WS224 / WS225 | EM1022 | CHAR12, proved separately by the NPC action exporter | 44 |
| WS232 / WS236 | EM1023 | CHAR13, proved separately by the NPC action exporter | 42 |
| WS242 | EM1024 | The same original EM1024 body | 46 |

## Primary evidence and scope

The pinned PC reconstruction's [NPC table and loader](https://github.com/ecruells/resident-evil-pc-decomp/blob/01730553e0a6430048f9043a5fe3a3de28654208/src/game/entities/CharacterNpc.cpp#L98-L185)
select these paths by NPC id and behavior flags. The loader replaces draw data
at joint offset 0x6c8 (14 times the 0x7c joint stride) and processes the TMD with
that NPC's texture bank. It adds no wrist offset.

This establishes source ownership and native draw replacement. It does not
establish a weapon type, muzzle axis or action compatibility with the current
game's rifle/SMG/magnum kits. PC reconstruction evidence is distinguished from
the USA PSX source files, which the Mac job independently reads and hashes.

## Fixed command

    node tools/native-emw/npc-weapons.mjs \
      --disc "/path/Resident Evil (USA).bin" \
      --base-glbs "/path/Assets/Residence/LocalRE1/Source" \
      --out "/path/NpcWeaponSources"

The dedicated output must be a new empty folder outside the original GLBs.
The disc is opened read-only through ISO9660 random access; it is never copied
or fully unpacked. The command reads only three EMDs (8 MiB limit each) and five
TMDs (2 MiB each).

Outputs are WS224-EM1022-weapon.glb, WS225-EM1022-weapon.glb,
WS232-EM1023-weapon.glb, WS236-EM1023-weapon.glb,
WS242-EM1024-weapon.glb and npc-weapon-sources-manifest.json.

Each GLB contains one identity-transformed node with native object0 and embedded
PNG textures from the matching NPC TIM. Conversion reuses the validated
[-X,-Y,+Z] basis, source GLB scale, TMD decoder, winding and texture-page/CLUT
checks. Multiple objects, unsupported primitives, invalid texture addresses,
changed rigs or blended hand geometry require explicit review and fail.

The manifest records exact TMD/EMD/base-GLB/output SHA256 values, object/polygon
counts, texture pages and CLUTs, native attachment and hand replacement proof.
All entries remain visualReview=pending, runtimeMappingApproved=false,
weaponType=unreviewed and barrelCalibration=unreviewed.

## Preserved body and future attachment

The command exports no body geometry. Native hand removal runs only on an
isolated in-memory copy to prove the expected rigid joint14 triangles. Actual
original EM1022/EM1023/EM1024 inputs remove 44/42/46 triangles and retain
637/655/631 triangles; all node graphs and full skin bindings remain unchanged.

A future generated review/gameplay prefab must replace those original hand
triangles before attaching the native TMD at Bone_14 with identity local
position/rotation/scale. Preserve all fifteen native bones and any auxiliary
bone. Full-body NpcCharacterActions sources remain unchanged. Extraction alone
does not approve a weapon type, action or runtime calibration.

## Verification

    node --test --test-concurrency=1 \
      tools/native-emw/export.test.mjs \
      tools/native-emw/npc-weapons.test.mjs

The ten existing EMW fixtures remain unchanged. Four synthetic cases cover all
five sources and immutable inputs; wrong source/rig and blended-hand rejection;
truncation, unsupported addressing and invalid texture coordinates; and complete
ISO/raw-BIN CLI runs with explicit partial failures. No source game data is
embedded. Fixture success does not claim actual TMD extraction or visual review.
