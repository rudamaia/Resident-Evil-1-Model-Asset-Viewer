import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {CHARACTER_IDS,parseCharacterActions,exportCharacterActions} from './character-actions.mjs';
import {GlbWriter,readGlb,readAccessor} from './export.mjs';
import {sha256} from './decode.mjs';

// Synthetic records only. Deliberately includes compound rotations, an empty
// native header and extra skin geometry, which the original bad path mishandled.
function fixture(id='CHAR10') {
  const emrOffset=4,frameOffset=172,jointOffset=98,stride=104;
  const refs=Array.from({length:35},(_,i)=>i===2?[]:i===7?[1]:[0,1,2]);
  const eddOffset=emrOffset+frameOffset+3*stride;
  const tmdOffset=eddOffset+140+refs.reduce((sum,frames)=>sum+frames.length*4,0),timOffset=tmdOffset+12;
  const bytes=Buffer.alloc(timOffset+532+20);
  bytes.writeUInt16LE(jointOffset,emrOffset);bytes.writeUInt16LE(frameOffset,emrOffset+2);
  bytes.writeUInt16LE(15,emrOffset+4);bytes.writeUInt16LE(stride,emrOffset+6);
  for(let i=1;i<15;i++)for(let a=0;a<3;a++)bytes.writeInt16LE([10*i,20*i,3*i][a],emrOffset+8+i*6+a*2);
  bytes.writeUInt16LE(14,emrOffset+jointOffset);bytes.writeUInt16LE(60,emrOffset+jointOffset+2);
  for(let i=1;i<15;i++)bytes[emrOffset+jointOffset+60+i-1]=i;
  for(let pose=0;pose<3;pose++) {
    const start=emrOffset+frameOffset+pose*stride;
    [pose*4,-1800+pose,pose*-3].forEach((v,a)=>bytes.writeInt16LE(v,start+a*2));
    [pose+11,-pose-15,pose*2].forEach((v,a)=>bytes.writeInt16LE(v,start+6+a*2));
    const angles=pose===2?[424,881,-346]:pose===1?[0,0,1024]:[0,0,0];
    angles.forEach((v,a)=>bytes.writeInt16LE(v,start+12+a*2));
    bytes.writeInt16LE(1024, start+12+14*6+4);
  }
  let cursor=140;
  for(let i=0;i<refs.length;i++) {
    bytes.writeUInt16LE(refs[i].length,eddOffset+i*4);bytes.writeUInt16LE(cursor,eddOffset+i*4+2);
    for(const pose of refs[i]){bytes.writeUInt32LE((((0x8001+pose)<<16)|pose)>>>0,eddOffset+cursor);cursor+=4;}
  }
  bytes.writeUInt32LE(0x10,timOffset);bytes.writeUInt32LE(2,timOffset+4);
  bytes.writeUInt32LE(524,timOffset+8);bytes.writeUInt16LE(16,timOffset+16);bytes.writeUInt16LE(16,timOffset+18);
  for(let i=0;i<256;i++)bytes.writeUInt16LE(31,timOffset+20+i*2);
  bytes.writeUInt32LE(emrOffset,bytes.length-16);bytes.writeUInt32LE(eddOffset,bytes.length-12);
  bytes.writeUInt32LE(tmdOffset,bytes.length-8);bytes.writeUInt32LE(timOffset,bytes.length-4);

  const w=new GlbWriter(),position=w.accessor(new Float32Array([0,0,0,1,0,0,0,1,0,1,1,0,2,1,0,1,2,0,2,2,0,3,2,0,2,3,0]),'VEC3',34962,true);
  const joints=Array(36).fill(0),weights=Array(36).fill(0);
  for(let i=0;i<9;i++){joints[i*4]=i<3?0:i<6?14:15;weights[i*4]=1;}
  const ib=Array(16*16).fill(0);for(let i=0;i<16;i++)for(let axis=0;axis<4;axis++)ib[i*16+axis*5]=1;
  w.json.meshes=[{primitives:[{attributes:{POSITION:position,
    JOINTS_0:w.accessor(new Uint8Array(joints),'VEC4',34962),WEIGHTS_0:w.accessor(new Float32Array(weights),'VEC4',34962)},
    indices:w.accessor(new Uint16Array([0,1,2,3,4,5,6,7,8]),'SCALAR',34963),material:0,mode:4}]}];
  w.json.nodes=[{name:'ModelRoot',children:[1,2,17]},{name:'Body',mesh:0,skin:0},
    ...Array.from({length:15},(_,i)=>({name:`Bone_${String(i).padStart(2,'0')}`,
      translation:i?[-10*i*.001,-20*i*.001,3*i*.001]:[0,0,0],
      ...(i===0?{children:Array.from({length:14},(_,j)=>j+3)}:{})})),
    {name:'UnmappedPart_15',extras:{sourceObjectIndex:15,animated:false}}];
  w.json.skins=[{joints:Array.from({length:16},(_,i)=>i+2),skeleton:0,inverseBindMatrices:w.accessor(new Float32Array(ib),'MAT4')}];
  w.json.materials=[{name:'Untouched synthetic material',doubleSided:true}];
  w.json.scenes=[{nodes:[0]}];w.json.scene=0;w.json.extras={source:`PSX/ENEMY/${id}.EMD`,staticUnmappedObjects:[15]};
  w.json.animations=[{name:'Clip_001_action',samplers:[],channels:[]}];
  return {bytes,base:w.finish(),eddOffset,tmdOffset,emrOffset};
}

