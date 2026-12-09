import {deflateSync} from 'node:zlib';
import {range,sha256,communityAction,texturePixels,textureUv,psxQuaternion} from './decode.mjs';

const DIM={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16};
const COMPONENT={5121:[1,'readUInt8'],5123:[2,'readUInt16LE'],5125:[4,'readUInt32LE'],5126:[4,'readFloatLE']};
const assert=(ok,message)=>{if(!ok)throw new Error(message);};

export function readGlb(input) {
  const b=Buffer.from(input);range(b,0,20,'GLB header');
  assert(b.readUInt32LE(0)===0x46546c67 && b.readUInt32LE(4)===2,'Expected glTF 2 GLB');
  assert(b.readUInt32LE(8)===b.length,'Truncated or overlong GLB');
  let json=null,bin=null;
  for(let cursor=12;cursor<b.length;) {
    range(b,cursor,8,'GLB chunk header');const length=b.readUInt32LE(cursor),type=b.readUInt32LE(cursor+4);cursor+=8;
    range(b,cursor,length,'GLB chunk');assert(length%4===0,'Unaligned GLB chunk');
    if(type===0x4e4f534a){assert(!json,'Multiple GLB JSON chunks');json=JSON.parse(b.subarray(cursor,cursor+length).toString('utf8'));}
    else if(type===0x004e4942){assert(!bin,'Multiple GLB BIN chunks');bin=b.subarray(cursor,cursor+length);}
    else throw new Error('Unsupported GLB chunk');
    cursor+=length;
  }
  assert(json && bin,'GLB needs JSON and embedded BIN');
  assert(json.buffers?.length===1 && !json.buffers[0].uri && json.buffers[0].byteLength<=bin.length,'Expected one embedded GLB buffer');
  assert(!(json.images||[]).some(x=>x.uri),'External GLB images are unsupported');
  return {json,bin};
}

export class GlbWriter {
  constructor(base=null) {
    this.json=base?structuredClone(base.json):{asset:{version:'2.0',generator:'RE1 native EMW exporter'},buffers:[],bufferViews:[],accessors:[],nodes:[],meshes:[],materials:[],images:[],textures:[],samplers:[]};
    this.parts=base?[Buffer.from(base.bin)]:[];this.length=base?base.bin.length:0;
  }
  view(input,target) {
    const bytes=Buffer.from(input.buffer||input,input.byteOffset||0,input.byteLength);
    const padding=(4-this.length%4)%4;if(padding){this.parts.push(Buffer.alloc(padding));this.length+=padding;}
    const result={buffer:0,byteOffset:this.length,byteLength:bytes.length};if(target)result.target=target;
    this.parts.push(bytes);this.length+=bytes.length;return this.json.bufferViews.push(result)-1;
  }
  accessor(input,type,target,bounds=false) {
    const componentType=input instanceof Float32Array?5126:input instanceof Uint8Array?5121:input instanceof Uint16Array?5123:input instanceof Uint32Array?5125:null;
    assert(componentType && DIM[type] && input.length%DIM[type]===0 && input.length>0,'Invalid new GLB accessor');
    const a={bufferView:this.view(input,target),componentType,count:input.length/DIM[type],type};
    if(bounds){a.min=Array(DIM[type]).fill(Infinity);a.max=Array(DIM[type]).fill(-Infinity);for(let i=0;i<input.length;i++){assert(Number.isFinite(input[i]),'Nonfinite output value');const c=i%DIM[type];a.min[c]=Math.min(a.min[c],input[i]);a.max[c]=Math.max(a.max[c],input[i]);}}
    return this.json.accessors.push(a)-1;
  }
  finish() {
    const pad=(4-this.length%4)%4;if(pad){this.parts.push(Buffer.alloc(pad));this.length+=pad;}
    this.json.buffers=[{byteLength:this.length}];
    const raw=Buffer.from(JSON.stringify(this.json)),jpad=Buffer.alloc((4-raw.length%4)%4,0x20),json=Buffer.concat([raw,jpad]),bin=Buffer.concat(this.parts);
    const h=Buffer.alloc(20),bh=Buffer.alloc(8);h.writeUInt32LE(0x46546c67,0);h.writeUInt32LE(2,4);h.writeUInt32LE(28+json.length+bin.length,8);h.writeUInt32LE(json.length,12);h.writeUInt32LE(0x4e4f534a,16);bh.writeUInt32LE(bin.length,0);bh.writeUInt32LE(0x004e4942,4);
    return Buffer.concat([h,json,bh,bin]);
  }
}

