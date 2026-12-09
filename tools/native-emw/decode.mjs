// Native RE1 PSX EMD/EMW fields. Sources and platform scope: README.md.
// Bounds checks are intentional: a partial bank must never become valid-looking clips.
import {createHash} from 'node:crypto';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw new Error(message); };
export function range(bytes, offset, length, label = 'binary field', limit = bytes.length) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > Math.min(bytes.length, limit))
    fail(`${label}: out of bounds (${offset}+${length}, limit ${limit})`);
}
const u16 = (b, p) => { range(b, p, 2); return b.readUInt16LE(p); };
const i16 = (b, p) => { range(b, p, 2); return b.readInt16LE(p); };
const u32 = (b, p) => { range(b, p, 4); return b.readUInt32LE(p); };

export function weaponIdentity(filename) {
  const name = filename.replace(/\\/g, '/').split('/').pop().replace(/\.emw$/i, '').toUpperCase();
  const match = /^W([0-3])([0-9A-F])$/.exec(name);
  if (!match) fail(`Unsupported character weapon filename ${filename}; expected W0x..W3x`);
  const character = ['Chris', 'Jill', 'Barry', 'Rebecca'][Number(match[1])];
  const suffix = parseInt(match[2], 16);
  const weapons = {0:'movement',1:'knife',2:'handgun',3:'shotgun',4:'revolver',5:'flamethrower',6:'bazooka',7:'rocket_launcher',8:'pc_bonus',11:'radio',15:'special_firearm'};
  return {id:name, character, characterId:`CHAR1${match[1]}`, suffix, weapon:weapons[suffix] || 'unknown'};
}

const COMMON = ['IdleEnter','Idle','WalkForward','Run','InspectKneel'];
const FIREARM = [...COMMON,'AimEnter','Fire','Aim','AimUpEnter','FireUp','AimUp','AimDownEnter','FireDown','AimDown','Reload'];
const KNIFE = [...COMMON,'AimEnter','Fire','FireUp','FireDown','Aim','FireEnter','AimUp','FireUpEnter','AimDown','FireDownEnter'];
const FLAME = [...COMMON,'AimEnter','FireEnter','Aim','AimUpEnter','FireUpEnter','AimUp','AimDownEnter','FireDownEnter','AimDown','Fire','FireUp','FireDown'];
export function communityAction(suffix, index) {
  if (suffix === 0 || suffix === 11) return COMMON[index] ?? null;
  if (suffix === 1) return KNIFE[index] ?? null;
  if (suffix === 5) return FLAME[index] ?? null;
  if ([2,3,4,6,15].includes(suffix)) return FIREARM[index] ?? null;
  if (suffix === 7) return FIREARM.slice(0,14)[index] ?? null;
  return null;
}

function parseSkeleton(b,emrOffset,frameOffset,jointOffset,jointCount,limit,label) {
  const jointEnd=emrOffset+frameOffset;
  range(b,emrOffset+8,jointCount*6,`${label} joint positions`,jointEnd);
  range(b,emrOffset+jointOffset,jointCount*4,`${label} joint table`,jointEnd);
  range(b,jointEnd,0,`${label} skeleton end`,limit);
  const relpos=[], parents=Array(jointCount).fill(-1), children=Array.from({length:jointCount},()=>[]);
  for (let i=0;i<jointCount;i++) {
    relpos.push([0,1,2].map(axis=>i16(b,emrOffset+8+i*6+axis*2)));
    const entry=emrOffset+jointOffset+i*4, count=u16(b,entry), start=emrOffset+jointOffset+u16(b,entry+2);
    range(b,start,count,`${label} children`,jointEnd);
    for (let j=0;j<count;j++) {
      const child=b[start+j];
      if (child>=jointCount || child===i || parents[child]!==-1 || child===0) fail(`Invalid ${label} skeleton child or multiple parents`);
      parents[child]=i; children[i].push(child);
    }
  }
  const seen=new Set();
  function visit(i) { if (seen.has(i)) fail(`Cyclic ${label} skeleton`); seen.add(i); children[i].forEach(visit); }
  visit(0); if(seen.size!==jointCount) fail(`Disconnected ${label} skeleton`);
  return {relpos,parents,children};
}