test('retains every original header index, signed raw angles and high16 frame metadata',()=>{
  const f=fixture(),parsed=parseCharacterActions(f.bytes);
  assert.equal(parsed.clips.length,35);assert.deepEqual(parsed.clips[2],{index:2,frames:[],speed:[]});
  assert.deepEqual(parsed.clips[4].frames,[0,1,2]);assert.deepEqual(parsed.clips[4].speed,[0x8001,0x8002,0x8003]);
  assert.deepEqual(parsed.poses.get(2).angles[0],[424,881,-346]);
  assert.deepEqual(parsed.poses.get(2).offset,[8,-1798,-6]);assert.deepEqual(parsed.poses.get(2).movement,[13,-17,4]);
});

test('rejects overlapping lists, truncated records, out-of-range poses and invalid frame strides',()=>{
  const f=fixture();
  for(const mutate of [
    b=>b.writeUInt16LE(3,f.eddOffset+2),
    b=>b.writeUInt16LE(0,f.eddOffset+6),
    b=>b.writeUInt16LE(65535,f.eddOffset+4),
    b=>b.writeUInt32LE(0x8001ffff,f.eddOffset+140),
    b=>b.writeUInt16LE(12,f.emrOffset+6)
  ]){const malformed=Buffer.from(f.bytes);mutate(malformed);assert.throws(()=>parseCharacterActions(malformed));}
  assert.throws(()=>parseCharacterActions(f.bytes.subarray(0,f.bytes.length-9)));
});

test('corrected derivative preserves complete source mesh/rig/auxiliary joints and writes RxRyRz native channels',()=>{
  const f=fixture(),before=sha256(f.base),source=readGlb(f.base);
  const output=exportCharacterActions(f.base,parseCharacterActions(f.bytes),'CHAR10'),result=readGlb(output.characterGlb);
  assert.equal(sha256(f.base),before);assert.equal(output.manifest.baseGlbSha256,before);
  assert.equal(output.manifest.characterGlbSha256,sha256(output.characterGlb));
  assert.equal(output.manifest.clipCount,35);assert.equal(output.manifest.exportedClipCount,34);
  assert.equal(output.manifest.visualReview,'pending');assert.equal(output.manifest.rootMotionApplied,false);assert.equal(output.manifest.rootPoseHeightApplied,true);
  assert.equal(output.manifest.sourceTimingApplied,false);assert.equal(output.manifest.skinJointCount,16);
  for(const key of ['nodes','meshes','skins','materials','scenes'])assert.deepEqual(result.json[key],source.json[key]);
  assert.deepEqual(result.bin.subarray(0,source.bin.length),source.bin);
  assert.equal(result.json.animations.length,34);
  assert.equal(output.manifest.clips[2].status,'empty-native-header');
  assert.ok(!result.json.animations.some(x=>x.extras.index===2));
  const hit=result.json.animations.find(x=>x.extras.index===1);
  assert.equal(hit.name,'Clip_001_OriginalSource');assert.equal(hit.extras.originalExportClipName,'Clip_001_action');
  assert.equal(hit.channels.length,16);assert.ok(hit.channels.every(x=>x.target.node!==17));
  assert.deepEqual(hit.extras.sourceAngles[2][0],[424,881,-346]);
  // Independent matrix action on up: PSX applies Z then Y then X, followed
  // by the same coordinate basis conversion as the source geometry.
  const [x,y,z]=[424,881,-346].map(a=>a*Math.PI*2/4096);
  const rz=[Math.sin(z),-Math.cos(z),0],ry=[Math.cos(y)*rz[0],rz[1],-Math.sin(y)*rz[0]];
  const expected=[-ry[0],-(Math.cos(x)*ry[1]-Math.sin(x)*ry[2]),Math.sin(x)*ry[1]+Math.cos(x)*ry[2]];
  const q=readAccessor(result,hit.samplers[0].output).slice(8,12),[qx,qy,qz,qw]=q;
  const actual=[2*(qx*qy-qw*qz),1-2*(qx*qx+qz*qz),2*(qy*qz+qw*qx)];
  actual.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<1e-6));
  assert.ok(actual[1]>.98,'The compound source root must remain upright rather than the old 45-degree roll');
});

