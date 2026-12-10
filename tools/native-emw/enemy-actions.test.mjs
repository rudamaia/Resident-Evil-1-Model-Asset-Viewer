import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {ENEMY_IDS,ENEMY_ASSEMBLIES,parseEnemyActions,exportEnemyActions} from './enemy-actions.mjs';
import {GlbWriter,readGlb,readAccessor} from './export.mjs';
import {sha256} from './decode.mjs';

// Synthetic EMD and original GLB with variable native bone counts, compound
// rotations, signed source records, a single-pose clip and a root-level extra.
function fixture(id='EM1000',count=15) {
  const emrOffset=4,jointOffset=8+count*6;
  const frameOffset=Math.ceil((jointOffset+count*4+count-1)/4)*4;
  const stride=Math.ceil((12+count*6)/4)*4,refs=[[0,1,2],[1],[2,0]];
  const eddOffset=emrOffset+frameOffset+3*stride;
  const tmdOffset=eddOffset+12+refs.flat().length*4,timOffset=tmdOffset+12;
  const bytes=Buffer.alloc(timOffset+532+20),rootRest=[22,-130,11];
  bytes.writeUInt16LE(jointOffset,emrOffset);bytes.writeUInt16LE(frameOffset,emrOffset+2);
  bytes.writeUInt16LE(count,emrOffset+4);bytes.writeUInt16LE(stride,emrOffset+6);
  const relpos=Array.from({length:count},(_,i)=>i?[10*i,20*i,3*i]:rootRest);
  relpos.forEach((p,i)=>p.forEach((v,a)=>bytes.writeInt16LE(v,emrOffset+8+i*6+a*2)));
  bytes.writeUInt16LE(count-1,emrOffset+jointOffset);bytes.writeUInt16LE(count*4,emrOffset+jointOffset+2);
  for(let i=1;i<count;i++)bytes[emrOffset+jointOffset+count*4+i-1]=i;
  for(let pose=0;pose<3;pose++) {
    const start=emrOffset+frameOffset+pose*stride;
    [pose*4,-130+pose*25,pose*-3].forEach((v,a)=>bytes.writeInt16LE(v,start+a*2));
    [pose+11,-pose-15,pose*2].forEach((v,a)=>bytes.writeInt16LE(v,start+6+a*2));
    const angles=pose===2?[424,881,-346]:pose===1?[0,0,1024]:[0,0,0];
    angles.forEach((v,a)=>bytes.writeInt16LE(v,start+12+a*2));
    bytes.writeInt16LE(1024,start+12+(count-1)*6+4);
  }
  let cursor=12;
  refs.forEach((frames,index)=>{
    bytes.writeUInt16LE(frames.length,eddOffset+index*4);bytes.writeUInt16LE(cursor,eddOffset+index*4+2);
    for(const pose of frames){bytes.writeUInt32LE((((0x8001+pose)<<16)|pose)>>>0,eddOffset+cursor);cursor+=4;}
  });
  bytes.writeUInt32LE(0x10,timOffset);bytes.writeUInt32LE(2,timOffset+4);
  bytes.writeUInt32LE(524,timOffset+8);bytes.writeUInt16LE(16,timOffset+16);bytes.writeUInt16LE(16,timOffset+18);
  bytes.writeUInt32LE(emrOffset,bytes.length-16);bytes.writeUInt32LE(eddOffset,bytes.length-12);
  bytes.writeUInt32LE(tmdOffset,bytes.length-8);bytes.writeUInt32LE(timOffset,bytes.length-4);

  const w=new GlbWriter(),root=[.25,.75,-.125],unit=.001;
  const shift=root.map((v,a)=>v-rootRest[a]*(a===2?1:-1)*unit);
  const positions=[0,0,0,1,0,0,0,1,0,...shift,shift[0]+.05,shift[1],shift[2],shift[0],shift[1]+.05,shift[2]];
  const joints=Array(24).fill(0),weights=Array(24).fill(0);
  for(let i=0;i<6;i++){joints[i*4]=i<3?0:count;weights[i*4]=1;}
  w.json.meshes=[{primitives:[{attributes:{POSITION:w.accessor(new Float32Array(positions),'VEC3',34962,true),
    JOINTS_0:w.accessor(new Uint8Array(joints),'VEC4',34962),WEIGHTS_0:w.accessor(new Float32Array(weights),'VEC4',34962)},
    indices:w.accessor(new Uint16Array([0,1,2,3,4,5]),'SCALAR',34963),material:0,mode:4}]}];
  w.json.nodes=[{name:'ModelRoot',children:[1,2,count+2]},{name:'Body',mesh:0,skin:0},
    ...Array.from({length:count},(_,i)=>({name:`Bone_${String(i).padStart(2,'0')}`,
      translation:i?relpos[i].map((v,a)=>v*(a===2?1:-1)*unit):root,
      ...(i===0?{children:Array.from({length:count-1},(_,j)=>j+3)}:{})})),
    {name:`UnmappedPart_${String(count).padStart(2,'0')}`,extras:{sourceObjectIndex:count,animated:false}}];
  const ib=Array((count+1)*16).fill(0);
  for(let i=0;i<=count;i++) {
    for(let axis=0;axis<4;axis++)ib[i*16+axis*5]=1;
    if(i<count)for(let a=0;a<3;a++)ib[i*16+12+a]=-root[a]-(i?w.json.nodes[i+2].translation[a]:0);
  }
  w.json.skins=[{joints:Array.from({length:count+1},(_,i)=>i+2),skeleton:0,inverseBindMatrices:w.accessor(new Float32Array(ib),'MAT4')}];
  w.json.materials=[{name:'Original synthetic material',doubleSided:true}];
  w.json.scenes=[{nodes:[0]}];w.json.scene=0;w.json.extras={source:`PSX/ENEMY/${id}.EMD`,staticUnmappedObjects:[count]};
  w.json.animations=refs.map((_,i)=>({name:`Clip_${String(i).padStart(3,'0')}_action`,samplers:[],channels:[]}));
  return {bytes,base:w.finish(),emrOffset,eddOffset,frameOffset,jointOffset,stride,root,shift,unit};
}

