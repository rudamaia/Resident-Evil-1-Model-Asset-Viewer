import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {parseCharacterEmd,sha256} from './decode.mjs';
import {GlbWriter,readGlb,readAccessor} from './export.mjs';
import {NPC_WEAPONS,exportNpcWeapon} from './npc-weapons.mjs';

// Synthetic EMD/TMD records only; no game BIN or source asset is embedded.
function nativeFixture() {
  const jointCount=15,frameStride=104,emrOffset=4,jointOffset=98,frameOffset=172,eddOffset=emrOffset+frameOffset+frameStride,tmdOffset=eddOffset+8,timOffset=tmdOffset+12;
  const timSize=20+16*16*2,emd=Buffer.alloc(timOffset+timSize+20);
  emd.writeUInt16LE(jointOffset,emrOffset);emd.writeUInt16LE(frameOffset,emrOffset+2);emd.writeUInt16LE(jointCount,emrOffset+4);emd.writeUInt16LE(frameStride,emrOffset+6);
  for(let i=1;i<15;i++){emd.writeInt16LE(10*i,emrOffset+8+i*6);emd.writeInt16LE(20*i,emrOffset+8+i*6+2);emd.writeInt16LE(3*i,emrOffset+8+i*6+4);}
  emd.writeUInt16LE(14,emrOffset+jointOffset);emd.writeUInt16LE(60,emrOffset+jointOffset+2);
  for(let i=1;i<15;i++)emd[emrOffset+jointOffset+60+i-1]=i;
  emd.writeUInt32LE(0x10,timOffset);emd.writeUInt32LE(2,timOffset+4);emd.writeUInt32LE(12+512,timOffset+8);emd.writeUInt16LE(16,timOffset+16);emd.writeUInt16LE(16,timOffset+18);
  for(let i=0;i<256;i++)emd.writeUInt16LE(31,timOffset+20+i*2);
  emd.writeUInt32LE(emrOffset,emd.length-16);emd.writeUInt32LE(eddOffset,emd.length-12);emd.writeUInt32LE(tmdOffset,emd.length-8);emd.writeUInt32LE(timOffset,emd.length-4);
  const frameRefs=Array.from({length:15},(_,i)=>i===4?[]:i===7?[1]:[0,1]);
  const we=8+2*frameStride,wt=we+60+frameRefs.reduce((n,f)=>n+f.length*4,0),emw=Buffer.alloc(wt+92+8);
  emw.writeUInt16LE(8,2);emw.writeUInt16LE(15,4);emw.writeUInt16LE(frameStride,6);
  emw.writeInt16LE(1024,8+frameStride+12+14*6+4);emw.writeInt16LE(9,8+frameStride);
  let frameCursor=60;
  for(let i=0;i<15;i++){emw.writeUInt16LE(frameRefs[i].length,we+i*4);emw.writeUInt16LE(frameCursor,we+i*4+2);for(const p of frameRefs[i]){emw.writeUInt32LE(((p+1)<<16)|p,we+frameCursor);frameCursor+=4;}}
  emw.writeUInt32LE(92,wt);emw.writeUInt32LE(1,wt+8);
  emw.writeUInt32LE(28,wt+12);emw.writeUInt32LE(3,wt+16);emw.writeUInt32LE(52,wt+28);emw.writeUInt32LE(1,wt+32);
  [[0,0,0],[30,0,0],[0,40,0]].forEach((v,i)=>v.forEach((c,a)=>emw.writeInt16LE(c,wt+40+i*8+a*2)));
  const poly=wt+64;emw[poly]=9;emw[poly+1]=6;emw[poly+3]=0x34;
  emw[poly+4]=1;emw[poly+5]=1;emw[poly+8]=2;emw[poly+9]=1;emw[poly+12]=1;emw[poly+13]=2;emw.writeUInt16LE(0x100,poly+10);
  [0,1,2].forEach((v,i)=>emw.writeUInt16LE(v,poly+18+i*4));emw.writeUInt32LE(we,emw.length-8);emw.writeUInt32LE(wt,emw.length-4);
  const w=new GlbWriter(),position=w.accessor(new Float32Array([0,0,0,1,0,0,0,1,0,1,1,0,2,1,0,1,2,0]),'VEC3',34962,true);
  const j=Array(24).fill(0),weights=Array(24).fill(0);for(let i=0;i<6;i++){j[i*4]=i<3?0:14;weights[i*4]=1;}
  w.json.meshes=[{primitives:[{attributes:{POSITION:position,JOINTS_0:w.accessor(new Uint8Array(j),'VEC4',34962),WEIGHTS_0:w.accessor(new Float32Array(weights),'VEC4',34962)},indices:w.accessor(new Uint16Array([0,1,2,3,4,5]),'SCALAR',34963),mode:4}]}];
  w.json.nodes=[{name:'ModelRoot',children:[1,2]},{mesh:0,skin:0},...Array.from({length:15},(_,i)=>({name:`Bone_${String(i).padStart(2,'0')}`,translation:i?[-10*i*.001,-20*i*.001,3*i*.001]:[0,0,0],...(i===0?{children:Array.from({length:14},(_,x)=>x+3)}:{})}))];
  w.json.skins=[{joints:Array.from({length:15},(_,i)=>i+2),skeleton:2}];w.json.scenes=[{nodes:[0]}];w.json.scene=0;w.json.extras={source:'PSX/ENEMY/CHAR10.EMD'};
  return{emd,emw,base:w.finish(),we,wt,poly};
}