export function parseCharacterEmd(input) {
  const b = Buffer.from(input), footer=b.length-20;
  // bio-lib GetDataPtr has six logical pointers, but entry 0 is implicit.
  // Only five u32 offsets are stored. TIM pixels may end exactly at this footer.
  range(b, footer, 20, 'EMD footer');
  const emrOffset = u32(b,b.length-16), eddOffset = u32(b,b.length-12), tmdOffset = u32(b,b.length-8), timOffset = u32(b,b.length-4);
  if (!(emrOffset < eddOffset && eddOffset < tmdOffset && tmdOffset < timOffset && timOffset < footer)) fail('Invalid EMD section ordering');
  range(b,emrOffset,8,'EMD skeleton header',eddOffset);
  const jointOffset=u16(b,emrOffset), frameOffset=u16(b,emrOffset+2), jointCount=u16(b,emrOffset+4), frameStride=u16(b,emrOffset+6);
  if (jointCount !== 15) fail(`Unsupported RE1 player skeleton: ${jointCount} joints (expected 15)`);
  if (frameOffset === 8) fail('Character EMD has no skeleton; cannot bind EMW');
  const {relpos,parents,children}=parseSkeleton(b,emrOffset,frameOffset,jointOffset,jointCount,eddOffset,'EMD');
  return {sha256:sha256(b),jointCount,relpos,parents,children,frameStride,emrOffset,eddOffset,tmdOffset,timOffset,footerOffset:footer,texture:parseTim(b,timOffset,footer)};
}

export function parseEmw(input, character) {
  // EMR offset 0 is implicit; only EDD and TMD offsets are stored at EOF.
  const b=Buffer.from(input), footer=b.length-8;
  range(b,footer,8,'EMW footer');
  const eddOffset=u32(b,b.length-8), tmdOffset=u32(b,b.length-4);
  if (!(8<=eddOffset && eddOffset<tmdOffset && tmdOffset<footer)) fail('Invalid EMW section ordering');
  const jointOffset=u16(b,0), frameOffset=u16(b,2), jointCount=u16(b,4), frameStride=u16(b,6);
  if (jointCount!==character.jointCount) fail(`EMW joint count ${jointCount} does not match character ${character.jointCount}`);
  if (frameStride<12+jointCount*6 || frameStride>4096) fail('Invalid EMW pose stride');
  let embeddedSkeleton=null;
  if (frameOffset!==8) {
    embeddedSkeleton=parseSkeleton(b,0,frameOffset,jointOffset,jointCount,eddOffset,'EMW');
    if(embeddedSkeleton.parents.some((p,i)=>p!==character.parents[i])) fail('EMW embedded skeleton topology does not match character');
    embeddedSkeleton.positionsMatchCharacter=embeddedSkeleton.relpos.every((p,i)=>p.every((v,a)=>v===character.relpos[i][a]));
  }
  // When pFrames==8 there is no joint table; pJoint is unused, as in OpenEMR.
  range(b,frameOffset,frameStride,'EMW first pose',eddOffset);
  const headerLength=u16(b,eddOffset+2);
  if (headerLength<4 || headerLength%4 || headerLength>4096) fail('Invalid EMW EDD header size');
  range(b,eddOffset,headerLength,'EMW EDD headers',tmdOffset);
  const clips=[], poses=new Map();
  for(let index=0;index<headerLength/4;index++) {
    const entry=eddOffset+index*4,count=u16(b,entry), relative=u16(b,entry+2);
    if(relative<headerLength) fail(`EMW clip ${index} frame list overlaps headers`);
    range(b,eddOffset+relative,count*4,`EMW clip ${index} frame references`,tmdOffset);
    const frames=[], speed=[];
    for(let frame=0;frame<count;frame++) {
      const ref=u32(b,eddOffset+relative+frame*4), poseIndex=ref&0xffff;
      frames.push(poseIndex);speed.push(ref>>>16);
      if(!poses.has(poseIndex)) {
        const p=Math.ceil((frameOffset+poseIndex*frameStride)/4)*4;
        range(b,p,frameStride,`EMW clip ${index} pose ${poseIndex}`,eddOffset);
        poses.set(poseIndex,{index:poseIndex,offset:[0,1,2].map(a=>i16(b,p+a*2)),movement:[0,1,2].map(a=>i16(b,p+6+a*2)),angles:Array.from({length:jointCount},(_,joint)=>[0,1,2].map(a=>i16(b,p+12+joint*6+a*2)))});
      }
    }
    // Keep empty headers at their native index; callers may skip emitting a zero-key glTF animation.
    clips.push({index,frames,speed});
  }
  return {sha256:sha256(b),jointCount,jointOffset,frameStride,frameOffset,eddOffset,tmdOffset,footerOffset:footer,embeddedSkeleton,clips,poses,objects:parseTmd(b,tmdOffset,footer)};
}

