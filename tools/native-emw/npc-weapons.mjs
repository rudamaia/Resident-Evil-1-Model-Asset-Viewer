import {readFile,mkdir,readdir,writeFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openDisc} from './iso.mjs';
import {parseCharacterEmd,parseTmd,sha256} from './decode.mjs';
import {GlbWriter,readGlb,readAccessor,rigBinding,removeNativeHand,weaponMesh} from './export.mjs';

const assert=(condition,message)=>{if(!condition)throw new Error(message);};
export const NPC_WEAPONS=Object.freeze({
  WS224:Object.freeze({characterId:'EM1022',playableCharacterId:'CHAR12',skinJointCount:15,handTriangles:44}),
  WS225:Object.freeze({characterId:'EM1022',playableCharacterId:'CHAR12',skinJointCount:15,handTriangles:44}),
  WS232:Object.freeze({characterId:'EM1023',playableCharacterId:'CHAR13',skinJointCount:16,handTriangles:42}),
  WS236:Object.freeze({characterId:'EM1023',playableCharacterId:'CHAR13',skinJointCount:16,handTriangles:42}),
  WS242:Object.freeze({characterId:'EM1024',playableCharacterId:'EM1024',skinJointCount:15,handTriangles:46})
});
const PRIMARY='https://github.com/ecruells/resident-evil-pc-decomp/blob/01730553e0a6430048f9043a5fe3a3de28654208/src/game/entities/CharacterNpc.cpp';

function triangleCount(base) {
  const meshes=new Set(base.json.nodes.filter(n=>n.skin===0&&n.mesh!==undefined).map(n=>n.mesh));
  let count=0;
  for(const mesh of meshes)for(const p of base.json.meshes[mesh].primitives) {
    assert((p.mode??4)===4,'NPC body must contain only triangle primitives');
    const n=p.indices===undefined?base.json.accessors[p.attributes.POSITION].count:readAccessor(base,p.indices).length;
    assert(n%3===0,'Incomplete NPC body triangle');count+=n/3;
  }
  return count;
}

export function exportNpcWeapon(baseBytes,character,tmdBytes,id) {
  const identity=NPC_WEAPONS[id];
  assert(identity,'Only the five explicitly mapped NPC weapon sources are supported');
  assert(character.jointCount===15,'NPC source must retain all fifteen native joints');
  assert(tmdBytes.length>=12&&tmdBytes.length<=2*1024*1024,'NPC TMD size is outside the bounded source scope');
  const before=sha256(baseBytes),base=readGlb(baseBytes);
  assert(base.json.skins?.[0]?.joints.length===identity.skinJointCount,'NPC full skin joint count changed');
  const {unitScale,joints}=rigBinding(base,character,identity);
  assert(joints.length===15,'NPC native skeleton binding is incomplete');
  const objects=parseTmd(Buffer.from(tmdBytes),0);
  assert(objects.length===1,'NPC TMD needs explicit selection when it contains more than one object');
  assert(objects[0].index===0&&objects[0].polygons.length>0,'NPC native object zero has no drawable polygons');
  const bodyCheck=new GlbWriter(base),originalTriangles=triangleCount(base);
  const removedHandTriangles=removeNativeHand(bodyCheck,base,14);
  assert(removedHandTriangles===identity.handTriangles,'NPC original rigid joint14 hand triangle count changed');
  assert(originalTriangles>removedHandTriangles,'Native hand replacement cannot remove the whole body');
  assert(JSON.stringify(bodyCheck.json.skins)===JSON.stringify(base.json.skins)&&JSON.stringify(bodyCheck.json.nodes)===JSON.stringify(base.json.nodes),'Native hand proof changed the original full rig');
  const writer=new GlbWriter(),mesh=weaponMesh(writer,{objects},character,{id},unitScale);
  writer.json.nodes=[{name:id+'_NativeWeapon',mesh,translation:[0,0,0],rotation:[0,0,0,1],scale:[1,1,1]}];
  writer.json.scenes=[{nodes:[0]}];writer.json.scene=0;
  const attachment={boneIndex:14,boneName:'Bone_14',sourceObjectIndex:0,
    localPosition:[0,0,0],localRotation:[0,0,0,1],localScale:[1,1,1],
    replacesOriginalJointDraw:true};
  const handReplacement={boneIndex:14,rigid:true,removedTriangles:removedHandTriangles,
    originalBodyTriangles:originalTriangles,retainedBodyTriangles:originalTriangles-removedHandTriangles,
    completeRigPreserved:true,bodySourceUnchanged:true,bodyGeometryExported:false};
  const proof={format:'RE1 native NPC weapon source v1',id,characterId:identity.characterId,
    playableCharacterId:identity.playableCharacterId,
    sourceWeapon:'PSX/PLAYERS/'+id+'.TMD',sourceCharacter:'PSX/ENEMY/'+identity.characterId+'.EMD',
    sourceTmdSha256:sha256(tmdBytes),sourceTmdBytes:tmdBytes.length,
    sourceEmdSha256:character.sha256,baseGlbSha256:before,
    nativeJointCount:15,skinJointCount:identity.skinJointCount,unitScale,
    sourceObjectCount:objects.length,sourceVertexCount:objects[0].vertices.length,
    sourcePolygonCount:objects[0].polygons.length,
    exportedTriangleCount:objects[0].polygons.reduce((n,p)=>n+(p.indices.length===4?2:1),0),
    textureSource:'matching-original-NPC-EMD-TIM',textureWidth:character.texture.width,
    textureHeight:character.texture.height,clutIds:[...new Set(objects[0].polygons.map(p=>p.clut))].sort((a,b)=>a-b),
    texturePages:[...new Set(objects[0].polygons.map(p=>p.page))].sort((a,b)=>a-b),
    coordinateBasis:[-1,-1,1],attachment,handReplacement,
    primarySource:PRIMARY,primaryScope:'PC reconstruction NPC path table and joint14 draw replacement; USA file bytes independently recovered',
    sourceTimingApplied:false,visualReview:'pending',runtimeMappingApproved:false,
    weaponType:'unreviewed',barrelCalibration:'unreviewed',
    usage:'Attach to the unchanged original Bone_14 with identity local transform and replace only its rigid original hand triangles; review the actual mesh before gameplay binding'};
  writer.json.extras=proof;
  const weaponGlb=writer.finish();
  assert(sha256(baseBytes)===before,'Original NPC GLB input was mutated');
  return {weaponGlb,manifest:{...proof,weaponFile:id+'-'+identity.characterId+'-weapon.glb',
    weaponGlbSha256:sha256(weaponGlb),outputBytes:weaponGlb.length}};
}

