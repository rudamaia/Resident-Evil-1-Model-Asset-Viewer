#!/usr/bin/env node
// New review derivatives: original complete geometry/rig, corrected source rotations.
import {readFile,readdir,mkdir,writeFile,rename} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseCharacterEmd,range,sha256,psxQuaternion} from './decode.mjs';
import {GlbWriter,readGlb,readAccessor,appendRootPoseHeight} from './export.mjs';
import {openDisc} from './iso.mjs';

export const CHARACTER_IDS=Object.freeze(['CHAR10','CHAR11','CHAR12','CHAR13','EM1024']);
const assert=(value,message)=>{if(!value)throw new Error(message);};
const u16=(b,p,limit,label)=>{range(b,p,2,label,limit);return b.readUInt16LE(p);};
const i16=(b,p,limit,label)=>{range(b,p,2,label,limit);return b.readInt16LE(p);};

export function parseCharacterActions(input) {
  const bytes=Buffer.from(input),character=parseCharacterEmd(bytes);
  const {emrOffset,eddOffset,tmdOffset,jointCount,frameStride}=character;
  const frameOffset=u16(bytes,emrOffset+2,eddOffset,'EMD frame offset');
  assert(frameStride>=12+jointCount*6&&frameStride<=4096,'Invalid EMD pose stride');
  range(bytes,emrOffset+frameOffset,frameStride,'EMD first pose',eddOffset);
  const headerLength=u16(bytes,eddOffset+2,tmdOffset,'EMD first frame-list offset');
  assert(headerLength>=4&&headerLength%4===0&&headerLength<=4096,'Invalid EMD EDD header size');
  range(bytes,eddOffset,headerLength,'EMD EDD headers',tmdOffset);
  const clips=[],poses=new Map();
  for(let index=0;index<headerLength/4;index++) {
    const p=eddOffset+index*4,count=u16(bytes,p,tmdOffset,'EMD frame count');
    const relative=u16(bytes,p+2,tmdOffset,'EMD frame-list offset');
    assert(relative>=headerLength,`EMD clip ${index} frame list overlaps headers`);
    range(bytes,eddOffset+relative,count*4,`EMD clip ${index} frame references`,tmdOffset);
    const frames=[],speed=[];
    for(let frame=0;frame<count;frame++) {
      const ref=bytes.readUInt32LE(eddOffset+relative+frame*4),poseIndex=ref&0xffff;
      frames.push(poseIndex);speed.push(ref>>>16);
      if(poses.has(poseIndex))continue;
      // Native OpenEMR aligns each original pose address to four bytes.
      const start=Math.ceil((emrOffset+frameOffset+poseIndex*frameStride)/4)*4;
      range(bytes,start,frameStride,`EMD clip ${index} pose ${poseIndex}`,eddOffset);
      poses.set(poseIndex,{
        index:poseIndex,
        offset:[0,1,2].map(a=>i16(bytes,start+a*2,eddOffset,'EMD source root offset')),
        movement:[0,1,2].map(a=>i16(bytes,start+6+a*2,eddOffset,'EMD source movement')),
        angles:Array.from({length:jointCount},(_,joint)=>[0,1,2].map(a=>
          i16(bytes,start+12+joint*6+a*2,eddOffset,'EMD source joint angle')))
      });
    }
    clips.push({index,frames,speed});
  }
  return {...character,frameOffset,clips,poses};
}

function requireOriginalRig(base,character,id) {
  const {json}=base,skin=json.skins?.[0];
  assert(json.skins?.length===1&&skin.joints?.length>=character.jointCount,
    'Corrected character needs all native joints and original auxiliary skin entries');
  assert(json.extras?.source?.replace(/\\/g,'/').toUpperCase().endsWith(`/ENEMY/${id}.EMD`),
    'Character GLB provenance does not match original EMD');
  assert(readAccessor(base,skin.inverseBindMatrices).length===skin.joints.length*16,
    'Original complete inverse bind matrix count differs from joints');
  const parents=Array(json.nodes.length).fill(-1);
  json.nodes.forEach((node,parent)=>{for(const child of node.children||[]){
    assert(Number.isInteger(child)&&child>=0&&child<json.nodes.length&&parents[child]===-1,
      'Original GLB has an invalid or multiply-parented node');parents[child]=parent;
  }});
  const joints=skin.joints.slice(0,character.jointCount),factors=[];
  for(let i=0;i<joints.length;i++) {
    const node=json.nodes[joints[i]];
    assert(node?.name===`Bone_${String(i).padStart(2,'0')}`,'Original GLB native joint order mismatch');
    assert(!node.matrix&&!node.rotation&&(!node.scale||node.scale.every(x=>x===1)),
      'Original GLB native rest transforms were modified');
    if(character.parents[i]>=0) {
      assert(parents[joints[i]]===joints[character.parents[i]],'Original EMD/GLB parent mismatch');
      for(let a=0;a<3;a++) {
        const expected=character.relpos[i][a]*(a===2?1:-1);
        if(expected!==0)factors.push((node.translation?.[a]||0)/expected);
      }
    }
  }
  assert(factors.length>0,'Cannot validate original character unit scale');
  const unitScale=factors.reduce((a,b)=>a+b,0)/factors.length;
  assert(unitScale>0&&Number.isFinite(unitScale)&&
    factors.every(x=>Math.abs(x-unitScale)<Math.max(1e-8,unitScale*1e-4)),
    'Original EMD/GLB nonuniform bind scale');
  for(let i=1;i<joints.length;i++)for(let a=0;a<3;a++)
    assert(Math.abs((json.nodes[joints[i]].translation?.[a]||0)-
      character.relpos[i][a]*(a===2?1:-1)*unitScale)<1e-5,'Original EMD/GLB rest position mismatch');
  return {joints,unitScale,skinJointCount:skin.joints.length};
}