export function readAccessor(base,index) {
  const a=base.json.accessors?.[index],v=a&&base.json.bufferViews?.[a.bufferView];
  assert(a && v && !a.sparse && v.buffer===0,'Unsupported or missing source GLB accessor');
  const component=COMPONENT[a.componentType],dim=DIM[a.type];assert(component && dim,'Unsupported source GLB component/type');
  const packed=component[0]*dim,stride=v.byteStride||packed,start=(v.byteOffset||0)+(a.byteOffset||0);
  assert(stride>=packed && Number.isSafeInteger(a.count) && a.count>=0,'Invalid source accessor layout');
  range(base.bin,v.byteOffset||0,v.byteLength,'GLB buffer view');
  range(base.bin,start,a.count?(a.count-1)*stride+packed:0,'GLB accessor',(v.byteOffset||0)+v.byteLength);
  const values=[];for(let i=0;i<a.count;i++)for(let c=0;c<dim;c++)values.push(base.bin[component[1]](start+i*stride+c*component[0]));
  return values;
}

export function rigBinding(base,character,identity) {
  const {json}=base;assert(json.skins?.length===1,'Expected one original character skin');
  assert(json.extras?.source?.replace(/\\/g,'/').toUpperCase().endsWith(`/ENEMY/${identity.characterId}.EMD`),'Character GLB provenance does not match EMW prefix');
  const skin=json.skins[0];assert(skin.joints.length>=character.jointCount,'GLB skin is missing native joints');
  const parents=Array(json.nodes.length).fill(-1);
  json.nodes.forEach((node,p)=>{for(const child of node.children||[]){assert(parents[child]===-1,'GLB node has multiple parents');parents[child]=p;}});
  const joints=skin.joints.slice(0,character.jointCount),factors=[];
  for(let i=0;i<joints.length;i++) {
    const node=json.nodes[joints[i]];
    assert(node?.name===`Bone_${String(i).padStart(2,'0')}`,'GLB native joint order mismatch');
    assert(!node.matrix && !node.rotation && (!node.scale || node.scale.every(x=>x===1)),'GLB skeleton was modified from original rest transforms');
    if(character.parents[i]>=0) {
      assert(parents[joints[i]]===joints[character.parents[i]],'EMD/GLB skeleton parent mismatch');
      const expected=character.relpos[i].map((x,a)=>x*(a===2?1:-1));
      for(let a=0;a<3;a++)if(expected[a]!==0)factors.push((node.translation?.[a]||0)/expected[a]);
    }
  }
  assert(factors.length>0,'Cannot recover source character scale');
  const unitScale=factors.reduce((a,b)=>a+b,0)/factors.length;
  assert(unitScale>0 && factors.every(x=>Math.abs(x-unitScale)<Math.max(1e-8,unitScale*1e-4)),'EMD/GLB nonuniform bind scale');
  for(let i=1;i<joints.length;i++)for(let a=0;a<3;a++)assert(Math.abs((json.nodes[joints[i]].translation?.[a]||0)-character.relpos[i][a]*(a===2?1:-1)*unitScale)<1e-5,'EMD/GLB rest position mismatch');
  return {joints,unitScale};
}

export function appendRootPoseHeight(writer,animation,input,samples,rootNode,character,unitScale) {
  // Native Joint_move replaces root local translation with frame Origin.
  // Preserve the GLB's existing normalization shift by applying only the
  // source Y difference from the CHARACTER rest root, never an additive
  // absolute position or accumulated motion. Actor/world movement stays out.
  const bind=writer.json.nodes[rootNode].translation||[0,0,0];
  const restY=character.relpos[0][1],values=[];
  assert(bind.length===3&&bind.every(Number.isFinite)&&Number.isFinite(restY),'Invalid source root binding');
  for(const pose of samples) {
    const y=bind[1]-unitScale*(pose.offset[1]-restY);
    assert(Number.isFinite(y),'Nonfinite source root pose height');
    values.push(bind[0],y,bind[2]);
  }
  const sampler=animation.samplers.push({input,output:writer.accessor(new Float32Array(values),'VEC3'),interpolation:'LINEAR'})-1;
  animation.channels.push({sampler,target:{node:rootNode,path:'translation'}});
}