function parseArgs(args) {
  const options={};
  for(let i=0;i<args.length;i+=2) {
    assert(['--disc','--base-glbs','--out'].includes(args[i])&&args[i+1]&&!options[args[i]],'Usage: npc-weapons.mjs --disc <BIN/ISO> --base-glbs <LocalRE1/Source> --out <NpcWeaponSources>');
    options[args[i]]=args[i+1];
  }
  assert(Object.keys(options).length===3,'All three fixed NPC weapon export arguments are required');
  return {disc:path.resolve(options['--disc']),base:path.resolve(options['--base-glbs']),out:path.resolve(options['--out'])};
}

export async function exportNpcWeaponsBatch({disc:discPath,base,out}) {
  const source=await realpath(base),relative=path.relative(source,path.resolve(out));
  assert(path.basename(path.resolve(out))==='NpcWeaponSources','NPC weapons must use the dedicated NpcWeaponSources folder');
  assert(relative!==''&&(relative.startsWith('..'+path.sep)||path.isAbsolute(relative)),'NPC weapon output must be outside original source GLBs');
  await mkdir(out,{recursive:true});
  const resolved=await realpath(out),resolvedRelative=path.relative(source,resolved);
  assert(path.basename(resolved)==='NpcWeaponSources'&&resolvedRelative!==''&&(resolvedRelative.startsWith('..'+path.sep)||path.isAbsolute(resolvedRelative)),'NPC weapon output resolves outside its dedicated source-safe scope');
  assert((await readdir(out)).length===0,'NPC weapon output must be a new empty directory');
  const disc=openDisc(discPath);
  const manifest={format:'RE1 native NPC weapon sources batch v1',generatedAt:new Date().toISOString(),
    disc:path.basename(discPath),discLayout:disc.layout,requestedWeapons:Object.keys(NPC_WEAPONS),
    sourceTimingApplied:false,visualReview:'pending',runtimeMappingApproved:false,
    exportedWeapons:0,failures:0,models:[],errors:[]};
  const characters=new Map();
  const entryFor=name=>{const matches=disc.entries.filter(e=>e.path.toUpperCase()===name);assert(matches.length===1,'Expected one exact original disc entry: '+name);return matches[0];};
  try {
    for(const [id,identity]of Object.entries(NPC_WEAPONS)) {
      try {
        if(!characters.has(identity.characterId)) {
          const emd=disc.read(entryFor('PSX/ENEMY/'+identity.characterId+'.EMD'),8*1024*1024);
          assert(emd.length<=8*1024*1024,'NPC EMD exceeds bounded source size');
          const character=parseCharacterEmd(emd);
          const original=await readFile(path.join(base,'enemies','PSX','ENEMY',identity.characterId+'.glb'));
          characters.set(identity.characterId,{character,original});
        }
        const tmd=disc.read(entryFor('PSX/PLAYERS/'+id+'.TMD'),2*1024*1024);
        const {character,original}=characters.get(identity.characterId);
        const exported=exportNpcWeapon(original,character,tmd,id);
        await writeFile(path.join(out,exported.manifest.weaponFile),exported.weaponGlb,{flag:'wx'});
        manifest.models.push(exported.manifest);manifest.exportedWeapons++;
      } catch(error) {
        manifest.errors.push({id,error:String(error.message||error)});manifest.failures++;
      }
    }
  } finally {
    disc.close();
    await writeFile(path.join(out,'npc-weapon-sources-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
  }
  return manifest;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const result=await exportNpcWeaponsBatch(parseArgs(process.argv.slice(2)));
    console.log(JSON.stringify({exportedWeapons:result.exportedWeapons,failures:result.failures,errors:result.errors}));
    if(result.failures||result.exportedWeapons!==5)process.exitCode=1;
  } catch(error) {console.error(error.message||error);process.exitCode=1;}
}
