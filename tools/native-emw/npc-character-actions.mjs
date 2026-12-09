#!/usr/bin/env node
// Additive NPC source recovery. Body equivalence is evidence, not visual approval.
import {readFile,readdir,mkdir,writeFile,rename,realpath} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {parseCharacterActions,exportNpcCharacterActionBank} from './character-actions.mjs';
import {GlbWriter,readGlb,readAccessor} from './export.mjs';
import {range,sha256} from './decode.mjs';
import {openDisc} from './iso.mjs';

export const NPC_CHARACTER_SOURCES=Object.freeze([
  Object.freeze({id:'EM1022',playableCharacterId:'CHAR12',clipCount:59,skinJointCount:15}),
  Object.freeze({id:'EM1023',playableCharacterId:'CHAR13',clipCount:65,skinJointCount:16})
]);
const assert=(value,message)=>{if(!value)throw new Error(message);};
const specification=id=>{
  const result=NPC_CHARACTER_SOURCES.find(x=>x.id===id);
  assert(result,`Unsupported corrected NPC character ${id}`);return result;
};
const equal=(a,b,label)=>assert(isDeepStrictEqual(a,b),`NPC/playable body mismatch: ${label}`);

// Compare packed bytes as well as accessor metadata. Storage offsets/strides can
// differ between files whose animation banks differ; no float tolerance is used.
function accessorContent(base,index) {
  readAccessor(base,index); // Shared bounded layout/sparse/component validation.
  const a=base.json.accessors[index],v=base.json.bufferViews[a.bufferView];
  const width=({5121:1,5123:2,5125:4,5126:4})[a.componentType]*
    ({SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16})[a.type];
  const stride=v.byteStride||width,start=(v.byteOffset||0)+(a.byteOffset||0);
  const bytes=Buffer.alloc(a.count*width);
  for(let i=0;i<a.count;i++)base.bin.copy(bytes,i*width,start+i*stride,start+i*stride+width);
  const metadata=structuredClone(a),view=structuredClone(v);
  delete metadata.bufferView;delete metadata.byteOffset;
  delete view.buffer;delete view.byteOffset;delete view.byteLength;delete view.byteStride;
  return {metadata,view,bytes};
}

function imageContent(base,image) {
  assert(Number.isInteger(image.bufferView)&&!image.uri,'NPC comparison requires embedded original images');
  const v=base.json.bufferViews?.[image.bufferView];
  assert(v?.buffer===0&&!v.byteStride,'Invalid original embedded image buffer view');
  range(base.bin,v.byteOffset||0,v.byteLength,'NPC original embedded image');
  const metadata=structuredClone(image),view=structuredClone(v);
  delete metadata.bufferView;delete view.buffer;delete view.byteOffset;delete view.byteLength;
  return {metadata,view,bytes:Buffer.from(base.bin.subarray(v.byteOffset||0,(v.byteOffset||0)+v.byteLength))};
}

function originalBody(base,id,skinJointCount) {
  const j=base.json;
  assert(j.extras?.source?.replace(/\\/g,'/').toUpperCase()===`PSX/ENEMY/${id}.EMD`,
    `Original body provenance mismatch for ${id}`);
  assert(j.skins?.length===1&&j.skins[0].joints?.length===skinJointCount,
    `Original ${id} skin must retain all ${skinJointCount} entries`);
  const skin=j.skins[0];
  assert(new Set(skin.joints).size===skinJointCount,'Duplicate original skin joint');
  for(let i=0;i<15;i++)assert(j.nodes?.[skin.joints[i]]?.name===`Bone_${String(i).padStart(2,'0')}`,
    `Original ${id} native joint order differs`);
  assert(readAccessor(base,skin.inverseBindMatrices).length===skinJointCount*16,
    'Original complete bind matrix count differs from skin');
  const bodyNodes=(j.nodes||[]).map((node,index)=>({node,index})).filter(x=>x.node.mesh!==undefined);
  assert(j.meshes?.length===1&&bodyNodes.length===1&&bodyNodes[0].node.mesh===0&&bodyNodes[0].node.skin===0,
    'NPC comparison requires one complete original skinned body mesh');
  const bodyNode=bodyNodes[0].index,sourceName=`PSX_ENEMY_${id}.EMD`;
  assert(j.nodes[bodyNode].name===sourceName&&j.meshes[0].name===sourceName,
    'Only exact source-derived body labels can be excluded from body comparison');
  const parents=Array(j.nodes.length).fill(-1);
  j.nodes.forEach((node,parent)=>{for(const child of node.children||[]){
    assert(Number.isInteger(child)&&child>=0&&child<j.nodes.length&&parents[child]===-1,
      'Invalid or multiply-parented original body node');parents[child]=parent;
  }});
  const body=structuredClone(j);
  // These are storage containers or the deliberately different motion bank.
  for(const field of ['animations','buffers','bufferViews','accessors'])delete body[field];
  delete body.extras.source;
  body.nodes[bodyNode].name='<original-body-source-name>';
  body.meshes[0].name='<original-body-source-name>';
  body.meshes.forEach(mesh=>mesh.primitives.forEach(primitive=>{
    for(const key of Object.keys(primitive.attributes||{}))
      primitive.attributes[key]=accessorContent(base,primitive.attributes[key]);
    if(primitive.indices!==undefined)primitive.indices=accessorContent(base,primitive.indices);
    for(const target of primitive.targets||[])for(const key of Object.keys(target))
      target[key]=accessorContent(base,target[key]);
  }));
  body.skins.forEach(x=>{x.inverseBindMatrices=accessorContent(base,x.inverseBindMatrices);});
  if(body.images)body.images=j.images.map(image=>imageContent(base,image));
  return {body,bodyNode,sourceName};
}