test('all 36 original IDs and every current nonhuman bone-count layout preserve raw records',()=>{
  assert.equal(ENEMY_IDS.length,36);assert.equal(new Set(ENEMY_IDS).size,36);
  assert.ok(ENEMY_IDS.includes('EM1112'));assert.ok(!ENEMY_IDS.includes('EM1024'));
  for(const count of [10,11,13,15,16,17,20]) {
    const parsed=parseEnemyActions(fixture('EM1000',count).bytes);
    assert.equal(parsed.jointCount,count);assert.equal(parsed.clips.length,3);
    assert.deepEqual(parsed.clips[0].frames,[0,1,2]);assert.deepEqual(parsed.clips[0].speed,[0x8001,0x8002,0x8003]);
    assert.deepEqual(parsed.poses.get(2).angles[0],[424,881,-346]);
    assert.deepEqual(parsed.poses.get(2).offset,[8,-80,-6]);assert.deepEqual(parsed.poses.get(2).movement,[13,-17,4]);
  }
});

test('bounded decoder rejects bad lists, child graphs, strides and truncated poses',()=>{
  const f=fixture();
  for(const mutate of [b=>b.writeUInt16LE(3,f.eddOffset+2),b=>b.writeUInt16LE(0,f.eddOffset+6),
    b=>b.writeUInt32LE(0x8001ffff,f.eddOffset+12),b=>b.writeUInt16LE(12,f.emrOffset+6),
    b=>b[f.emrOffset+f.jointOffset+60]=0,b=>b[f.emrOffset+f.jointOffset+61]=1]) {
    const bad=Buffer.from(f.bytes);mutate(bad);assert.throws(()=>parseEnemyActions(bad));
  }
  assert.throws(()=>parseEnemyActions(f.bytes.subarray(0,f.bytes.length-9)));
});

