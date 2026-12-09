import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseCharacterEmd,parseEmw,weaponIdentity,communityAction,textureUv,texturePixels,psxQuaternion} from './decode.mjs';
import {GlbWriter,readGlb,readAccessor,exportEmw} from './export.mjs';
import {openDisc} from './iso.mjs';

// Completely synthetic binary records, containing no source game data.
test('native compound-axis rotations match the PSX matrix acting on basis vectors',()=>{
  // Independent matrix reference from PSn00bSDK's RotMatrix definition.
  // Apply Z, then Y, then X to a column vector; conjugate the input/output
  // vectors by the export coordinate basis. This must catch reversed order.
  function reference(angles,vector) {
    const [x,y,z]=angles.map(a=>a*Math.PI*2/4096),[a,b,c]=[-vector[0],-vector[1],vector[2]];
    const rz=[Math.cos(z)*a-Math.sin(z)*b,Math.sin(z)*a+Math.cos(z)*b,c];
    const ry=[Math.cos(y)*rz[0]+Math.sin(y)*rz[2],rz[1],-Math.sin(y)*rz[0]+Math.cos(y)*rz[2]];
    const rx=[ry[0],Math.cos(x)*ry[1]-Math.sin(x)*ry[2],Math.sin(x)*ry[1]+Math.cos(x)*ry[2]];
    return [-rx[0],-rx[1],rx[2]];
  }
  function rotate([x,y,z,w],[a,b,c]) {
    const t=[2*(y*c-z*b),2*(z*a-x*c),2*(x*b-y*a)];
    return [a+w*t[0]+y*t[2]-z*t[1],b+w*t[1]+z*t[0]-x*t[2],c+w*t[2]+x*t[1]-y*t[0]];
  }
  for(const angles of [[0,0,0],[1024,0,0],[0,1024,0],[0,0,1024],[512,1024,0],[424,881,-346],[-173,293,1181],[4511,-7982,8653]]) {
    const q=psxQuaternion(angles);
    assert.ok(Math.abs(q.reduce((n,v)=>n+v*v,0)-1)<1e-12);
    for(const vector of [[1,0,0],[0,1,0],[0,0,1],[.2,-.7,1.3]]) {
      const expected=reference(angles,vector),actual=rotate(q,vector);
      actual.forEach((value,i)=>assert.ok(Math.abs(value-expected[i])<1e-12,JSON.stringify({angles,vector,actual,expected})));
    }
  }
  const up=rotate(psxQuaternion([512,1024,0]),[0,1,0]);
  assert.ok(Math.abs(up[0])<1e-12);assert.ok(Math.abs(up[1]-Math.SQRT1_2)<1e-12);assert.ok(Math.abs(up[2]+Math.SQRT1_2)<1e-12);
});

