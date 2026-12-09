import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,readdir,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {NPC_CHARACTER_SOURCES,proveNpcBodyCompatibility,exportNpcCharacterActions} from './npc-character-actions.mjs';
import {CHARACTER_IDS,parseCharacterActions,exportCharacterActions} from './character-actions.mjs';
import {GlbWriter,readGlb,readAccessor} from './export.mjs';
import {sha256} from './decode.mjs';

// Synthetic source bytes, including negative/compound angles, high16 timing,
// an empty native header, a single source pose, full hand and an auxiliary mesh.
function fixture(id='EM1022',clipCount=59,skinJointCount=15) {
  const emrOffset=4,frameOffset=172,jointOffset=98,stride=104;
  const refs=Array.from({length:clipCount},(_,i)=>i===2?[]:i===7?[1]:[0,1,2]);
  const eddOffset=emrOffset+frameOffset+3*stride;
  const tmdOffset=eddOffset+clipCount*4+refs.reduce((sum,frames)=>sum+frames.length*4,0),timOffset=tmdOffset+12;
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
  let cursor=clipCount*4;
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
  for(let i=0;i<9;i++){joints[i*4]=i<3?0:i<6?14:skinJointCount-1;weights[i*4]=1;}
  const ib=Array(skinJointCount*16).fill(0);for(let i=0;i<skinJointCount;i++)for(let axis=0;axis<4;axis++)ib[i*16+axis*5]=1;
  w.json.meshes=[{name:`PSX_ENEMY_${id}.EMD`,primitives:[{attributes:{POSITION:position,
    NORMAL:w.accessor(new Float32Array(Array.from({length:9},()=>[0,0,1]).flat()),'VEC3',34962),
    TEXCOORD_0:w.accessor(new Float32Array(Array.from({length:9},(_,i)=>[i/8,1-i/8]).flat()),'VEC2',34962),
    JOINTS_0:w.accessor(new Uint8Array(joints),'VEC4',34962),WEIGHTS_0:w.accessor(new Float32Array(weights),'VEC4',34962)},
    indices:w.accessor(new Uint16Array([0,1,2,3,4,5,6,7,8]),'SCALAR',34963),material:0,mode:4}]}];
  w.json.nodes=[{name:'ModelRoot',children:[1,2,17]},{name:`PSX_ENEMY_${id}.EMD`,mesh:0,skin:0},
    ...Array.from({length:15},(_,i)=>({name:`Bone_${String(i).padStart(2,'0')}`,
      translation:i?[-10*i*.001,-20*i*.001,3*i*.001]:[0,0,0],
      ...(i===0?{children:Array.from({length:14},(_,j)=>j+3)}:{})})),
    {name:'UnmappedPart_15',extras:{sourceObjectIndex:15,animated:false}}];
  if(skinJointCount===15){w.json.nodes[0].children.pop();w.json.nodes.pop();}
  w.json.skins=[{joints:Array.from({length:skinJointCount},(_,i)=>i+2),skeleton:skinJointCount===15?2:0,inverseBindMatrices:w.accessor(new Float32Array(ib),'MAT4')}];
  const image=w.accessor(new Uint8Array([137,80,78,71,13,10,26,10,42,7]),'SCALAR');
  w.json.images=[{bufferView:w.json.accessors[image].bufferView,mimeType:'image/png'}];
  w.json.textures=[{sampler:0,source:0}];w.json.samplers=[{magFilter:9728,minFilter:9728}];
  w.json.materials=[{name:'Untouched synthetic material',doubleSided:true,pbrMetallicRoughness:{baseColorTexture:{index:0}}}];
  w.json.scenes=[{nodes:[0]}];w.json.scene=0;w.json.extras={source:`PSX/ENEMY/${id}.EMD`,staticUnmappedObjects:skinJointCount===16?[15]:[]};
  w.json.animations=[{name:'Clip_001_action',samplers:[],channels:[]}];
  return {bytes,base:w.finish(),eddOffset,tmdOffset,emrOffset};
}

function pair(spec) {
  return {npc:fixture(spec.id,spec.clipCount,spec.skinJointCount),
    playable:fixture(spec.playableCharacterId,35,spec.skinJointCount)};
}