test('corrected source keeps geometry/native joints, preserves timing metadata and uses independent RxRyRz oracle',()=>{
  const f=fixture('EM1006',16),base=readGlb(f.base),source=parseEnemyActions(f.bytes);
  const result=exportEnemyActions(f.base,source,'EM1006'),glb=readGlb(result.characterGlb),m=result.manifest;
  assert.equal(m.baseGlbSha256,sha256(f.base));assert.equal(m.sourceEmdSha256,sha256(f.bytes));
  assert.equal(m.characterGlbSha256,sha256(result.characterGlb));assert.equal(m.visualReview,'pending');
  assert.equal(m.sourceTimingApplied,false);assert.equal(m.rootMotionApplied,false);assert.equal(m.rootPoseHeightApplied,true);
  for(const key of ['nodes','meshes','skins','materials','scenes'])assert.deepEqual(glb.json[key],base.json[key]);
  assert.deepEqual(glb.bin.subarray(0,base.bin.length),base.bin);
  assert.deepEqual(m.remainingStaticUnmappedObjects,[16]);assert.deepEqual(m.auxiliaryAttachments,[]);
  const clip=glb.json.animations[0],track=clip.channels.find(c=>c.target.path==='translation');
  assert.equal(clip.name,'Clip_000_action');assert.equal(clip.extras.originalExportClipName,clip.name);
  assert.equal(clip.channels.length,17);assert.equal(track.target.node,2);
  assert.deepEqual(clip.extras.sourceFrameIndices,[0,1,2]);assert.deepEqual(clip.extras.psxMovement[2],[13,-17,4]);
  const root=readAccessor(glb,clip.samplers[track.sampler].output);
  [.25,.75,-.125,.25,.725,-.125,.25,.7,-.125].forEach((v,i)=>assert.ok(Math.abs(root[i]-v)<1e-6));
  const [x,y,z]=[424,881,-346].map(a=>a*Math.PI*2/4096);
  const rz=[Math.sin(z),-Math.cos(z),0],ry=[Math.cos(y)*rz[0],rz[1],-Math.sin(y)*rz[0]];
  const expected=[-ry[0],-(Math.cos(x)*ry[1]-Math.sin(x)*ry[2]),Math.sin(x)*ry[1]+Math.cos(x)*ry[2]];
  const [qx,qy,qz,qw]=readAccessor(glb,clip.samplers[0].output).slice(8,12);
  const actual=[2*(qx*qy-qw*qz),1-2*(qx*qx+qz*qz),2*(qy*qz+qw*qx)];
  actual.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<1e-6));
  assert.equal(sha256(exportEnemyActions(f.base,source,'EM1006').characterGlb),m.characterGlbSha256);
});

test('all four Tyrant hearts use source object15/joint1 offset without normalization drift or mesh edits',()=>{
  for(const id of ['EM100C','EM1010','EM110C','EM1110']) {
    const f=fixture(id),base=readGlb(f.base),out=exportEnemyActions(f.base,parseEnemyActions(f.bytes),id);
    const glb=readGlb(out.characterGlb),skin=glb.json.skins[0],part=glb.json.nodes[17];
    assert.ok(!glb.json.nodes[0].children.includes(17));assert.ok(glb.json.nodes[3].children.includes(17));
    [-.312,.76,-.287].forEach((value,axis)=>assert.ok(Math.abs(part.translation[axis]-value)<1e-12));
    assert.deepEqual(glb.json.meshes,base.json.meshes);assert.deepEqual(glb.json.materials,base.json.materials);
    assert.deepEqual(glb.bin.subarray(0,base.bin.length),base.bin);
    const before=readAccessor(base,base.json.skins[0].inverseBindMatrices),after=readAccessor(glb,skin.inverseBindMatrices);
    assert.deepEqual(after.slice(0,15*16),before.slice(0,15*16));
    for(let a=0;a<3;a++)assert.ok(Math.abs(after[15*16+12+a]+f.shift[a])<1e-6);
    // Independently pose the torso with a 90-degree turn. The original raw
    // heart vertex at zero must land at joint-world * native local offset,
    // with no leftover global normalization shift.
    const posed=part.translation.map((v,a)=>v+f.shift[a]+after[15*16+12+a]);
    const world=[2-posed[1],3+posed[0],4+posed[2]];
    [1.24,2.688,3.713].forEach((v,a)=>assert.ok(Math.abs(v-world[a])<1e-6));
    assert.equal(out.manifest.auxiliaryAttachments.length,1);assert.deepEqual(out.manifest.remainingStaticUnmappedObjects,[]);
    assert.ok(glb.json.animations.every(a=>a.channels.every(c=>c.target.node!==17)));
  }
});