function fixture() {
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

function isoFixture(emd,emw,raw=false) {
  const logical=Buffer.alloc(26*2048);
  function record(name,extent,size,directory){const bytes=Buffer.from(name,'latin1'),len=(33+bytes.length+1)&~1,b=Buffer.alloc(len);b[0]=len;b.writeUInt32LE(extent,2);b.writeUInt32LE(size,10);b[25]=directory?2:0;b[32]=bytes.length;bytes.copy(b,33);return b;}
  function dir(sector,parent,children){Buffer.concat([record(String.fromCharCode(0),sector,2048,true),record(String.fromCharCode(1),parent,2048,true),...children]).copy(logical,sector*2048);}
  logical[16*2048]=1;logical.write('CD001',16*2048+1);logical[16*2048+6]=1;record(String.fromCharCode(0),20,2048,true).copy(logical,16*2048+156);
  dir(20,20,[record('PSX',21,2048,true)]);dir(21,20,[record('ENEMY',22,2048,true),record('PLAYERS',23,2048,true)]);dir(22,21,[record('CHAR10.EMD;1',24,emd.length,false)]);dir(23,21,[record('W03.EMW;1',25,emw.length,false)]);emd.copy(logical,24*2048);emw.copy(logical,25*2048);
  if(!raw)return logical;const output=Buffer.alloc(26*2352);for(let i=0;i<26;i++)logical.copy(output,i*2352+24,i*2048,(i+1)*2048);return output;
}

function embeddedFixture() {
  const f=fixture(),emr=f.emd.readUInt32LE(f.emd.length-16),frameOffset=f.emd.readUInt16LE(emr+2),extra=frameOffset-8;
  const emw=Buffer.alloc(f.emw.length+extra);
  f.emw.copy(emw,0,0,8);f.emd.copy(emw,8,emr+8,emr+frameOffset);f.emw.copy(emw,frameOffset,8);
  emw.writeUInt16LE(f.emd.readUInt16LE(emr),0);emw.writeUInt16LE(frameOffset,2);
  emw.writeUInt32LE(f.we+extra,emw.length-8);emw.writeUInt32LE(f.wt+extra,emw.length-4);
  return {...f,emw,we:f.we+extra,wt:f.wt+extra,poly:f.poly+extra};
}

test('native headers retain clip indices, source timing words and source pose offsets',()=>{
  const f=fixture(),character=parseCharacterEmd(f.emd),emw=parseEmw(f.emw,character);
  assert.equal(character.jointCount,15);assert.equal(emw.clips.length,15);assert.deepEqual(emw.clips[4],{index:4,frames:[],speed:[]});assert.equal(emw.clips[5].index,5);assert.deepEqual(emw.clips[6].speed,[1,2]);assert.equal(emw.poses.get(1).offset[0],9);
});
test('EMD and EMW payloads end at their stored five-word and two-word footers',()=>{
  const f=fixture(),c=parseCharacterEmd(f.emd),w=parseEmw(f.emw,c);
  assert.equal(c.footerOffset,f.emd.length-20);assert.equal(c.texture.pixels.at(-1),31);
  assert.equal(w.footerOffset,f.emw.length-8);assert.deepEqual(w.objects[0].polygons[0].indices,[0,1,2]);
  const oversized=Buffer.from(f.emd);oversized.writeUInt32LE(oversized.readUInt32LE(c.timOffset+8)+4,c.timOffset+8);
  assert.throws(()=>parseCharacterEmd(oversized),/TIM image block: out of bounds/);
  const oversizedPrimitive=Buffer.from(f.emw);oversizedPrimitive[f.poly+1]++;
  assert.throws(()=>parseEmw(oversizedPrimitive,c),/TMD primitive payload: out of bounds/);
});
test('embedded EMW skeleton is validated while matching character rig remains authoritative',()=>{
  const f=embeddedFixture(),c=parseCharacterEmd(f.emd),w=parseEmw(f.emw,c);
  assert.equal(w.frameOffset,172);assert.equal(w.embeddedSkeleton.positionsMatchCharacter,true);
  assert.deepEqual(w.embeddedSkeleton.parents,c.parents);assert.deepEqual(w.clips[6].speed,[1,2]);
  assert.deepEqual(w.poses.get(1).angles[14],[0,0,1024]);
  const changedOffsets=Buffer.from(f.emw);changedOffsets.writeInt16LE(33,8+6);
  const different=parseEmw(changedOffsets,c),out=exportEmw(f.base,c,different,weaponIdentity('W03.EMW'));
  assert.equal(out.manifest.embeddedSkeleton.positionsMatchCharacter,false);
  assert.equal(out.manifest.skeletonBinding,'source-character-rig');
  assert.deepEqual(readGlb(out.characterGlb).json.nodes[3].translation,readGlb(f.base).json.nodes[3].translation);
  const bad=Buffer.from(f.emw);bad.writeUInt16LE(0xffff,0);assert.throws(()=>parseEmw(bad,c),/EMW joint table: out of bounds/);
  const disconnected=Buffer.from(f.emw);disconnected.writeUInt16LE(13,w.jointOffset);assert.throws(()=>parseEmw(disconnected,c),/Disconnected EMW skeleton/);
  const otherTopology=Buffer.from(f.emw);otherTopology.writeUInt16LE(13,w.jointOffset);otherTopology.set([1,...Array.from({length:12},(_,i)=>i+3)],w.jointOffset+60);
  otherTopology.writeUInt16LE(1,w.jointOffset+4);otherTopology.writeUInt16LE(73,w.jointOffset+6);otherTopology[w.jointOffset+73]=2;
  assert.throws(()=>parseEmw(otherTopology,c),/topology does not match/);
});
test('community names are scoped to bank type and file prefix',()=>{
  assert.equal(communityAction(3,14),'Reload');assert.equal(communityAction(7,14),null);assert.equal(communityAction(1,7),'FireUp');assert.equal(communityAction(5,14),'Fire');assert.equal(communityAction(8,6),null);assert.equal(weaponIdentity('PSX/PLAYERS/W23.EMW').characterId,'CHAR12');assert.throws(()=>weaponIdentity('W43.EMW'),/Unsupported character/);
});
test('armed export replaces the native hand, retains compatible skeleton, and emits exact bank channels',()=>{
  const f=fixture(),c=parseCharacterEmd(f.emd),emw=parseEmw(f.emw,c),out=exportEmw(f.base,c,emw,weaponIdentity('W03.EMW')),armed=readGlb(out.characterGlb),weapon=readGlb(out.weaponGlb);
  assert.equal(armed.json.animations.length,14);assert.equal(out.manifest.removedHandTriangles,1);assert.equal(out.manifest.sourceTimingApplied,false);assert.equal(out.manifest.rotationOrder,'RxRyRz');assert.equal(armed.json.animations[4].extras.index,5);
  assert.deepEqual(readAccessor(armed,armed.json.meshes[0].primitives[0].indices),[0,1,2]);
  const gun=armed.json.nodes.findIndex(n=>n.name==='W03_NativeWeapon');assert.ok(armed.json.nodes[16].children.includes(gun));
  const fire=armed.json.animations.find(a=>a.extras.index===6);assert.equal(fire.channels.length,16);assert.deepEqual(fire.extras.sourceFrameSpeed,[1,2]);assert.equal(fire.extras.psxRootOffsets[1][0],9);
  const r=readAccessor(armed,fire.samplers[14].output);assert.ok(Math.abs(r[6]-Math.SQRT1_2)<1e-6);assert.ok(Math.abs(r[7]-Math.SQRT1_2)<1e-6);
  assert.equal(weapon.json.extras.attachmentBone,14);const p=readAccessor(weapon,weapon.json.meshes[0].primitives[0].attributes.POSITION);assert.ok(Math.abs(p[3]+.03)<1e-6);assert.ok(Math.abs(p[7]+.04)<1e-6);
});
test('native root pose height replaces absolute source height without changing bind or horizontal movement',()=>{
  const f=fixture(),emr=f.emd.readUInt32LE(f.emd.length-16),stride=f.emw.readUInt16LE(6);
  f.emd.writeInt16LE(-1807,emr+10);
  f.emw.writeInt16LE(-1807,10);f.emw.writeInt16LE(-1634,10+stride);
  f.emw.writeInt16LE(2000,8+stride+6);f.emw.writeInt16LE(-900,8+stride+8);
  f.emw.writeInt16LE(-1500,8+stride+10);
  const source=readGlb(f.base);source.json.nodes[2].translation=[.25,.75,-.125];
  const base=new GlbWriter(source).finish(),c=parseCharacterEmd(f.emd),w=parseEmw(f.emw,c);
  const out=exportEmw(base,c,w,weaponIdentity('W03.EMW')),glb=readGlb(out.characterGlb);
  const fire=glb.json.animations.find(a=>a.extras.index===6),translations=fire.channels.filter(c=>c.target.path==='translation');
  assert.equal(translations.length,1);assert.equal(translations[0].target.node,2);
  const positions=readAccessor(glb,fire.samplers[translations[0].sampler].output),expected=[.25,.75,-.125,.25,.577,-.125];
  positions.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<1e-6));
  assert.deepEqual(glb.json.skins,source.json.skins);
  for(let i=2;i<17;i++)assert.deepEqual(glb.json.nodes[i].translation,source.json.nodes[i].translation);
  assert.deepEqual(fire.extras.psxMovement[1],[2000,-900,-1500]);
  assert.equal(out.manifest.rootPoseHeightApplied,true);assert.equal(out.manifest.rootMotionApplied,false);
  assert.equal(fire.extras.rootPoseHeightApplied,true);assert.equal(fire.extras.rootMotionApplied,false);
  const hold=glb.json.animations.find(a=>a.extras.index===7),holdChannel=hold.channels.find(c=>c.target.path==='translation');
  const repeated=readAccessor(glb,hold.samplers[holdChannel.sampler].output);
  assert.deepEqual(repeated.slice(0,3),repeated.slice(3,6));
});
test('rejects invalid offsets, out-of-range pose references, wrong rig, unsupported primitives and truncation',()=>{
  const f=fixture(),c=parseCharacterEmd(f.emd);
  const cases=[b=>b.writeUInt32LE(4,b.length-8),b=>b.writeUInt32LE(0xffff,f.we+60),b=>b.writeUInt16LE(14,4),b=>{b[f.poly+3]=0x20;}];
  for(const mutate of cases){const b=Buffer.from(f.emw);mutate(b);assert.throws(()=>parseEmw(b,c));}
  assert.throws(()=>parseEmw(f.emw.subarray(0,f.emw.length-5),c));assert.throws(()=>parseCharacterEmd(f.emd.subarray(0,100)));assert.throws(()=>readGlb(f.base.subarray(0,f.base.length-1)));
  const emw=parseEmw(f.emw,c);assert.throws(()=>exportEmw(f.base,c,emw,weaponIdentity('W13.EMW')),/provenance/);
  const glb=readGlb(f.base);glb.json.nodes[3].translation[0]*=2;assert.throws(()=>exportEmw(new GlbWriter(glb).finish(),c,emw,weaponIdentity('W03.EMW')),/bind scale/);
});
test('TIM page and CLUT coordinates retain texture origin and reject missing palette ranges',()=>{
  const c=parseCharacterEmd(fixture().emd);assert.deepEqual(textureUv(c.texture,[0,0],0x100),[.5/16,.5/16]);assert.equal(texturePixels(c.texture,0)[0],255);assert.throws(()=>textureUv(c.texture,[20,0],0x100),/outside character TIM/);
  const t={bpp:0,x:64,y:256,width:256,height:1,pixelsPerWord:4,pixels:Array(256).fill(1),clut:{x:16,y:480,width:16,height:1,colors:[0,31,...Array(14).fill(0)]}};
  assert.deepEqual(textureUv(t,[0,0],0x11),[.5/256,.5]);assert.equal(texturePixels(t,(480<<6)|1)[0],255);assert.throws(()=>texturePixels(t,0),/outside character TIM/);
});
test('CLI reads both 2048 ISO and raw Mode2 BIN; malformed inputs produce explicit partial-failure manifest',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'re1-native-emw-'));try{
    const f=embeddedFixture(),bases=path.join(root,'bases');await mkdir(bases);await writeFile(path.join(bases,'CHAR10.glb'),f.base);
    for(const raw of [false,true]) {
      const discPath=path.join(root,raw?'source.bin':'source.iso');await writeFile(discPath,isoFixture(f.emd,f.emw,raw));
      const reader=openDisc(discPath);try{assert.equal(reader.entries.length,2);assert.deepEqual(reader.read(reader.entries.find(e=>/EMW/.test(e.path))),f.emw);}finally{reader.close();}
      const out=path.join(root,raw?'raw-out':'iso-out'),run=spawnSync(process.execPath,[fileURLToPath(new URL('../export-emw.mjs',import.meta.url)),'--disc',discPath,'--base-glbs',bases,'--out',out],{encoding:'utf8'});assert.equal(run.status,0,run.stdout+run.stderr);
      const report=JSON.parse(await readFile(path.join(out,'emw-manifest.json'),'utf8'));assert.equal(report.exportedBanks,1);assert.equal(report.failures,0);assert.equal(report.rootPoseHeightApplied,true);assert.equal(report.rootMotionApplied,false);assert.equal(report.models[0].clips[6].action,'Fire');assert.equal(report.models[0].clips[14].action,'Reload');
    }
    await writeFile(path.join(root,'CHAR10.EMD'),f.emd);await writeFile(path.join(root,'W03.EMW'),Buffer.alloc(20));
    const out=path.join(root,'bad'),run=spawnSync(process.execPath,[fileURLToPath(new URL('../export-emw.mjs',import.meta.url)),'--emd',path.join(root,'CHAR10.EMD'),'--emw',path.join(root,'W03.EMW'),'--base-glb',path.join(bases,'CHAR10.glb'),'--out',out],{encoding:'utf8'});assert.equal(run.status,2);const report=JSON.parse(await readFile(path.join(out,'emw-manifest.json'),'utf8'));assert.equal(report.exportedBanks,0);assert.equal(report.errors.length,1);
  }finally{await rm(root,{recursive:true,force:true});}
});