test('proves complete 15/16-joint body equivalence with only two source labels excluded',()=>{
  for(const spec of NPC_CHARACTER_SOURCES) {
    const {npc,playable}=pair(spec),proof=proveNpcBodyCompatibility(npc.base,playable.base,spec.id);
    assert.equal(proof.exact,true);assert.equal(proof.nativeJointCount,15);assert.equal(proof.skinJointCount,spec.skinJointCount);
    assert.equal(proof.animationBanksCompared,false);assert.equal(proof.sourceProvenanceValidated,true);
    assert.deepEqual(proof.ignoredSourceNameFields.map(x=>x.path),['nodes[1].name','meshes[0].name']);
    assert.ok(proof.ignoredSourceNameFields.every(x=>x.npcValue===`PSX_ENEMY_${spec.id}.EMD`&&
      x.playableValue===`PSX_ENEMY_${spec.playableCharacterId}.EMD`));
    // Old animation labels and stored motion data are deliberately unrelated.
    const changed=readGlb(playable.base);changed.json.animations=[];
    assert.equal(proveNpcBodyCompatibility(npc.base,new GlbWriter(changed).finish(),spec.id).exact,true);
  }
});

test('rejects changed body geometry, skin, texture, rest, scene and any non-source label',()=>{
  const spec=NPC_CHARACTER_SOURCES[1],{npc,playable}=pair(spec);
  const changeAccessor=(base,index)=>{
    const a=base.json.accessors[index],v=base.json.bufferViews[a.bufferView];
    base.bin[(v.byteOffset||0)+(a.byteOffset||0)]^=1;
  };
  const mutations=[
    ['position',b=>changeAccessor(b,b.json.meshes[0].primitives[0].attributes.POSITION)],
    ['normal',b=>changeAccessor(b,b.json.meshes[0].primitives[0].attributes.NORMAL)],
    ['uv',b=>changeAccessor(b,b.json.meshes[0].primitives[0].attributes.TEXCOORD_0)],
    ['hand binding',b=>changeAccessor(b,b.json.meshes[0].primitives[0].attributes.JOINTS_0)],
    ['weights',b=>changeAccessor(b,b.json.meshes[0].primitives[0].attributes.WEIGHTS_0)],
    ['indices',b=>changeAccessor(b,b.json.meshes[0].primitives[0].indices)],
    ['bind',b=>changeAccessor(b,b.json.skins[0].inverseBindMatrices)],
    ['rest',b=>{b.json.nodes[3].translation[1]+=.000001;}],
    ['auxiliary label',b=>{b.json.nodes[17].name='Changed auxiliary object';}],
    ['material',b=>{b.json.materials[0].doubleSided=false;}],
    ['texture',b=>{b.bin[b.json.bufferViews[b.json.images[0].bufferView].byteOffset]^=1;}],
    ['scene',b=>{b.json.scenes[0].nodes=[2];}],
    ['source label',b=>{b.json.meshes[0].name='Almost the same body';}],
    ['provenance',b=>{b.json.extras.source='PSX/ENEMY/CHAR12.EMD';}]
  ];
  for(const [label,mutate] of mutations) {
    const changed=readGlb(playable.base);mutate(changed);
    assert.throws(()=>proveNpcBodyCompatibility(npc.base,new GlbWriter(changed).finish(),spec.id),undefined,label);
  }
  // No tolerance may turn an almost matching body into certified compatibility.
  const truncated=readGlb(playable.base);truncated.json.bufferViews[0].byteLength=1;
  assert.throws(()=>proveNpcBodyCompatibility(npc.base,new GlbWriter(truncated).finish(),spec.id),/out of bounds/);
});

