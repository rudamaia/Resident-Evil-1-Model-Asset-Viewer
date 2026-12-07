import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {readGLB,analyzeGLB,sample} from './analysis.mjs';
export function fixture(){
  const chunks=[],views=[],accessors=[];let offset=0;
  function add(values,type,components,componentType=5126){
    let b=Buffer.alloc(values.length*(componentType===5123?2:4));values.forEach((v,i)=>componentType===5123?b.writeUInt16LE(v,i*2):b.writeFloatLE(v,i*4));
    const n=(b.length+3)&~3;if(n!==b.length)b=Buffer.concat([b,Buffer.alloc(n-b.length)]);
    const index=views.length;views.push({buffer:0,byteOffset:offset,byteLength:values.length*(componentType===5123?2:4)});chunks.push(b);offset+=n;
    accessors.push({bufferView:index,componentType,count:values.length/components,type});return accessors.length-1;
  }
  const pos=add([-0.8,-0.5,0,0.8,-0.5,0,0,1,0],'VEC3',3);accessors[pos].min=[-0.8,-0.5,0];accessors[pos].max=[0.8,1,0];
  const joints=add([0,0,0,0,0,0,0,0,0,0,0,0],'VEC4',4,5123),weights=add([1,0,0,0,1,0,0,0,1,0,0,0],'VEC4',4);
  const times=add([0,0.5,1],'SCALAR',1);accessors[times].min=[0];accessors[times].max=[1];
  const rotation=add([0,0,0,1,0,0,Math.SQRT1_2,Math.SQRT1_2,0,0,0,1],'VEC4',4);
  const a={samplers:[{input:times,output:rotation}],channels:[{sampler:0,target:{node:1,path:'rotation'}}]};
  const json={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0,1]}],nodes:[{mesh:0,skin:0},{name:'joint'}],skins:[{joints:[1]}],meshes:[{primitives:[{attributes:{POSITION:pos,JOINTS_0:joints,WEIGHTS_0:weights},material:0}]}],materials:[{doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[0.9,0.3,0.15,1],metallicFactor:0}}],buffers:[{byteLength:offset}],bufferViews:views,accessors,animations:[{name:'roundhouse_kick',...a},{name:'animation_002',...a}]};
  const raw=Buffer.from(JSON.stringify(json));const padded=Buffer.concat([raw,Buffer.alloc((4-raw.length%4)%4,0x20)]),bin=Buffer.concat(chunks);
  const head=Buffer.alloc(20),tail=Buffer.alloc(8);head.writeUInt32LE(0x46546c67,0);head.writeUInt32LE(2,4);head.writeUInt32LE(28+padded.length+bin.length,8);head.writeUInt32LE(padded.length,12);head.writeUInt32LE(0x4e4f534a,16);tail.writeUInt32LE(bin.length,0);tail.writeUInt32LE(0x004e4942,4);
  return Buffer.concat([head,padded,tail,bin]);
}
test('rig, duplicate, classification and loop',()=>{const a=analyzeGLB(readGLB(fixture()));assert.equal(a.skins,1);assert.equal(a.joints,1);assert.equal(a.clips.length,2);assert.equal(a.errors.length,0);assert.equal(a.clips[0].fingerprint,a.clips[1].fingerprint);assert.equal(a.clips[0].classification.label,'kick');assert.equal(a.clips[1].classification.label,'unknown');assert.equal(a.clips[0].metrics.loopCandidate,true);assert.ok(a.clips[0].metrics.rotationRadians>1.5)});
test('linear and STEP sample',()=>{const a={times:[0,1],values:[0,0,0,2,0,0],dim:3,path:'translation',mode:'LINEAR'};assert.deepEqual(sample(a,0.5),[1,0,0]);assert.deepEqual(sample({...a,mode:'STEP'},0.5),[0,0,0]);assert.deepEqual(sample(a,1),[2,0,0])});
test('malformed header rejected',()=>assert.throws(()=>readGLB(Buffer.alloc(20)),/Not a GLB/));
test('CLI catalog and dedup',async()=>{const root=await mkdtemp(join(tmpdir(),'animation-catalog-'));try{
  const source=join(root,'sample.glb'),out=join(root,'catalog');await writeFile(source,fixture());
  const run=spawnSync(process.execPath,['catalog.mjs',source,out,'--game','fixture','--analyze-only'],{encoding:'utf8',cwd:new URL('.',import.meta.url)});assert.equal(run.status,0,run.stderr);
  const c=JSON.parse(await readFile(join(out,'catalog.json'),'utf8'));assert.equal(c.summary.animations,2);assert.equal(c.summary.uniqueAnimations,1);assert.equal(c.summary.duplicates,1);assert.equal(c.assets[0].clips[1].duplicateOf,c.assets[0].clips[0].id);
  }finally{await rm(root,{recursive:true,force:true})}});
test('optional renderer smoke', {skip:process.env.PREVIEW_TEST!=='1'},async()=>{const root=await mkdtemp(join(tmpdir(),'animation-preview-'));try{
  const source=join(root,'sample.glb'),out=join(root,'catalog');await writeFile(source,fixture());
  const run=spawnSync(process.execPath,['catalog.mjs',source,out,'--limit','1','--frames','3','--size','96','--video'],{encoding:'utf8',cwd:new URL('.',import.meta.url),timeout:120000});assert.equal(run.status,0,run.stdout+'\n'+run.stderr);
  const c=JSON.parse(await readFile(join(out,'catalog.json'),'utf8'));assert.equal(c.summary.previewReady,1);const p=c.assets[0].clips[0].preview;
  const png=await readFile(join(out,p.contactSheet));assert.equal(png.readUInt32BE(16),288);assert.equal(png.readUInt32BE(20),192);
  assert.ok((await readFile(join(out,p.video))).length>1000);
  }finally{await rm(root,{recursive:true,force:true})}});
