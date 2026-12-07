import {createHash} from 'node:crypto';

export const hash = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
const check=(ok,msg)=>{if(!ok)throw new Error(msg)};
const finite=v=>v.every(Number.isFinite);
const dist=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
const rounded=n=>Number.isFinite(n)?Number(n.toFixed(5)):null;
export function readGLB(bytes) {
  check(bytes.length>=20 && bytes.readUInt32LE(0)===0x46546c67,'Not a GLB');
  check(bytes.readUInt32LE(4)===2 && bytes.readUInt32LE(8)===bytes.length,'Invalid GLB 2 header or size');
  let json,bin=Buffer.alloc(0),off=12;
  while(off<bytes.length){
    check(off+8<=bytes.length,'Truncated chunk header');
    const n=bytes.readUInt32LE(off),type=bytes.readUInt32LE(off+4);off+=8;
    check(off+n<=bytes.length,'Truncated chunk');
    if(type===0x4e4f534a)json=JSON.parse(bytes.subarray(off,off+n).toString('utf8'));
    if(type===0x004e4942)bin=bytes.subarray(off,off+n);
    off+=n;
  }
  check(json?.asset?.version==='2.0','Missing glTF 2 JSON');
  check(!(json.buffers||[]).some(b=>b.uri&&!b.uri.startsWith('data:'))&&!(json.images||[]).some(b=>b.uri&&!b.uri.startsWith('data:')),'External resource URI: only self-contained GLB supported');
  check((json.buffers||[]).length<=1 && !(json.buffers||[]).some(b=>b.uri),'Only embedded BIN buffer supported');
  if(json.buffers?.length)check(json.buffers[0].byteLength<=bin.length,'Truncated BIN');
  return {json,bin};
}
const formats={5120:[1,'readInt8'],5121:[1,'readUInt8'],5122:[2,'readInt16LE'],5123:[2,'readUInt16LE'],5125:[4,'readUInt32LE'],5126:[4,'readFloatLE']};
const dims={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16};
export function accessor(glb,index){
  const a=glb.json.accessors?.[index];check(a,'Missing accessor '+index);
  const d=dims[a.type],f=formats[a.componentType];check(d&&f&&Number.isSafeInteger(a.count)&&a.count>=0,'Invalid accessor');
  const [size,method]=f;
  check(a.count*d<=20_000_000,'Accessor exceeds safety limit');
  const arr=new Array(a.count*d).fill(0);
  function read(viewIndex,start,count,components,componentType,strided=false){
    const v=glb.json.bufferViews?.[viewIndex],fmt=formats[componentType];
    check(v&&v.buffer===0&&fmt,'Missing buffer view');
    const [s,m]=fmt,base=(v.byteOffset||0)+start,stride=strided?(v.byteStride||s*components):s*components;
    check(Number.isSafeInteger(start)&&start>=0&&stride>=s*components&&base>=0&&(!count||start+(count-1)*stride+s*components<=v.byteLength)&&base+(!count?0:(count-1)*stride+s*components)<=glb.bin.length,'Accessor outside buffer view');
    const out=[];
    for(let i=0;i<count;i++)for(let j=0;j<components;j++)out.push(glb.bin[m](base+i*stride+j*s));
    return out;
  }
  if(a.bufferView!==undefined){
    const values=read(a.bufferView,a.byteOffset||0,a.count,d,a.componentType,true);
    for(let i=0;i<values.length;i++)arr[i]=values[i];
  }
  if(a.sparse){
    const sp=a.sparse;check(Number.isSafeInteger(sp.count)&&sp.count<=a.count&&sp.count>=0&&[5121,5123,5125].includes(sp.indices.componentType),'Invalid sparse accessor');
    const ids=read(sp.indices.bufferView,sp.indices.byteOffset||0,sp.count,1,sp.indices.componentType);
    const vals=read(sp.values.bufferView,sp.values.byteOffset||0,sp.count,d,a.componentType);
    for(let i=0;i<ids.length;i++){check(ids[i]<a.count&&(i===0||ids[i]>ids[i-1]),'Invalid sparse index');for(let j=0;j<d;j++)arr[ids[i]*d+j]=vals[i*d+j];}
  }
  check(finite(arr),'Nonfinite accessor');
  return {values:arr,dim:d,count:a.count,componentType:a.componentType};
}
function parentsOf(nodes){
  const parents=new Array(nodes.length).fill(-1);
  nodes.forEach((n,i)=>(n.children||[]).forEach(j=>{check(nodes[j]&&parents[j]===-1,'Invalid node hierarchy');parents[j]=i}));
  for(let i=0;i<nodes.length;i++){const seen=new Set();for(let j=i;j!==-1;j=parents[j]){check(!seen.has(j),'Cyclic node hierarchy');seen.add(j)}}
  return parents;
}
function quat(a){const n=Math.hypot(...a);check(n>1e-10,'Zero quaternion');return a.map(x=>x/n)}
function qdist(a,b){a=quat(a);b=quat(b);return 2*Math.acos(Math.min(1,Math.abs(a.reduce((s,v,i)=>s+v*b[i],0))))}
function interpolate(a,b,t,rotation){
  if(!rotation)return a.map((v,i)=>v+(b[i]-v)*t);
  a=quat(a);b=quat(b);let dot=a.reduce((s,v,i)=>s+v*b[i],0);
  if(dot<0){dot=-dot;b=b.map(v=>-v)}
  if(dot>0.9995)return quat(a.map((v,i)=>v+(b[i]-v)*t));
  const theta=Math.acos(Math.min(1,dot)),s=Math.sin(theta);
  return a.map((v,i)=>(Math.sin((1-t)*theta)*v+Math.sin(t*theta)*b[i])/s);
}
export function sample(track,t){
  const {times,values,dim,mode,path}=track,rot=path==='rotation',cubic=mode==='CUBICSPLINE';
  const item=(i,part=0)=>values.slice((i*(cubic?3:1)+(cubic?part+1:0))*dim,(i*(cubic?3:1)+(cubic?part+1:0)+1)*dim);
  if(t<=times[0])return rot?quat(item(0)):item(0);
  if(t>=times.at(-1))return rot?quat(item(times.length-1)):item(times.length-1);
  let lo=0,hi=times.length-1;while(hi-lo>1){let mid=(lo+hi)>>1;if(times[mid]<=t)lo=mid;else hi=mid}
  const a=item(lo),b=item(hi),dt=times[hi]-times[lo],u=(t-times[lo])/dt;
  if(mode==='STEP')return rot?quat(a):a;
  if(!cubic)return interpolate(a,b,u,rot);
  const m0=item(lo,1),m1=item(hi,-1),u2=u*u,u3=u2*u;
  const v=a.map((x,i)=>(2*u3-3*u2+1)*x+(u3-2*u2+u)*dt*m0[i]+(-2*u3+3*u2)*b[i]+(u3-u2)*dt*m1[i]);
  return rot?quat(v):v;
}
const labelRules=[
  ['idle',/\b(idle|standby|stance|breath(?:ing)?)\b/i],['walk',/\b(walk|walking)\b/i],['run',/\b(run|running|sprint|dash)\b/i],
  ['jump',/\b(jump|leap|hop)\b/i],['crouch',/\b(crouch|duck|squat)\b/i],
  ['kick',/\b(kick|roundhouse|heelkick)\b/i],['punch',/\b(punch|jab|uppercut|hook)\b/i],
  ['throw',/\b(throw|grapple|grab)\b/i],['block',/\b(block|guard|parry)\b/i],
  ['hit_reaction',/\b(hit reaction|stagger|flinch|damage|hitstun)\b/i],['death',/\b(death|die|dead|knockout)\b/i],
  ['attack',/\b(attack|strike|slash|shoot|bite)\b/i],['turn',/\b(turn|pivot)\b/i]];