test('exports every NPC header with its own identity, source metadata and unchanged complete body',()=>{
  for(const spec of NPC_CHARACTER_SOURCES) {
    const {npc,playable}=pair(spec),parsed=parseCharacterActions(npc.bytes);
    const hashes=[sha256(npc.base),sha256(playable.base),sha256(npc.bytes)];
    const result=exportNpcCharacterActions(npc.base,playable.base,parsed,spec.id),output=readGlb(result.characterGlb),original=readGlb(npc.base);
    const m=result.manifest;
    assert.equal(m.format,'RE1 corrected NPC character actions v1');assert.equal(m.id,spec.id);
    assert.equal(m.sourceCharacter,`PSX/ENEMY/${spec.id}.EMD`);assert.equal(m.sourceEmdSha256,hashes[2]);
    assert.equal(m.baseGlbSha256,hashes[0]);assert.equal(m.playableBaseGlbSha256,hashes[1]);
    assert.equal(m.playableCharacterId,spec.playableCharacterId);assert.equal(m.bodyCompatibility.exact,true);
    assert.equal(m.clipCount,spec.clipCount);assert.equal(m.exportedClipCount,spec.clipCount-1);
    assert.equal(m.visualReview,'pending');assert.equal(m.rotationOrder,'RxRyRz');assert.equal(m.previewFps,30);
    assert.equal(m.rootPoseHeightApplied,true);assert.equal(m.rootMotionApplied,false);assert.equal(m.sourceTimingApplied,false);
    assert.deepEqual(m.clips.map(x=>x.index),Array.from({length:spec.clipCount},(_,i)=>i));
    assert.equal(m.clips[2].status,'empty-native-header');assert.equal(m.clips[2].frames,0);
    assert.equal(m.clips[7].frames,1);assert.deepEqual(m.clips[7].sourceFrameIndices,[1]);
    assert.deepEqual(m.clips[4].sourceFrameSpeed,[0x8001,0x8002,0x8003]);
    assert.deepEqual(m.clips[4].sourceAngles[2][0],[424,881,-346]);
    assert.deepEqual(m.clips[4].psxRootOffsets[2],[8,-1798,-6]);
    for(const field of ['nodes','meshes','skins','materials','images','textures','samplers','scenes'])
      assert.deepEqual(output.json[field],original.json[field],field);
    assert.deepEqual(output.bin.subarray(0,original.bin.length),original.bin);
    assert.equal(output.json.extras.playableCharacterId,spec.playableCharacterId);
    assert.equal(output.json.extras.bodyCompatibility.skinJointCount,spec.skinJointCount);
    for(const animation of output.json.animations) {
      assert.equal(animation.channels.length,16);
      assert.ok(animation.channels.every(c=>original.json.skins[0].joints.slice(0,15).includes(c.target.node)));
      assert.equal(animation.extras.sourceCharacter,`PSX/ENEMY/${spec.id}.EMD`);
      assert.equal(animation.extras.rootPoseHeightApplied,true);assert.equal(animation.extras.sourceTimingApplied,false);
    }
    const single=output.json.animations.find(x=>x.extras.index===7);
    assert.equal(readAccessor(output,single.samplers[0].input).length,2,'Two playback keys still represent one recorded source pose');
    assert.equal(single.extras.frames,1);assert.equal(m.characterGlbSha256,sha256(result.characterGlb));
    assert.deepEqual([sha256(npc.base),sha256(playable.base),sha256(npc.bytes)],hashes);
  }
});

test('new wrapper rejects wrong pairs, missing original headers and non-native joint counts',()=>{
  const spec=NPC_CHARACTER_SOURCES[0],{npc,playable}=pair(spec),parsed=parseCharacterActions(npc.bytes);
  assert.throws(()=>exportNpcCharacterActions(npc.base,playable.base,parsed,'EM1024'),/Unsupported/);
  assert.throws(()=>exportNpcCharacterActions(npc.base,playable.base,{...parsed,clips:parsed.clips.slice(1)},spec.id),/59 original/);
  assert.throws(()=>exportNpcCharacterActions(npc.base,playable.base,{...parsed,jointCount:14},spec.id),/15 original/);
  assert.throws(()=>exportNpcCharacterActions(npc.base,fixture('CHAR13',35,15).base,parsed,spec.id),/provenance/);
  assert.throws(()=>exportCharacterActions(npc.base,parsed,spec.id),/Unsupported/);
});