function fixture(id='EM1022') {
  const raw=nativeFixture(),base=readGlb(raw.base),writer=new GlbWriter(base);
  const count=id==='EM1022'?44:id==='EM1023'?42:46;
  writer.json.extras.source='PSX/ENEMY/'+id+'.EMD';
  const indices=[0,1,2,...Array.from({length:count},()=>[3,4,5]).flat()];
  writer.json.meshes[0].primitives[0].indices=writer.accessor(new Uint16Array(indices),'SCALAR',34963);
  if(id==='EM1023') {
    writer.json.nodes[0].children.push(writer.json.nodes.length);
    writer.json.skins[0].joints.push(writer.json.nodes.length);
    writer.json.nodes.push({name:'UnmappedPart_15',translation:[0,0,0]});
  }
  return {...raw,base:writer.finish(),tmd:Buffer.from(raw.emw.subarray(raw.wt,raw.emw.length-8)),character:parseCharacterEmd(raw.emd)};
}

test('all five exact NPC attachments preserve source inputs and prove native hand replacement',()=>{
  for(const [id,spec]of Object.entries(NPC_WEAPONS)) {
    const f=fixture(spec.characterId),before=sha256(f.base),emdHash=sha256(f.emd),tmdHash=sha256(f.tmd);
    const {weaponGlb,manifest}=exportNpcWeapon(f.base,f.character,f.tmd,id),weapon=readGlb(weaponGlb);
    assert.equal(manifest.characterId,spec.characterId);assert.equal(manifest.playableCharacterId,spec.playableCharacterId);
    assert.equal(manifest.baseGlbSha256,before);assert.equal(manifest.sourceEmdSha256,emdHash);
    assert.equal(manifest.sourceTmdSha256,tmdHash);assert.equal(manifest.sourceObjectCount,1);
    assert.equal(manifest.handReplacement.removedTriangles,spec.handTriangles);
    assert.equal(manifest.handReplacement.retainedBodyTriangles,1);
    assert.equal(manifest.handReplacement.completeRigPreserved,true);
    assert.equal(manifest.handReplacement.bodyGeometryExported,false);
    assert.deepEqual(manifest.attachment,{boneIndex:14,boneName:'Bone_14',sourceObjectIndex:0,localPosition:[0,0,0],localRotation:[0,0,0,1],localScale:[1,1,1],replacesOriginalJointDraw:true});
    assert.equal(weapon.json.nodes[0].name,id+'_NativeWeapon');assert.deepEqual(weapon.json.nodes[0].translation,[0,0,0]);
    assert.deepEqual(weapon.json.nodes[0].rotation,[0,0,0,1]);assert.deepEqual(weapon.json.nodes[0].scale,[1,1,1]);
    const p=weapon.json.meshes[0].primitives[0],vertices=readAccessor(weapon,p.attributes.POSITION);
    assert.ok(Math.abs(vertices[3]+.03)<1e-6);assert.ok(Math.abs(vertices[7]+.04)<1e-6);
    assert.deepEqual(readAccessor(weapon,p.indices),[0,2,1]);assert.equal(weapon.json.images[0].mimeType,'image/png');
    assert.equal(weapon.json.extras.textureSource,'matching-original-NPC-EMD-TIM');
    assert.equal(weapon.json.extras.visualReview,'pending');assert.equal(weapon.json.extras.runtimeMappingApproved,false);
    assert.equal(weapon.json.extras.weaponType,'unreviewed');assert.equal(weapon.json.extras.barrelCalibration,'unreviewed');
    assert.equal(sha256(f.base),before);assert.equal(sha256(f.emd),emdHash);assert.equal(sha256(f.tmd),tmdHash);
  }
});