export function parseTmd(b,offset,limit=b.length) {
  range(b,offset,12,'TMD header',limit);
  // RE1 model header's first word can be its section length rather than Sony magic 0x41.
  const flags=u32(b,offset+4),count=u32(b,offset+8),table=offset+12;
  if(flags!==0) fail('Unsupported absolute-address TMD');
  if(!count || count>256) fail('Invalid TMD object count');
  range(b,table,count*28,'TMD object table',limit);
  const objects=[];
  for(let index=0;index<count;index++) {
    const p=table+index*28,verticesOffset=table+u32(b,p),vertexCount=u32(b,p+4),primitiveOffset=table+u32(b,p+16),primitiveCount=u32(b,p+20);
    if(vertexCount>65535 || primitiveCount>65535) fail('Excessive TMD geometry count');
    range(b,verticesOffset,vertexCount*8,'TMD vertices',limit);
    const vertices=Array.from({length:vertexCount},(_,i)=>[0,1,2].map(a=>i16(b,verticesOffset+i*8+a*2)));
    const polygons=[];let cursor=primitiveOffset;
    for(let primitive=0;primitive<primitiveCount;primitive++) {
      range(b,cursor,4,'TMD primitive header',limit);
      const length=(b[cursor+1]+1)*4,mode=b[cursor+3],gouraud=!!(mode&0x10),quad=!!(mode&8),n=quad?4:3;
      range(b,cursor,length,'TMD primitive payload',limit);
      if((mode&0xe0)!==0x20 || !(mode&4) || (mode&1) || (b[cursor+2]&1)) fail(`Unsupported TMD primitive mode/flags ${mode.toString(16)}/${b[cursor+2].toString(16)}`);
      const expected=4+n*4+(gouraud?n*4:(quad?12:8));
      if(length!==expected) fail(`Unexpected TMD primitive size ${length}, expected ${expected}`);
      const vertexStart=cursor+4+n*4;
      const indices=Array.from({length:n},(_,v)=>u16(b,gouraud?vertexStart+v*4+2:vertexStart+2+v*2));
      if(indices.some(v=>v>=vertexCount)) fail('TMD vertex index outside object');
      polygons.push({indices,uv:Array.from({length:n},(_,v)=>[b[cursor+4+v*4],b[cursor+5+v*4]]),clut:u16(b,cursor+6),page:u16(b,cursor+10),mode});
      cursor+=length;
    }
    objects.push({index,vertices,polygons});
  }
  return objects;
}