export function removeNativeHand(writer,base,joint=14) {
  let removed=0;
  const meshIds=new Set(base.json.nodes.filter(n=>n.skin===0 && n.mesh!==undefined).map(n=>n.mesh));
  for(const meshId of meshIds) {
    const retained=[];
    for(const primitive of writer.json.meshes[meshId].primitives) {
      assert((primitive.mode??4)===4,'Expected original character triangle primitives');
      const joints=readAccessor(base,primitive.attributes.JOINTS_0),weights=readAccessor(base,primitive.attributes.WEIGHTS_0);
      const count=base.json.accessors[primitive.attributes.POSITION].count;
      assert(joints.length===count*4 && weights.length===count*4,'Invalid character skin attributes');
      const indices=primitive.indices===undefined?Array.from({length:count},(_,i)=>i):readAccessor(base,primitive.indices);
      assert(indices.length%3===0,'Incomplete character triangle');
      const kept=[];
      for(let i=0;i<indices.length;i+=3) {
        const triangle=indices.slice(i,i+3);assert(triangle.every(v=>v<count),'Character index outside vertex buffer');
        const hits=triangle.map(v=>{
          let weight=0;for(let c=0;c<4;c++)if(joints[v*4+c]===joint)weight+=weights[v*4+c];return weight;
        });
        if(hits.some(x=>x>1e-6)){assert(hits.every(x=>Math.abs(x-1)<1e-6),'Cannot replace partially blended hand triangles');removed++;}
        else kept.push(...triangle);
      }
      if(kept.length){primitive.indices=writer.accessor(new Uint32Array(kept),'SCALAR',34963);retained.push(primitive);}
    }
    assert(retained.length>0,'Weapon replacement removed the complete character mesh');
    writer.json.meshes[meshId].primitives=retained;
  }
  assert(removed>0,'No native joint14 hand geometry found to replace');return removed;
}

function crc32(bytes) {let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
function png(width,height,rgba) {
  const chunk=(name,data)=>{const type=Buffer.from(name),header=Buffer.alloc(4),crc=Buffer.alloc(4);header.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([header,type,data,crc]);};
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;
  const scan=Buffer.alloc(height*(width*4+1));for(let y=0;y<height;y++)rgba.copy(scan,y*(width*4+1)+1,y*width*4,(y+1)*width*4);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(scan)),chunk('IEND',Buffer.alloc(0))]);
}

export function weaponMesh(writer,emw,character,identity,unitScale) {
  // Native RE1 draws object0 in place of character object14. Do not concatenate extra objects blindly.
  assert(emw.objects.length===1,'Multiple EMW model objects require explicit native selection');
  const object=emw.objects[0],groups=new Map();
  for(const poly of object.polygons){if(!groups.has(poly.clut))groups.set(poly.clut,[]);groups.get(poly.clut).push(poly);}
  assert(groups.size>0,'EMW has no supported native weapon polygons');
  for(const key of ['meshes','materials','images','textures','samplers'])writer.json[key]??=[];
  writer.json.extensionsUsed=[...new Set([...(writer.json.extensionsUsed||[]),'KHR_materials_unlit'])];
  const primitives=[];
  for(const [clut,polys] of groups) {
    const positions=[],uv=[],indices=[];
    for(const poly of polys) {
      const start=positions.length/3;
      for(let i=0;i<poly.indices.length;i++) {
        positions.push(...object.vertices[poly.indices[i]].map((v,a)=>v*(a===2?1:-1)*unitScale));
        uv.push(...textureUv(character.texture,poly.uv[i],poly.page));
      }
      indices.push(start,start+2,start+1);if(poly.indices.length===4)indices.push(start+1,start+2,start+3);
    }
    const image=writer.json.images.push({bufferView:writer.view(png(character.texture.width,character.texture.height,texturePixels(character.texture,clut))),mimeType:'image/png'})-1;
    const sampler=writer.json.samplers.push({magFilter:9728,minFilter:9728,wrapS:33071,wrapT:33071})-1;
    const texture=writer.json.textures.push({source:image,sampler})-1;
    const material=writer.json.materials.push({name:`${identity.id}_native_clut_${clut}`,pbrMetallicRoughness:{baseColorTexture:{index:texture},metallicFactor:0,roughnessFactor:1},doubleSided:true,alphaMode:'MASK',alphaCutoff:0.5,extensions:{KHR_materials_unlit:{}}})-1;
    primitives.push({attributes:{POSITION:writer.accessor(new Float32Array(positions),'VEC3',34962,true),TEXCOORD_0:writer.accessor(new Float32Array(uv),'VEC2',34962)},indices:writer.accessor(new Uint32Array(indices),'SCALAR',34963),material,mode:4});
  }
  return writer.json.meshes.push({name:`${identity.id}_native_weapon`,primitives})-1;
}