test('wrong NPC identity, incomplete/full-rig changes and blended hand geometry are rejected',()=>{
  const f=fixture();
  assert.throws(()=>exportNpcWeapon(f.base,f.character,f.tmd,'WS999'),/five explicitly/);
  assert.throws(()=>exportNpcWeapon(f.base,f.character,f.tmd,'WS242'),/provenance/);
  assert.throws(()=>exportNpcWeapon(f.base,{...f.character,jointCount:14},f.tmd,'WS224'),/fifteen/);
  const base=readGlb(f.base),missing=new GlbWriter(base);missing.json.skins[0].joints.pop();
  assert.throws(()=>exportNpcWeapon(missing.finish(),f.character,f.tmd,'WS224'),/joint count/);
  const blended=new GlbWriter(base),p=blended.json.meshes[0].primitives[0],weights=readAccessor(base,p.attributes.WEIGHTS_0);
  weights[12]=.5;weights[13]=.5;p.attributes.WEIGHTS_0=blended.accessor(new Float32Array(weights),'VEC4',34962);
  assert.throws(()=>exportNpcWeapon(blended.finish(),f.character,f.tmd,'WS224'),/partially blended/);
  const reduced=new GlbWriter(base);reduced.json.meshes[0].primitives[0].indices=reduced.accessor(new Uint16Array([0,1,2,3,4,5]),'SCALAR',34963);
  assert.throws(()=>exportNpcWeapon(reduced.finish(),f.character,f.tmd,'WS224'),/triangle count changed/);
});

test('truncated, absolute-address, unsupported and invalid texture TMDs fail closed',()=>{
  const f=fixture();
  for(const mutate of [
    b=>b.writeUInt32LE(1,4),
    b=>b.writeUInt32LE(2,8),
    b=>b.writeUInt32LE(0xffffffff,12),
    b=>{b[67]=0x20;},
    b=>b.writeUInt16LE(99,82)
  ]) {
    const b=Buffer.from(f.tmd);mutate(b);assert.throws(()=>exportNpcWeapon(f.base,f.character,b,'WS224'));
  }
  assert.throws(()=>exportNpcWeapon(f.base,f.character,f.tmd.subarray(0,-4),'WS224'));
  const texture={bpp:0,x:0,y:0,width:16,height:16,pixelsPerWord:4,pixels:Array(256).fill(1),
    clut:{x:0,y:0,width:16,height:1,colors:Array(16).fill(31)}};
  const indexed={...f.character,texture},badClut=Buffer.from(f.tmd);badClut.writeUInt16LE(0,74);badClut.writeUInt16LE(1,70);
  assert.throws(()=>exportNpcWeapon(f.base,indexed,badClut,'WS224'),/CLUT.*outside/);
  const badPage=Buffer.from(f.tmd);badPage.writeUInt16LE(1,74);
  assert.throws(()=>exportNpcWeapon(f.base,indexed,badPage,'WS224'),/UV.*outside/);
});