export function parseTim(b,offset,limit=b.length) {
  range(b,offset,8,'TIM header',limit);
  if(u32(b,offset)!==0x10) fail('Missing character TIM texture');
  const flags=u32(b,offset+4),bpp=flags&7,hasClut=!!(flags&8);let cursor=offset+8,clut=null;
  if(bpp>2 || (bpp<2 && !hasClut)) fail('Unsupported character TIM pixel mode');
  if(hasClut) {
    range(b,cursor,12,'TIM CLUT header',limit);
    const size=u32(b,cursor),x=u16(b,cursor+4),y=u16(b,cursor+6),width=u16(b,cursor+8),height=u16(b,cursor+10);
    if(size<12+width*height*2 || !width || !height) fail('Invalid TIM CLUT size');
    range(b,cursor,size,'TIM CLUT block',limit);
    clut={x,y,width,height,colors:Array.from({length:width*height},(_,i)=>u16(b,cursor+12+i*2))};cursor+=size;
  }
  range(b,cursor,12,'TIM pixels header',limit);
  const size=u32(b,cursor),x=u16(b,cursor+4),y=u16(b,cursor+6),wordWidth=u16(b,cursor+8),height=u16(b,cursor+10);
  if(!wordWidth || !height || size<12+wordWidth*height*2) fail('Invalid TIM pixel size');
  range(b,cursor,size,'TIM image block',limit);
  const pixelsPerWord=bpp===0?4:bpp===1?2:1,width=wordWidth*pixelsPerWord;
  if(width*height>16*1024*1024) fail('Excessive TIM dimensions');
  const pixels=Array.from({length:width*height},(_,i)=>{
    if(bpp===0)return (b[cursor+12+(i>>1)]>>((i&1)*4))&15;
    if(bpp===1)return b[cursor+12+i];
    return u16(b,cursor+12+i*2);
  });
  return {bpp,x,y,width,height,pixelsPerWord,pixels,clut};
}

export function texturePixels(texture,clutId) {
  const rgba=Buffer.alloc(texture.width*texture.height*4);let paletteStart=0;
  if(texture.bpp<2) {
    const cx=(clutId&63)*16-texture.clut.x,cy=(clutId>>>6)-texture.clut.y;
    const colors=texture.bpp===0?16:256;
    if(cx<0 || cy<0 || cy>=texture.clut.height || cx+colors>texture.clut.width) fail(`Weapon CLUT ${clutId} is outside character TIM`);
    paletteStart=cy*texture.clut.width+cx;
  }
  for(let i=0;i<texture.pixels.length;i++) {
    const c=texture.bpp===2?texture.pixels[i]:texture.clut.colors[paletteStart+texture.pixels[i]];
    rgba[i*4]=Math.round((c&31)*255/31);rgba[i*4+1]=Math.round(((c>>>5)&31)*255/31);rgba[i*4+2]=Math.round(((c>>>10)&31)*255/31);rgba[i*4+3]=c===0?0:255;
  }
  return rgba;
}

export function textureUv(texture,[u,v],page) {
  const depth=(page>>>7)&3;
  if(depth!==texture.bpp) fail(`Weapon texture page depth ${depth} differs from character TIM ${texture.bpp}`);
  const x=((page&15)*64-texture.x)*texture.pixelsPerWord+u,y=((page>>>4)&1)*256-texture.y+v;
  if(x<0 || x>=texture.width || y<0 || y>=texture.height) fail(`Weapon UV (${x},${y}) is outside character TIM ${texture.width}x${texture.height}`);
  return [(x+0.5)/texture.width,(y+0.5)/texture.height];
}

export function psxQuaternion(angles) {
  // Native RotMatrix composes Rx * Ry * Rz (column-vector convention).
  // PSn00bSDK libpsn00b/include/psxgte.h documents the full matrix;
  // bio-lib Common/bio_model.cpp::DrawFrame uses the same native order.
  // Conjugate by the character export basis diag(-1,-1,+1): negate X/Y.
  // The browser exporter's old Rz * Ry * Rx only agrees on single-axis poses.
  const [x,y,z]=[-angles[0]*Math.PI/4096,-angles[1]*Math.PI/4096,angles[2]*Math.PI/4096];
  const sx=Math.sin(x),cx=Math.cos(x),sy=Math.sin(y),cy=Math.cos(y),sz=Math.sin(z),cz=Math.cos(z);
  return [sx*cy*cz+cx*sy*sz,cx*sy*cz-sx*cy*sz,cx*cy*sz+sx*sy*cz,cx*cy*cz-sx*sy*sz];
}