test('assembly refuses incompatible parts and never guesses a parent for unlisted objects',()=>{
  const f=fixture('EM100C'),source=parseEnemyActions(f.bytes);
  assert.throws(()=>exportEnemyActions(f.base,source,'EM1010'),/provenance/);
  assert.throws(()=>exportEnemyActions(f.base,source,'EM100E'),/Unsupported/);
  const missing=structuredClone(ENEMY_ASSEMBLIES);missing.attachments[0].sourceObjectIndex=16;
  assert.throws(()=>exportEnemyActions(f.base,source,'EM100C',{assemblies:missing}),/Missing or ambiguous/);
  const duplicate=structuredClone(ENEMY_ASSEMBLIES);duplicate.attachments.push(duplicate.attachments[0]);
  assert.throws(()=>exportEnemyActions(f.base,source,'EM100C',{assemblies:duplicate}),/transformed or multiply/);
  const bad=readGlb(f.base);bad.json.nodes[3].translation[0]*=2;
  assert.throws(()=>exportEnemyActions(new GlbWriter(bad).finish(),source,'EM100C'),/bind scale/);
});

function discFixture(sources,raw=false) {
  const sectors=23+sources.length,logical=Buffer.alloc(sectors*2048);
  function record(name,extent,size,dir){const n=Buffer.from(name,'latin1'),b=Buffer.alloc((33+n.length+1)&~1);
    b[0]=b.length;b.writeUInt32LE(extent,2);b.writeUInt32LE(size,10);b[25]=dir?2:0;b[32]=n.length;n.copy(b,33);return b;}
  function directory(sector,parent,entries){const bytes=Buffer.concat([record(String.fromCharCode(0),sector,2048,true),record(String.fromCharCode(1),parent,2048,true),...entries]);assert.ok(bytes.length<=2048);bytes.copy(logical,sector*2048);}
  logical[16*2048]=1;logical.write('CD001',16*2048+1);logical[16*2048+6]=1;record('\0',20,2048,true).copy(logical,16*2048+156);
  directory(20,20,[record('PSX',21,2048,true)]);directory(21,20,[record('ENEMY',22,2048,true)]);
  directory(22,21,sources.map((s,i)=>record(s.id+'.EMD;1',23+i,s.bytes.length,false)));
  sources.forEach((s,i)=>{assert.ok(s.bytes.length<2048);s.bytes.copy(logical,(23+i)*2048);});
  if(!raw)return logical;const bytes=Buffer.alloc(sectors*2352);
  for(let i=0;i<sectors;i++)logical.copy(bytes,i*2352+24,i*2048,(i+1)*2048);return bytes;
}

test('CLI exports all36 from ISO/raw BIN, keeps inputs immutable and reports partial failures',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'re1-enemy-actions-'));
  try {
    const bases=path.join(root,'bases');await mkdir(bases);
    const fixtures=ENEMY_IDS.map(id=>({id,...fixture(id,id.endsWith('03')?20:15)}));
    for(const f of fixtures)await writeFile(path.join(bases,f.id+'.glb'),f.base);
    const command=fileURLToPath(new URL('./enemy-actions.mjs',import.meta.url));
    for(const raw of [false,true]) {
      const disc=path.join(root,raw?'disc.bin':'disc.iso'),out=path.join(root,raw?'raw-out':'iso-out');
      await writeFile(disc,discFixture(fixtures,raw));
      const result=spawnSync(process.execPath,[command,'--disc',disc,'--base-glbs',bases,'--out',out],{encoding:'utf8'});
      assert.equal(result.status,0,result.stdout+result.stderr);
      const manifest=JSON.parse(await readFile(path.join(out,'enemy-actions-manifest.json'),'utf8'));
      assert.equal(manifest.exportedEnemies,36);assert.equal(manifest.failures,0);assert.deepEqual(manifest.errors,[]);
      assert.deepEqual(manifest.requestedModels,ENEMY_IDS);assert.equal(manifest.rotationOrder,'RxRyRz');
      assert.equal((await readdir(out)).length,37);assert.ok(manifest.models.every(m=>m.visualReview==='pending'));
    }
    await rm(path.join(bases,'EM1100.glb'));
    const out=path.join(root,'partial'),result=spawnSync(process.execPath,[command,'--disc',path.join(root,'disc.iso'),'--base-glbs',bases,'--out',out],{encoding:'utf8'});
    assert.equal(result.status,2,result.stdout+result.stderr);
    const manifest=JSON.parse(await readFile(path.join(out,'enemy-actions-manifest.json'),'utf8'));
    assert.equal(manifest.exportedEnemies,35);assert.equal(manifest.failures,1);assert.equal(manifest.errors[0].model,'EM1100');
    assert.equal(sha256(await readFile(path.join(bases,'EM1000.glb'))),sha256(fixtures[0].base));
  }finally{await rm(root,{recursive:true,force:true});}
});