function isoFixture(files,raw=false) {
  function record(name,extent,size,directory){const bytes=Buffer.from(name,'latin1'),len=(33+bytes.length+1)&~1,b=Buffer.alloc(len);b[0]=len;b.writeUInt32LE(extent,2);b.writeUInt32LE(size,10);b[25]=directory?2:0;b[32]=bytes.length;bytes.copy(b,33);return b;}
  const located=[];let sector=24;
  for(const [name,bytes]of files){located.push({name,bytes,sector});sector+=Math.ceil(bytes.length/2048);}
  const logical=Buffer.alloc(sector*2048);
  function dir(location,parent,children){Buffer.concat([record(String.fromCharCode(0),location,2048,true),record(String.fromCharCode(1),parent,2048,true),...children]).copy(logical,location*2048);}
  logical[16*2048]=1;logical.write('CD001',16*2048+1);logical[16*2048+6]=1;record(String.fromCharCode(0),20,2048,true).copy(logical,16*2048+156);
  dir(20,20,[record('PSX',21,2048,true)]);dir(21,20,[record('ENEMY',22,2048,true),record('PLAYERS',23,2048,true)]);
  for(const [folder,at]of [['ENEMY',22],['PLAYERS',23]])dir(at,21,located.filter(f=>f.name.startsWith(folder+'/')).map(f=>record(f.name.split('/')[1]+';1',f.sector,f.bytes.length,false)));
  for(const f of located)f.bytes.copy(logical,f.sector*2048);
  if(!raw)return logical;const output=Buffer.alloc(sector*2352);for(let i=0;i<sector;i++)logical.copy(output,i*2352+24,i*2048,(i+1)*2048);return output;
}

test('fixed CLI recovers all five sources from logical ISO and raw BIN; partial output stays reviewable and fails',async()=>{
  const temporary=await mkdtemp(path.join(tmpdir(),'re1-npc-weapons-'));
  try {
    const base=path.join(temporary,'Source'),enemy=path.join(base,'enemies','PSX','ENEMY');
    await mkdir(enemy,{recursive:true});const files=[];
    for(const id of ['EM1022','EM1023','EM1024']){const f=fixture(id);await writeFile(path.join(enemy,id+'.glb'),f.base);files.push(['ENEMY/'+id+'.EMD',f.emd]);}
    for(const id of Object.keys(NPC_WEAPONS))files.push(['PLAYERS/'+id+'.TMD',fixture().tmd]);
    const cli=fileURLToPath(new URL('./npc-weapons.mjs',import.meta.url));
    const before=await Promise.all(['EM1022','EM1023','EM1024'].map(async id=>sha256(await readFile(path.join(enemy,id+'.glb')))));
    for(const raw of [false,true]) {
      const disc=path.join(temporary,raw?'input.bin':'input.iso'),out=path.join(temporary,raw?'raw-output':'iso-output','NpcWeaponSources');
      await writeFile(disc,isoFixture(files,raw));const discBefore=sha256(await readFile(disc));
      const run=spawnSync(process.execPath,[cli,'--disc',disc,'--base-glbs',base,'--out',out],{encoding:'utf8',timeout:30000});
      assert.equal(run.status,0,run.stdout+run.stderr);const manifest=JSON.parse(await readFile(path.join(out,'npc-weapon-sources-manifest.json'),'utf8'));
      assert.equal(manifest.exportedWeapons,5);assert.equal(manifest.failures,0);assert.deepEqual(manifest.errors,[]);
      assert.deepEqual(manifest.models.map(m=>m.id),Object.keys(NPC_WEAPONS));assert.equal((await readdir(out)).length,6);
      assert.equal(sha256(await readFile(disc)),discBefore);
    }
    const partial=path.join(temporary,'partial.bin'),out=path.join(temporary,'partial-output','NpcWeaponSources');
    await writeFile(partial,isoFixture(files.filter(([name])=>!name.endsWith('WS242.TMD')),true));
    const failed=spawnSync(process.execPath,[cli,'--disc',partial,'--base-glbs',base,'--out',out],{encoding:'utf8',timeout:30000});
    assert.equal(failed.status,1);const manifest=JSON.parse(await readFile(path.join(out,'npc-weapon-sources-manifest.json'),'utf8'));
    assert.equal(manifest.exportedWeapons,4);assert.equal(manifest.failures,1);assert.equal(manifest.errors[0].id,'WS242');
    assert.equal((await readdir(out)).length,5);
    const after=await Promise.all(['EM1022','EM1023','EM1024'].map(async id=>sha256(await readFile(path.join(enemy,id+'.glb')))));
    assert.deepEqual(after,before);
  } finally {await rm(temporary,{recursive:true,force:true});}
});