test('human pelvis height uses original rest root and bind shift while keeping all geometry and children unchanged',()=>{
  const f=fixture();f.bytes.writeInt16LE(-1807,f.emrOffset+10);
  const frameStart=f.emrOffset+f.bytes.readUInt16LE(f.emrOffset+2),stride=f.bytes.readUInt16LE(f.emrOffset+6);
  [-1807,-1634,-272].forEach((y,i)=>f.bytes.writeInt16LE(y,frameStart+i*stride+2));
  const original=readGlb(f.base);original.json.nodes[2].translation=[.25,.75,-.125];
  const base=new GlbWriter(original).finish(),result=exportCharacterActions(base,parseCharacterActions(f.bytes),'CHAR10');
  const glb=readGlb(result.characterGlb),clip=glb.json.animations.find(x=>x.extras.index===1);
  const tracks=clip.channels.filter(x=>x.target.path==='translation');
  assert.equal(tracks.length,1);assert.equal(tracks[0].target.node,2);
  const data=readAccessor(glb,clip.samplers[tracks[0].sampler].output);
  const expected=[.25,.75,-.125,.25,.577,-.125,.25,-.785,-.125];
  data.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<1e-6));
  for(const key of ['nodes','meshes','skins','materials','scenes'])assert.deepEqual(glb.json[key],original.json[key]);
  assert.deepEqual(clip.extras.psxMovement[2],[13,-17,4]);
  assert.equal(clip.extras.rootPoseHeightApplied,true);assert.equal(glb.json.extras.rootPoseHeightApplied,true);
  assert.equal(clip.extras.rootMotionApplied,false);
});

test('refuses wrong character provenance and incompatible native rest rig',()=>{
  const f=fixture(),character=parseCharacterActions(f.bytes);
  assert.throws(()=>exportCharacterActions(f.base,character,'CHAR11'),/provenance/);
  const modified=readGlb(f.base);modified.json.nodes[3].translation[0]*=2;
  assert.throws(()=>exportCharacterActions(new GlbWriter(modified).finish(),character,'CHAR10'),/bind scale/);
});

function discFixture(source,raw=false) {
  assert.ok(source.length<2048);const logical=Buffer.alloc(28*2048);
  function record(name,extent,size,dir){const n=Buffer.from(name,'latin1'),b=Buffer.alloc((33+n.length+1)&~1);
    b[0]=b.length;b.writeUInt32LE(extent,2);b.writeUInt32LE(size,10);b[25]=dir?2:0;b[32]=n.length;n.copy(b,33);return b;}
  function directory(sector,parent,entries){Buffer.concat([record(String.fromCharCode(0),sector,2048,true),record(String.fromCharCode(1),parent,2048,true),...entries]).copy(logical,sector*2048);}
  logical[16*2048]=1;logical.write('CD001',16*2048+1);logical[16*2048+6]=1;record('\0',20,2048,true).copy(logical,16*2048+156);
  directory(20,20,[record('PSX',21,2048,true)]);directory(21,20,[record('ENEMY',22,2048,true)]);
  directory(22,21,CHARACTER_IDS.map((id,i)=>record(id+'.EMD;1',23+i,source.length,false)));
  CHARACTER_IDS.forEach((_,i)=>source.copy(logical,(23+i)*2048));
  if(!raw)return logical;const bytes=Buffer.alloc(28*2352);
  for(let i=0;i<28;i++)logical.copy(bytes,i*2352+24,i*2048,(i+1)*2048);return bytes;
}

test('CLI reads ISO and raw BIN, emits five reviewed-pending derivatives, and reports partial failure',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'re1-character-actions-'));
  try {
    const bases=path.join(root,'bases');await mkdir(bases);
    const f=fixture();for(const id of CHARACTER_IDS)await writeFile(path.join(bases,id+'.glb'),fixture(id).base);
    const command=fileURLToPath(new URL('./character-actions.mjs',import.meta.url));
    for(const raw of [false,true]) {
      const disc=path.join(root,raw?'disc.bin':'disc.iso'),out=path.join(root,raw?'raw-out':'iso-out');
      await writeFile(disc,discFixture(f.bytes,raw));
      const result=spawnSync(process.execPath,[command,'--disc',disc,'--base-glbs',bases,'--out',out],{encoding:'utf8'});
      assert.equal(result.status,0,result.stdout+result.stderr);
      const manifest=JSON.parse(await readFile(path.join(out,'character-actions-manifest.json'),'utf8'));
      assert.equal(manifest.exportedCharacters,5);assert.equal(manifest.failures,0);assert.deepEqual(manifest.errors,[]);
      assert.equal(manifest.rotationOrder,'RxRyRz');assert.equal(manifest.rootPoseHeightApplied,true);assert.equal((await readdir(out)).length,6);
      assert.ok(manifest.models.every(x=>x.clips[4].name==='Clip_004_OriginalSource'&&x.visualReview==='pending'));
    }
    await rm(path.join(bases,'CHAR11.glb'));
    const out=path.join(root,'partial'),result=spawnSync(process.execPath,[command,'--disc',path.join(root,'disc.iso'),'--base-glbs',bases,'--out',out],{encoding:'utf8'});
    assert.equal(result.status,2,result.stdout+result.stderr);
    const manifest=JSON.parse(await readFile(path.join(out,'character-actions-manifest.json'),'utf8'));
    assert.equal(manifest.exportedCharacters,4);assert.equal(manifest.failures,1);assert.equal(manifest.errors[0].model,'CHAR11');
    assert.equal(sha256(await readFile(path.join(bases,'CHAR10.glb'))),sha256(f.base));
  }finally{await rm(root,{recursive:true,force:true});}
});
