# Native SFX recovery for the Residence gameplay slice

## Verified starting point

The game snapshot reviewed is `rudamaia/evilintheresidence` commit `dd5483f105e867dfbc1320dbdf250f4ec4b4fbbe`. It contains 21 manually supplied OGG files totaling 197,947 bytes, represented by 15 distinct Git blobs. The six footstep A/B pairs are byte-identical within each surface pair; selecting A or B currently does not produce two different recorded footsteps. Preserve every supplied asset and its metadata.

The exact inventory, byte counts and immutable blob IDs are in `tools/native-sfx/game-slice-sfx-audit.json`. [Source asset directory](https://github.com/rudamaia/evilintheresidence/tree/dd5483f105e867dfbc1320dbdf250f4ec4b4fbbe/Assets/Residence/LocalRE1/SFX).

## Runtime gaps observed

| Gameplay need | Existing behavior in the reviewed game | Recovery/review needed |
|---|---|---|
| Pistol and magnum shots | Both use `re1_bronco` | Identify distinct native shot samples; verify original pitch and event meaning |
| Shotgun fire | Uses `re1_shotgun_pump` at the firing event | Separate blast from pump/cycling and align each to the actual event |
| Knife | Deliberately silent because no mapping was verified | Identify swing/contact candidates separately; contact follows the confirmed blade hit |
| Reload | All firearms use `re1_berreta_magin` | Identify weapon-specific handling and reload steps; avoid assigning a generic magazine cue to shotgun/revolver |
| Player hurt | Uses `re1_hand` | Verify actor-specific vocal/contact response and appropriate variation |
| Footsteps | Stage chooses a surface prefix, then A/B; supplied A/B blobs are duplicates | Recover native variations and verify surface assignments and step timing |
| Enemies | No sound hook in the reviewed enemy actor | Identify attack, hurt, death, movement/voice events with particular attention to zombie and Cerberus |
| Grenade/flash | Uses `re1_bronco` | Separate explosion/flash effects from firearm fire |
| Pickup/heal/equip | Reuses `re1_equip` | Review distinct item/menu/action feedback where the current slice has those actions |
| Spatial audio | Player source has `spatialBlend = 0` | Keep player/UI routing deliberate; enemy/contact cues require separate spatial treatment after sources are approved |

These are code observations, not claims that the manually named sounds have been independently auditioned. Sources: [MercenaryGame](https://github.com/rudamaia/evilintheresidence/blob/dd5483f105e867dfbc1320dbdf250f4ec4b4fbbe/Assets/Residence/Runtime/MercenaryGame.cs), [MercenaryEnemyActor](https://github.com/rudamaia/evilintheresidence/blob/dd5483f105e867dfbc1320dbdf250f4ec4b4fbbe/Assets/Residence/Runtime/MercenaryEnemyActor.cs), [ResidenceSliceBootstrap](https://github.com/rudamaia/evilintheresidence/blob/dd5483f105e867dfbc1320dbdf250f4ec4b4fbbe/Assets/Residence/Runtime/ResidenceSliceBootstrap.cs).

The current balance catalog lists Zombie, Cerberus, Spider, BlackTiger, Crow, Hunter, Wasp, Plant42, Chimera, Adder, Neptune, Tyrant, Yawn and MonsterPlant archetypes. Each needs its own native event evidence; a filename substring alone is insufficient. [Balance source](https://github.com/rudamaia/evilintheresidence/blob/dd5483f105e867dfbc1320dbdf250f4ec4b4fbbe/Assets/Residence/Resources/Mercenaries/GameBalance.json).

## Source access and implementation

Core-01's bounded read-only inventory run `48423754213` found no staged RE1 inputs. The sole evidenced original is the owner's existing USA BIN on `core-mac-01`, SHA256 `cd861d163ce39aa309b15973ba74d89a736c268b651d008a0ddc1068c58e293e`, 680,379,504 bytes. The original remains unchanged and is not copied into Git.

CoreWerk's prepared staging workflow requires a fresh owner exception to the Unity-only Mac policy. Its narrow operation verifies that BIN before and after, reads native ISO directories with the existing pinned reader, and stages only HED/VB audio banks and audio slices from RDT files into a private immutable archive. Full room files, music, streamed voices, movies and the full disc image are excluded. Decoding and catalog work run on core-01.

The independent Python decoder and synthetic tests are in `tools/native-sfx/`. It preserves native sample, slot, program and tone provenance; decodes bounded SPU ADPCM into deduplicated WAV previews; and produces a candidate comparison and a first listening shortlist for the current slice. The full process and limits are documented in that directory's README.

## Evidence boundaries before accepting audio

There are 378 candidate names and 1,391 alternative source records in the pinned primary PC/PSX correspondence metadata. The owned USA disc must supply a matching native path, slot and ADPCM length, with matching program/tone when the primary table provides those fields. All names remain candidates until their decoded sound and native event meaning are reviewed. No sample is named by an unsupported guess.

The preview-rate formula uses native VAB fields and the tone's minimum-note convention. That chosen note is an audition assumption. A correct raw PCM waveform does not prove the original key-on note, hardware pitch quantization, ADSR, gain, reverb, event timing or character identity. Raw records and uncertainty flags are retained so these checks remain possible. The code writes no runtime approval.

The first review pass is capped at 29 unique previews across firearm/handling, knife, footstep, character reaction, Cerberus, zombie and UI/item candidate groups. A group is an organizational aid. For example, `GUN02` is not silently relabeled “reload,” and `KNIFE01` is not silently relabeled “hit.” The full native catalog retains additional variants and unmatched slots.

After native-record and listening checks, integrate only the evidenced cues into distinct event hooks. Keep extraction, sound identity, playback fidelity and gameplay event timing as separate acceptance decisions. The parallel animation/weapon-rig work must keep ownership of its contact and pose changes.

Primary references and metadata attribution are recorded in [the extractor README](../tools/native-sfx/README.md). No original audio has been extracted or accepted merely because the synthetic decoder tests pass.