test('original five-character derivative bytes retain pinned pre-refactor golden hashes',()=>{
  // Generated with unchanged character-actions.mjs at eb70c17b00026b3e1d54463974bd5590f6343a30.
  const golden={CHAR10:'3ceb62ff0c4e888071e674cb53fe8d7df640773d79e2df932b6008db4db26e5c',
    CHAR11:'1cbbf7b9409ff35940a8f7e977fb0134e61f02d35dcc277519668930988ac6ec',
    CHAR12:'1a5ff2d4a6c14c797f4a7793442afe41ef92867232da543d4eed78335cfb0dcd',
    CHAR13:'160b2b5862804e3a4ce0eab01f6406f90c137a8972649277c604d09f5ff1ac97',
    EM1024:'4af782d21ed64febf11fa5a5fca5fb1ac244d76e8f62be3d3ff5a8a518d05d5d'};
  assert.deepEqual(CHARACTER_IDS,Object.keys(golden));
  for(const id of CHARACTER_IDS) {
    const f=fixture(id,35,16),result=exportCharacterActions(f.base,parseCharacterActions(f.bytes),id);
    assert.equal(sha256(result.characterGlb),golden[id],id);
  }
});

function discFixture(sources,raw=false) {
  let next=23;
  const files=Object.entries(sources).map(([id,bytes])=>{
    const sector=next;next+=Math.ceil(bytes.length/2048);return {id,bytes,sector};
  });
  const logical=Buffer.alloc(next*2048);
  function record(name,extent,size,dir){const n=Buffer.from(name,'latin1'),b=Buffer.alloc((33+n.length+1)&~1);
    b[0]=b.length;b.writeUInt32LE(extent,2);b.writeUInt32LE(size,10);b[25]=dir?2:0;b[32]=n.length;n.copy(b,33);return b;}
  function directory(sector,parent,entries){Buffer.concat([record(String.fromCharCode(0),sector,2048,true),record(String.fromCharCode(1),parent,2048,true),...entries]).copy(logical,sector*2048);}
  logical[16*2048]=1;logical.write('CD001',16*2048+1);logical[16*2048+6]=1;record('\0',20,2048,true).copy(logical,16*2048+156);
  directory(20,20,[record('PSX',21,2048,true)]);directory(21,20,[record('ENEMY',22,2048,true)]);
  directory(22,21,files.map(x=>record(x.id+'.EMD;1',x.sector,x.bytes.length,false)));
  for(const f of files)f.bytes.copy(logical,f.sector*2048);
  if(!raw)return logical;const bytes=Buffer.alloc(next*2352);
  for(let i=0;i<next;i++)logical.copy(bytes,i*2352+24,i*2048,(i+1)*2048);return bytes;
}