export function proveNpcBodyCompatibility(npcBaseBytes,playableBaseBytes,id) {
  const spec=specification(id),npc=readGlb(npcBaseBytes),playable=readGlb(playableBaseBytes);
  const a=originalBody(npc,id,spec.skinJointCount),b=originalBody(playable,spec.playableCharacterId,spec.skinJointCount);
  equal(a.body.nodes,b.body.nodes,'node order, hierarchy, rest transforms or auxiliary geometry');
  equal(a.body.skins,b.body.skins,'complete skin binding or inverse bind matrices');
  equal(a.body.meshes,b.body.meshes,'complete mesh attributes, indices or primitive settings');
  equal(a.body.materials,b.body.materials,'materials');
  equal(a.body.images,b.body.images,'embedded texture bytes');
  equal(a.body,b.body,'remaining complete body/scene/texture metadata');
  return {format:'RE1 NPC/playable full-body compatibility v1',exact:true,
    nativeJointCount:15,skinJointCount:spec.skinJointCount,
    attributesExact:true,indicesExact:true,materialsExact:true,texturesExact:true,
    restTransformsExact:true,bindMatricesExact:true,hierarchyExact:true,completeBodyPreserved:true,
    sourceProvenanceValidated:true,animationBanksCompared:false,
    ignoredSourceNameFields:[
      {path:`nodes[${a.bodyNode}].name`,npcValue:a.sourceName,playableValue:b.sourceName},
      {path:'meshes[0].name',npcValue:a.sourceName,playableValue:b.sourceName}
    ]};
}

export function exportNpcCharacterActions(npcBaseBytes,playableBaseBytes,character,id) {
  const spec=specification(id);
  assert(character.jointCount===15,`NPC ${id} must have 15 original animated joints`);
  assert(character.clips?.length===spec.clipCount,
    `NPC ${id} must retain all ${spec.clipCount} original animation headers`);
  const bodyCompatibility=proveNpcBodyCompatibility(npcBaseBytes,playableBaseBytes,id);
  const original=exportNpcCharacterActionBank(npcBaseBytes,character,id,{fps:30});
  const writer=new GlbWriter(readGlb(original.characterGlb));
  const provenance={format:'RE1 corrected NPC character actions v1',
    playableCharacterId:spec.playableCharacterId,playableBaseGlbSha256:sha256(playableBaseBytes),bodyCompatibility};
  writer.json.extras={...writer.json.extras,...provenance};
  const characterGlb=writer.finish();
  return {characterGlb,manifest:{...original.manifest,...provenance,
    characterGlbSha256:sha256(characterGlb),outputBytes:characterGlb.length}};
}