function classify(name,metrics){
  const normalized=name.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_./-]+/g,' ').replace(/([a-z])(\d)/gi,'$1 $2');
  const matches=labelRules.filter(([,r])=>r.test(normalized)).map(([x])=>x);
  if(matches.length===1)return {label:matches[0],method:'source_name',review:false};
  if(metrics.movingTracks===0)return {label:'static_pose',method:'motion_rule',review:false};
  return {label:'unknown',method:'unclassified',review:true,candidates:matches};
}
function readTrack(glb,anim,channel){
  const {json}=glb,s=anim.samplers?.[channel.sampler],path=channel.target?.path,node=channel.target?.node;
  check(s&&json.nodes?.[node]&&['translation','rotation','scale','weights'].includes(path),'Invalid/unsupported animation channel');
  const input=accessor(glb,s.input),output=accessor(glb,s.output),mode=s.interpolation||'LINEAR';
  check(input.dim===1&&input.componentType===5126&&output.componentType===5126&&input.count>0&&input.values[0]>=0&&input.values.every((v,i,a)=>!i||v>a[i-1]),'Invalid keyframe timestamps or types');
  check(['LINEAR','STEP','CUBICSPLINE'].includes(mode),'Unsupported interpolation');
  const factor=mode==='CUBICSPLINE'?3:1,dim=output.values.length/(input.count*factor);
  check(Number.isInteger(dim)&&dim>0&&(path==='weights'||dim===(path==='rotation'?4:3)),'Invalid output size');
  const track={node,path,mode,dim,times:input.values,values:output.values};
  if(path==='rotation')for(let i=0;i<input.count;i++)quat(output.values.slice((i*factor+(factor===3?1:0))*4,(i*factor+(factor===3?1:0)+1)*4));
  return track;
}
export function analyzeGLB(glb){
  const {json}=glb,nodes=json.nodes||[],parents=parentsOf(nodes),joints=new Set((json.skins||[]).flatMap(s=>s.joints||[]));
  for(const j of joints)check(nodes[j],'Invalid skin joint');
  const roots=[...joints].filter(j=>!joints.has(parents[j]));
  const rig=hash({nodes:nodes.map((n,i)=>({parent:parents[i],name:n.name||'',matrix:n.matrix||null,t:n.translation||[0,0,0],r:n.rotation||[0,0,0,1],s:n.scale||[1,1,1]})),skins:(json.skins||[]).map(s=>({joints:s.joints,skeleton:s.skeleton??null,bind:s.inverseBindMatrices===undefined?null:accessor(glb,s.inverseBindMatrices).values}))});
  const clips=[],errors=[];
  for(const [index,animation] of (json.animations||[]).entries()){
    try{
      const name=animation.name||'animation_'+index,tracks=(animation.channels||[]).map(c=>readTrack(glb,animation,c)).sort((a,b)=>a.node-b.node||a.path.localeCompare(b.path));
      check(tracks.length>0,'No animation channels');
      check(new Set(tracks.map(t=>t.node+':'+t.path)).size===tracks.length,'Duplicate channel target');
      const duration=Math.max(...tracks.map(t=>t.times.at(-1))),fingerprint=hash({rig,tracks});
      let movingTracks=0,maxRotation=0,maxTranslation=0,maxEndpointRotation=0,maxEndpointTranslation=0,maxEndpointScale=0,maxEndpointWeights=0;const movers=[];
      for(const tr of tracks){
        // Use actual keys plus evenly spaced samples to detect short/overshooting motion.
        const times=[...tr.times,...Array.from({length:33},(_,i)=>duration*i/32)].sort((a,b)=>a-b);
        const start=sample(tr,0),end=sample(tr,duration),metric=tr.path==='rotation'?qdist:dist;
        let extent=0;for(const t of times)extent=Math.max(extent,metric(start,sample(tr,t)));
        const endpoint=metric(start,end);
        if(extent>1e-5)movingTracks++;
        if(tr.path==='rotation'){maxRotation=Math.max(maxRotation,extent);maxEndpointRotation=Math.max(maxEndpointRotation,endpoint)}
        if(tr.path==='translation'){maxTranslation=Math.max(maxTranslation,extent);maxEndpointTranslation=Math.max(maxEndpointTranslation,endpoint)}
        if(tr.path==='scale')maxEndpointScale=Math.max(maxEndpointScale,endpoint);
        if(tr.path==='weights')maxEndpointWeights=Math.max(maxEndpointWeights,endpoint);
        movers.push({node:tr.node,name:nodes[tr.node].name||'node_'+tr.node,path:tr.path,extent:rounded(extent)});
      }
      const root=roots.length===1?roots[0]:null;
      // A unique skin root's LOCAL translation is evidence, not guaranteed world-space root motion.
      const rt=root===null?null:tracks.find(t=>t.node===root&&t.path==='translation');
      const delta=rt?sample(rt,duration).map((v,i)=>rounded(v-sample(rt,0)[i])):null;
      const metrics={movingTracks,rotationRadians:rounded(maxRotation),translationLocalUnits:rounded(maxTranslation),endpointRotationRadians:rounded(maxEndpointRotation),endpointTranslationLocalUnits:rounded(maxEndpointTranslation),endpointScale:rounded(maxEndpointScale),endpointWeights:rounded(maxEndpointWeights),rootJoint:root,rootLocalDelta:delta,loopCandidate:duration>0&&maxEndpointRotation<0.05&&maxEndpointTranslation<1e-4&&maxEndpointScale<1e-4&&maxEndpointWeights<1e-4,topRotationTracks:movers.filter(m=>m.path==='rotation').sort((a,b)=>b.extent-a.extent).slice(0,5),topTranslationTracks:movers.filter(m=>m.path==='translation').sort((a,b)=>b.extent-a.extent).slice(0,5)};
      clips.push({index,name,duration:rounded(duration),channels:tracks.length,fingerprint,metrics,classification:classify(name,metrics)});
    }catch(e){errors.push({index,name:animation.name||null,error:String(e.message||e)})}
  }
  return {rig,meshes:(json.meshes||[]).length,skins:(json.skins||[]).length,joints:joints.size,animationCount:(json.animations||[]).length,clips,errors};
}