export function exportCharacterActions(baseBytes,character,id,options={}) {
  assert(CHARACTER_IDS.includes(id),`Unsupported corrected character ${id}`);
  return exportActionBank(baseBytes,character,id,options);
}

// A separate bounded caller owns NPC body-compatibility proof and provenance.
// The original five-character API/CLI and its output bytes remain unchanged.
export function exportNpcCharacterActionBank(baseBytes,character,id,options={}) {
  assert(id==='EM1022'||id==='EM1023',`Unsupported corrected NPC character ${id}`);
  return exportActionBank(baseBytes,character,id,options);
}

function exportActionBank(baseBytes,character,id,{fps=30}={}) {
  assert(Number.isFinite(fps)&&fps>0&&fps<=240,'Preview FPS must be between 0 and 240');
  const base=readGlb(baseBytes),rig=requireOriginalRig(base,character,id),writer=new GlbWriter(base);
  const originalNames=new Map();
  for(const animation of base.json.animations||[]) {
    const match=/^Clip_(\d+)_/.exec(animation.name||'');
    if(match){const index=Number(match[1]);assert(!originalNames.has(index),'Duplicate original GLB clip index');originalNames.set(index,animation.name);}
  }
  writer.json.animations=[];
  const catalog=[];
  for(const clip of character.clips) {
    const poses=clip.frames.map(index=>character.poses.get(index));
    assert(poses.every(Boolean),`Missing decoded original pose in clip ${clip.index}`);
    const record={
      index:clip.index,frames:poses.length,name:`Clip_${String(clip.index).padStart(3,'0')}_OriginalSource`,
      originalExportClipName:originalNames.get(clip.index)||null,
      status:poses.length?'exported':'empty-native-header',classification:'unreviewed-corrected-original-source',
      sourceFrameIndices:clip.frames,sourceFrameSpeed:clip.speed,
      sourceAngles:poses.map(p=>p.angles),psxRootOffsets:poses.map(p=>p.offset),psxMovement:poses.map(p=>p.movement)
    };
    catalog.push(record);if(!poses.length)continue;
    const samples=poses.length===1?[poses[0],poses[0]]:poses;
    const input=writer.accessor(Float32Array.from(samples,(_,i)=>i/fps),'SCALAR',undefined,true);
    const animation={name:record.name,samplers:[],channels:[],extras:{...record,
      sourceCharacter:`PSX/ENEMY/${id}.EMD`,rotationOrder:'RxRyRz',timingMode:'uniform-preview-fps',
      previewFps:fps,sourceTimingApplied:false,rootPoseHeightApplied:true,rootMotionApplied:false}};
    for(let bone=0;bone<character.jointCount;bone++) {
      const values=[];let previous=null;
      for(const pose of samples) {
        const q=psxQuaternion(pose.angles[bone]);
        if(previous&&q.reduce((sum,x,i)=>sum+x*previous[i],0)<0)for(let i=0;i<4;i++)q[i]=-q[i];
        values.push(...q);previous=q;
      }
      const sampler=animation.samplers.push({input,
        output:writer.accessor(new Float32Array(values),'VEC4'),interpolation:'LINEAR'})-1;
      animation.channels.push({sampler,target:{node:rig.joints[bone],path:'rotation'}});
    }
    appendRootPoseHeight(writer,animation,input,samples,rig.joints[0],character,rig.unitScale);
    writer.json.animations.push(animation);
  }
  assert(writer.json.animations.length>0,'Original EMD contains no nonempty animation clips');
  const provenance={format:'RE1 corrected character actions v1',id,sourceCharacter:`PSX/ENEMY/${id}.EMD`,
    sourceEmdSha256:character.sha256,baseGlbSha256:sha256(baseBytes),rotationOrder:'RxRyRz',
    sourceTimingApplied:false,rootPoseHeightApplied:true,rootMotionApplied:false,previewFps:fps,visualReview:'pending',
    nativeJointCount:character.jointCount,skinJointCount:rig.skinJointCount,
    sourceFrameOffset:character.frameOffset,sourceFrameStride:character.frameStride,
    unitScale:rig.unitScale,sourceRootRestPosition:character.relpos[0],sourceRootBindTranslation:writer.json.nodes[rig.joints[0]].translation||[0,0,0],geometryPreserved:true,skeletonBinding:'unchanged-source-character-rig'};
  writer.json.extras={...writer.json.extras,...provenance};
  const characterGlb=writer.finish();
  return {characterGlb,manifest:{...provenance,characterGlbSha256:sha256(characterGlb),outputBytes:characterGlb.length,
    clipCount:character.clips.length,exportedClipCount:writer.json.animations.length,
    uniquePoseCount:character.poses.size,clips:catalog}};
}