const usage=`Usage: node tools/native-emw/npc-character-actions.mjs --disc /path/source.bin --base-glbs /path/LocalRE1/Source --out /path/LocalRE1/NpcCharacterActions
Recover only EM1022 and EM1023 onto their unchanged full original bodies. Verify exact body compatibility with CHAR12/CHAR13. Source-only output; visual review remains pending.`;
function parseArgs(argv) {
  const cfg={},allowed=new Set(['disc','base-glbs','out']);
  for(let i=0;i<argv.length;i++) {
    if(argv[i]==='--help'){console.log(usage);return null;}
    const key=argv[i].slice(2);
    assert(argv[i].startsWith('--')&&allowed.has(key)&&i+1<argv.length,usage);
    assert(cfg[key]===undefined,`Repeated CLI argument ${key}`);cfg[key]=argv[++i];
  }
  assert(cfg.disc&&cfg['base-glbs']&&cfg.out,usage);
  assert(path.basename(path.resolve(cfg.out))==='NpcCharacterActions',
    'NPC output must use its dedicated NpcCharacterActions directory');
  return cfg;
}
async function findGlbs(root) {
  const result=[];
  async function walk(dir){for(const entry of await readdir(dir,{withFileTypes:true})){
    const full=path.join(dir,entry.name);if(entry.isDirectory())await walk(full);
    else if(entry.isFile()&&/\.glb$/i.test(entry.name))result.push(full);
  }}
  await walk(root);return result;
}
async function atomic(filename,bytes){const temporary=filename+'.tmp';await writeFile(temporary,bytes);await rename(temporary,filename);}

export async function main(argv=process.argv.slice(2)) {
  const cfg=parseArgs(argv);if(!cfg)return;
  const source=await realpath(cfg['base-glbs']),output=path.resolve(cfg.out),relative=path.relative(source,output);
  assert(relative!==''&&(relative.startsWith('..'+path.sep)||path.isAbsolute(relative)),
    'NPC derivative output must be outside the cached original GLB directory');
  await mkdir(output,{recursive:true});
  const resolvedOutput=await realpath(output),resolvedRelative=path.relative(source,resolvedOutput);
  assert(resolvedRelative!==''&&(resolvedRelative.startsWith('..'+path.sep)||path.isAbsolute(resolvedRelative)),
    'NPC derivative output resolves into the cached original GLB directory');
  assert(path.basename(resolvedOutput)==='NpcCharacterActions','NPC output resolves outside its dedicated directory');
  const models=[],errors=[];let disc;
  try {
    disc=openDisc(cfg.disc);
    const bases=await findGlbs(source);
    for(const spec of NPC_CHARACTER_SOURCES) {
      try {
        const sourcePath=`PSX/ENEMY/${spec.id}.EMD`,entries=disc.entries.filter(x=>x.path.toUpperCase()===sourcePath);
        const matching=id=>bases.filter(x=>path.basename(x).toUpperCase()===id+'.GLB');
        const npcPaths=matching(spec.id),playablePaths=matching(spec.playableCharacterId);
        assert(entries.length===1,`Expected one original disc EMD for ${spec.id}, found ${entries.length}`);
        assert(npcPaths.length===1,`Expected one original GLB for ${spec.id}, found ${npcPaths.length}`);
        assert(playablePaths.length===1,`Expected one original GLB for ${spec.playableCharacterId}, found ${playablePaths.length}`);
        const npcBase=await readFile(npcPaths[0]),playableBase=await readFile(playablePaths[0]);
        const result=exportNpcCharacterActions(npcBase,playableBase,parseCharacterActions(disc.read(entries[0],8*1024*1024)),spec.id);
        const characterFile=spec.id+'-source-actions.glb';
        await atomic(path.join(output,characterFile),result.characterGlb);
        models.push({...result.manifest,characterFile});
        console.log(`${spec.id}: ${result.manifest.exportedClipCount}/${result.manifest.clipCount} original NPC clips; exact ${spec.playableCharacterId} body match; review pending`);
      }catch(error){errors.push({model:spec.id,error:String(error.message||error)});console.error(`${spec.id}: ${error.message||error}`);}
    }
  }catch(error){errors.push({model:null,error:String(error.message||error)});console.error(error.message||error);
  }finally{if(disc)disc.close();}
  const manifest={format:'RE1 corrected NPC character actions batch v1',generatedAt:new Date().toISOString(),
    disc:path.basename(cfg.disc),discLayout:disc?.layout||null,requestedModels:NPC_CHARACTER_SOURCES.map(x=>x.id),
    previewFps:30,rotationOrder:'RxRyRz',sourceTimingApplied:false,rootPoseHeightApplied:true,rootMotionApplied:false,
    visualReview:'pending',exportedCharacters:models.length,failures:errors.length,models,errors};
  await atomic(path.join(output,'npc-character-actions-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  if(errors.length)process.exitCode=2;return manifest;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main().catch(error=>{console.error(error.message||error);process.exitCode=1;});