export function exportEmw(baseBytes,character,emw,identity,{fps=30}={}) {
  assert(Number.isFinite(fps) && fps>0 && fps<=240,'Preview FPS must be between 0 and 240');
  const base=readGlb(baseBytes),{joints,unitScale}=rigBinding(base,character,identity),writer=new GlbWriter(base);
  const removedHandTriangles=removeNativeHand(writer,base),mesh=weaponMesh(writer,emw,character,identity,unitScale);
  const weaponNode=writer.json.nodes.push({name:`${identity.id}_NativeWeapon`,mesh,extras:{attachmentBone:14,sourceObjectIndex:0,sourceWeapon:`PSX/PLAYERS/${identity.id}.EMW`}})-1;
  writer.json.nodes[joints[14]].children??=[];writer.json.nodes[joints[14]].children.push(weaponNode);
  writer.json.animations=[];const catalog=[];
  for(const clip of emw.clips) {
    const action=communityAction(identity.suffix,clip.index);
    const record={index:clip.index,action,classification:'community-source-awaiting-visual-review',frames:clip.frames.length,sourceFrameIndices:clip.frames,sourceFrameSpeed:clip.speed};catalog.push(record);
    if(!clip.frames.length){record.status='empty-native-header';continue;}
    const poses=clip.frames.map(i=>emw.poses.get(i)),samples=poses.length===1?[poses[0],poses[0]]:poses;
    const times=Float32Array.from(samples,(_,i)=>i/fps),input=writer.accessor(times,'SCALAR',undefined,true);
    const animation={name:`Clip_${String(clip.index).padStart(3,'0')}_${action||'Unknown'}`,samplers:[],channels:[],extras:{...record,sourceWeapon:`PSX/PLAYERS/${identity.id}.EMW`,characterId:identity.characterId,psxRootOffsets:poses.map(p=>p.offset),psxMovement:poses.map(p=>p.movement),rootPoseHeightApplied:true,rootMotionApplied:false,rotationOrder:'RxRyRz',timingMode:'uniform-preview-fps',previewFps:fps,sourceTimingApplied:false}};
    for(let bone=0;bone<emw.jointCount;bone++) {
      let previous=null;const values=[];
      for(const pose of samples){const q=psxQuaternion(pose.angles[bone]);if(previous&&q.reduce((v,x,i)=>v+x*previous[i],0)<0)q.forEach((x,i)=>q[i]=-x);values.push(...q);previous=q;}
      const sampler=animation.samplers.push({input,output:writer.accessor(new Float32Array(values),'VEC4'),interpolation:'LINEAR'})-1;
      animation.channels.push({sampler,target:{node:joints[bone],path:'rotation'}});
    }
    appendRootPoseHeight(writer,animation,input,samples,joints[0],character,unitScale);
    writer.json.animations.push(animation);record.name=animation.name;record.status='exported';
  }
  assert(writer.json.animations.length>0,'EMW bank contains no nonempty clips');
  const provenance={format:'RE1 native EMW export v1',sourceWeapon:`PSX/PLAYERS/${identity.id}.EMW`,sourceCharacter:`PSX/ENEMY/${identity.characterId}.EMD`,sourceEmwSha256:emw.sha256,sourceEmdSha256:character.sha256,baseGlbSha256:sha256(baseBytes),attachmentBone:14,unitScale,sourceRootRestPosition:character.relpos[0],sourceRootBindTranslation:writer.json.nodes[joints[0]].translation||[0,0,0],removedHandTriangles,skeletonBinding:'source-character-rig',emwFrameOffset:emw.frameOffset,emwJointOffset:emw.jointOffset,embeddedSkeleton:emw.embeddedSkeleton,rotationOrder:'RxRyRz',rootPoseHeightApplied:true,rootMotionApplied:false,sourceTimingApplied:false,previewFps:fps,visualReview:'pending'};
  writer.json.extras={...writer.json.extras,...provenance};
  const native=new GlbWriter(),nativeMesh=weaponMesh(native,emw,character,identity,unitScale);
  native.json.nodes=[{name:`${identity.id}_NativeWeapon`,mesh:nativeMesh}];native.json.scenes=[{nodes:[0]}];native.json.scene=0;native.json.extras={...provenance,usage:'Attach at original Bone_14 with identity local transform; replace original joint14 body geometry'};
  return {characterGlb:writer.finish(),weaponGlb:native.finish(),manifest:{...provenance,...identity,clipCount:emw.clips.length,exportedClipCount:writer.json.animations.length,uniquePoseCount:emw.poses.size,clips:catalog}};
}