const usage=`Usage: node tools/native-emw/character-actions.mjs --disc /path/source.bin --base-glbs /path/LocalRE1/Source --out /path/LocalRE1/CharacterActions [--models CHAR10,CHAR11,CHAR12,CHAR13,EM1024] [--fps 30]
Read-only bounded source disc access. Writes new full-body source-action derivatives and an evidence manifest.
Original speed words, raw angles and root offsets remain recorded; source pelvis height is applied without actor/world root motion.`;
function parseArgs(values) {
  const result={fps:30},allowed=new Set(['disc','base-glbs','out','models','fps']);
  for(let i=0;i<values.length;i++) {
    if(values[i]==='--help'){console.log(usage);return null;}
    const key=values[i].slice(2);
    assert(values[i].startsWith('--')&&allowed.has(key)&&i+1<values.length,usage);
    assert(result[key]===undefined||key==='fps',`Repeated CLI argument ${key}`);result[key]=values[++i];
  }
  assert(result.disc&&result['base-glbs']&&result.out,usage);
  result.fps=Number(result.fps);assert(Number.isFinite(result.fps)&&result.fps>0&&result.fps<=240,'Invalid preview FPS');
  result.models=result.models?result.models.split(',').map(x=>x.trim().toUpperCase()):[...CHARACTER_IDS];
  assert(result.models.length>0&&new Set(result.models).size===result.models.length&&
    result.models.every(x=>CHARACTER_IDS.includes(x)),'Choose distinct supported native character IDs');
  const source=path.resolve(result['base-glbs']),output=path.resolve(result.out),relative=path.relative(source,output);
  assert(relative!==''&&(relative.startsWith('..'+path.sep)||path.isAbsolute(relative)),
    'Corrected derivative output must be outside the cached original GLB directory');
  return result;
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
  await mkdir(cfg.out,{recursive:true});
  const disc=openDisc(cfg.disc),models=[],errors=[];
  try {
    const bases=await findGlbs(cfg['base-glbs']);
    for(const id of cfg.models) {
      try {
        const sourcePath=`PSX/ENEMY/${id}.EMD`,entries=disc.entries.filter(x=>x.path.toUpperCase()===sourcePath);
        const matching=bases.filter(x=>path.basename(x).toUpperCase()===id+'.GLB');
        assert(entries.length===1,`Expected one original disc EMD for ${id}, found ${entries.length}`);
        assert(matching.length===1,`Expected one original GLB for ${id}, found ${matching.length}`);
        const bytes=disc.read(entries[0]),base=await readFile(matching[0]);
        const result=exportCharacterActions(base,parseCharacterActions(bytes),id,{fps:cfg.fps});
        const characterFile=id+'-source-actions.glb';
        await atomic(path.join(cfg.out,characterFile),result.characterGlb);
        models.push({...result.manifest,characterFile});
        console.log(`${id}: ${result.manifest.exportedClipCount}/${result.manifest.clipCount} corrected native source clips; review pending`);
      }catch(error){errors.push({model:id,error:String(error.message||error)});console.error(`${id}: ${error.message||error}`);}
    }
    const manifest={format:'RE1 corrected character actions batch v1',generatedAt:new Date().toISOString(),
      disc:path.basename(cfg.disc),discLayout:disc.layout,requestedModels:cfg.models,
      previewFps:cfg.fps,rotationOrder:'RxRyRz',sourceTimingApplied:false,rootPoseHeightApplied:true,rootMotionApplied:false,
      visualReview:'pending',exportedCharacters:models.length,failures:errors.length,models,errors};
    await atomic(path.join(cfg.out,'character-actions-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
    if(errors.length)process.exitCode=2;return manifest;
  }finally{disc.close();}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main().catch(error=>{console.error(error.message||error);process.exitCode=1;});