test('fixed two-NPC CLI reads ISO/raw BIN and preserves every input and existing output sibling',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'re1-npc-actions-'));
  const command=fileURLToPath(new URL('./npc-character-actions.mjs',import.meta.url));
  try {
    const bases=path.join(root,'Source'),sources={},protectedFiles=new Map();await mkdir(bases);
    for(const spec of NPC_CHARACTER_SOURCES) {
      const {npc,playable}=pair(spec);sources[spec.id]=npc.bytes;
      for(const [id,base] of [[spec.id,npc.base],[spec.playableCharacterId,playable.base]]) {
        const p=path.join(bases,id+'.glb');await writeFile(p,base);protectedFiles.set(p,sha256(base));
      }
    }
    for(const [folder,files] of [['CharacterActions',['character-actions-manifest.json',...CHARACTER_IDS.map(x=>x+'-source-actions.glb')]],
      ['WeaponBanks',['emw-manifest.json',...Array.from({length:30},(_,i)=>`existing-bank-${i}.glb`)]]]) {
      const dir=path.join(root,folder);await mkdir(dir);
      for(const file of files){const p=path.join(dir,file),bytes=Buffer.from(`Protected original ${folder}/${file}\n`);await writeFile(p,bytes);protectedFiles.set(p,sha256(bytes));}
    }
    const run=(disc,out,extra=[])=>spawnSync(process.execPath,[command,'--disc',disc,'--base-glbs',bases,'--out',out,...extra],{encoding:'utf8'});
    for(const raw of [false,true]) {
      const disc=path.join(root,raw?'disc.bin':'disc.iso'),out=path.join(root,raw?'raw':'iso','NpcCharacterActions');
      const discBytes=discFixture(sources,raw);await writeFile(disc,discBytes);protectedFiles.set(disc,sha256(discBytes));
      const result=run(disc,out);assert.equal(result.status,0,result.stdout+result.stderr);
      const manifest=JSON.parse(await readFile(path.join(out,'npc-character-actions-manifest.json'),'utf8'));
      assert.equal(manifest.format,'RE1 corrected NPC character actions batch v1');
      assert.deepEqual(manifest.requestedModels,['EM1022','EM1023']);assert.equal(manifest.exportedCharacters,2);
      assert.equal(manifest.failures,0);assert.deepEqual(manifest.errors,[]);assert.equal(manifest.visualReview,'pending');
      assert.equal(manifest.rotationOrder,'RxRyRz');assert.equal(manifest.rootPoseHeightApplied,true);
      assert.equal(manifest.rootMotionApplied,false);assert.equal(manifest.sourceTimingApplied,false);
      assert.deepEqual((await readdir(out)).sort(),['EM1022-source-actions.glb','EM1023-source-actions.glb','npc-character-actions-manifest.json']);
      for(const model of manifest.models) {
        const spec=NPC_CHARACTER_SOURCES.find(x=>x.id===model.id);
        assert.equal(model.clipCount,spec.clipCount);assert.equal(model.bodyCompatibility.exact,true);
        assert.equal(model.characterGlbSha256,sha256(await readFile(path.join(out,model.characterFile))));
      }
    }
    assert.notEqual(run(path.join(root,'disc.iso'),path.join(root,'CharacterActions')).status,0);
    assert.notEqual(run(path.join(root,'disc.iso'),path.join(root,'bad','NpcCharacterActions'),['--models','EM1024']).status,0);
    assert.notEqual(run(path.join(root,'disc.iso'),path.join(bases,'NpcCharacterActions')).status,0);
    const linked=path.join(root,'linked');await mkdir(linked);await symlink(bases,path.join(linked,'NpcCharacterActions'),'dir');
    assert.notEqual(run(path.join(root,'disc.iso'),path.join(linked,'NpcCharacterActions')).status,0);
    for(const [file,hash] of protectedFiles)assert.equal(sha256(await readFile(file)),hash,file);
    // Incomplete output cannot masquerade as a full successful source recovery.
    await rm(path.join(bases,'CHAR13.glb'));
    const out=path.join(root,'partial','NpcCharacterActions'),result=run(path.join(root,'disc.iso'),out);
    assert.equal(result.status,2,result.stdout+result.stderr);
    const manifest=JSON.parse(await readFile(path.join(out,'npc-character-actions-manifest.json'),'utf8'));
    assert.equal(manifest.exportedCharacters,1);assert.equal(manifest.failures,1);assert.equal(manifest.errors[0].model,'EM1023');
    assert.deepEqual(manifest.models.map(x=>x.id),['EM1022']);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('a bad source disc writes an explicit failed NPC batch instead of a valid-looking empty catalog',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'re1-npc-failed-'));
  try {
    const bases=path.join(root,'Source'),disc=path.join(root,'bad.bin'),out=path.join(root,'NpcCharacterActions');
    await mkdir(bases);await writeFile(disc,Buffer.alloc(128));
    const result=spawnSync(process.execPath,[fileURLToPath(new URL('./npc-character-actions.mjs',import.meta.url)),
      '--disc',disc,'--base-glbs',bases,'--out',out],{encoding:'utf8'});
    assert.equal(result.status,2,result.stdout+result.stderr);
    const manifest=JSON.parse(await readFile(path.join(out,'npc-character-actions-manifest.json'),'utf8'));
    assert.equal(manifest.exportedCharacters,0);assert.equal(manifest.failures,1);assert.equal(manifest.errors.length,1);
    assert.equal(manifest.models.length,0);assert.equal(manifest.visualReview,'pending');
  }finally{await rm(root,{recursive:true,force:true});}
});
