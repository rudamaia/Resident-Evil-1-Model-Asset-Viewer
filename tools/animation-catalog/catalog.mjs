import fs from 'node:fs/promises';
import {createReadStream,existsSync,statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';
import {readGLB,analyzeGLB,hash} from './analysis.mjs';
const home=path.dirname(fileURLToPath(import.meta.url));
const version='1.0.0';
function parseArgs(args){
  const cfg={frames:6,size:192,fps:12,limit:Infinity,game:'unspecified',video:false,analyzeOnly:false,classifier:null};
  const positional=[];
  for(let i=0;i<args.length;i++){
    const a=args[i];
    if(a==='--video')cfg.video=true;
    else if(a==='--analyze-only')cfg.analyzeOnly=true;
    else if(['--frames','--size','--fps','--limit','--game','--classifier','--browser'].includes(a)){
      if(i+1>=args.length)throw new Error('Missing value for '+a);
      const key=a.slice(2);cfg[key]=['frames','size','fps','limit'].includes(key)?Number(args[++i]):args[++i];
    }else if(a.startsWith('--'))throw new Error('Unknown option '+a);
    else positional.push(a);
  }
  if(positional.length!==2)throw new Error('Usage: node catalog.mjs INPUT_DIR OUTPUT_DIR [--game NAME] [--analyze-only] [--limit N] [--frames 6] [--size 192] [--video] [--fps 12] [--classifier EXECUTABLE] [--browser CHROMIUM_PATH]');
  for(const [k,min,max] of [['frames',2,24],['size',64,512],['fps',1,30],['limit',1,1e7]])if(cfg[k]!==Infinity&&(!Number.isInteger(cfg[k])||cfg[k]<min||cfg[k]>max))throw new Error('Invalid --'+k);
  if(cfg.size%2)throw new Error('--size must be even');
  cfg.input=path.resolve(positional[0]);cfg.output=path.resolve(positional[1]);
  if(cfg.input===cfg.output)throw new Error('Input and output must differ');
  return cfg;
}
async function findGLBs(root,excluded){
  const out=[];
  async function walk(dir){
    if(path.resolve(dir)===excluded)return;
    const entries=await fs.readdir(dir,{withFileTypes:true});
    for(const e of entries.sort((a,b)=>a.name.localeCompare(b.name))){
      const p=path.join(dir,e.name);
      if(e.isDirectory())await walk(p);
      else if(e.isFile()&&e.name.toLowerCase().endsWith('.glb'))out.push(p);
    }
  }
  if((await fs.stat(root)).isFile()){if(!root.toLowerCase().endsWith('.glb'))throw new Error('Input must be a GLB or directory');return [root]}
  await walk(root);return out;
}
const relative=(root,p)=>path.relative(root,p).split(path.sep).join('/');
async function writeAtomic(p,data){const tmp=p+'.tmp';await fs.writeFile(tmp,data);await fs.rename(tmp,p)}
async function startRenderer(files,cfg){
  const {chromium}=await import('playwright');
  const assetMap=new Map(files.map((f,i)=>['/asset/'+i,f]));
  const three=path.join(home,'node_modules','three'), viewer=path.join(home,'preview.html');
  const server=createServer((req,res)=>{
    try{
      const pathname=new URL(req.url,'http://localhost').pathname;let file;
      if(pathname==='/')file=viewer;
      else if(assetMap.has(pathname))file=assetMap.get(pathname);
      else if(pathname.startsWith('/three/')){
        file=path.resolve(three,decodeURIComponent(pathname.slice(7)));
        if(!file.startsWith(three+path.sep))file=null;
      }
      if(!file||!existsSync(file)||!statSync(file).isFile()){res.writeHead(404).end();return}
      const ext=path.extname(file);res.setHeader('Content-Type',ext==='.js'?'text/javascript':ext==='.html'?'text/html':ext==='.glb'?'model/gltf-binary':'application/octet-stream');
      res.setHeader('Cache-Control','no-store');createReadStream(file).on('error',()=>res.destroy()).pipe(res);
    }catch{res.writeHead(400).end()}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  let browser;
  try{
    browser=await chromium.launch({headless:true,...(cfg.browser?{executablePath:cfg.browser}:{})});
    const page=await browser.newPage();page.setDefaultTimeout(60000);
    await page.route('**/*',r=>r.request().url().startsWith('http://127.0.0.1:'+server.address().port+'/')||r.request().url().startsWith('blob:')||r.request().url().startsWith('data:')?r.continue():r.abort());
    await page.goto('http://127.0.0.1:'+server.address().port+'/');
    await page.waitForFunction(()=>!!window.catalogRenderer);
    return {page,async close(){await browser.close();server.close()}};
  }catch(e){await browser?.close();server.close();throw e}
}
async function video(page,clip,cfg,out){
  const n=Math.max(1,Math.ceil(clip.duration*cfg.fps)+1);
  if(n>3600)throw new Error('Video exceeds 3600-frame safety limit');
  const tmp=out+'.tmp.mp4';
  const child=spawn('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','image2pipe','-vcodec','png','-framerate',String(cfg.fps),'-i','pipe:0','-an','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',tmp],{stdio:['pipe','ignore','pipe']});
  let stderr='';child.stderr.on('data',b=>stderr+=b);child.stdin.on('error',()=>{});
  const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(new Error('ffmpeg '+code+': '+stderr.slice(-500))))});
  done.catch(()=>{});
  try{
    for(let i=0;i<n;i++){
      const frame=await page.evaluate(t=>window.catalogRenderer.frame(t),Math.min(clip.duration,i/cfg.fps));
      await new Promise((resolve,reject)=>child.stdin.write(Buffer.from(frame,'base64'),e=>e?reject(e):resolve()));
    }
    child.stdin.end();await done;await fs.rename(tmp,out);
  }catch(e){child.kill();await done.catch(()=>{});await fs.rm(tmp,{force:true});throw e}
}
function classify(executable,record,preview){
  const result=spawnSync(executable,[],{input:JSON.stringify({clip:record,preview_path:preview}),encoding:'utf8',timeout:120000,maxBuffer:1024*1024,shell:false});
  if(result.error||result.status!==0)throw new Error('Classifier failed: '+(result.error?.message||result.stderr?.slice(-300)||result.status));
  const x=JSON.parse(result.stdout);
  if(typeof x.label!=='string'||!x.label.trim()||x.label.length>200||typeof x.review!=='boolean')throw new Error('Classifier must return JSON with nonempty label and boolean review');
  return {label:x.label,review:x.review,method:'external_classifier',...(typeof x.notes==='string'?{notes:x.notes.slice(0,2000)}:{})};
}
async function main(){
  const cfg=parseArgs(process.argv.slice(2)),start=performance.now();
  await fs.mkdir(cfg.output,{recursive:true});const previewDir=path.join(cfg.output,'previews');await fs.mkdir(previewDir,{recursive:true});
  const files=await findGLBs(cfg.input,cfg.output);
  if(!files.length)throw new Error('No GLBs found');
  const root=(await fs.stat(cfg.input)).isFile()?path.dirname(cfg.input):cfg.input;
  const assets=[],all=[],unique=new Map(),failures=[];
  for(const [assetIndex,file] of files.entries()){
    const source=relative(root,file);
    try{
      const bytes=await fs.readFile(file),assetHash=hash(bytes),a=analyzeGLB(readGLB(bytes));
      const asset={source,assetHash,meshes:a.meshes,skins:a.skins,joints:a.joints,animationCount:a.animationCount,rig:a.rig,clips:[],errors:a.errors};
      for(const c of a.clips){
        const entry={...c,source,assetHash,id:hash([assetHash,c.index]),duplicateOf:null};
        if(unique.has(c.fingerprint))entry.duplicateOf=unique.get(c.fingerprint).id;
        else unique.set(c.fingerprint,{...entry,assetIndex});
        asset.clips.push(entry);all.push(entry);
      }
      assets.push(asset);
      for(const e of a.errors)failures.push({source,...e});
    }catch(e){failures.push({source,error:String(e.message||e)});assets.push({source,error:String(e.message||e),clips:[]})}
  }
  const analyzedAt=performance.now(),canon=[...unique.values()];
  // Evenly sample the complete deduplicated set for a bounded benchmark.
  const selected=cfg.limit>=canon.length?canon:Array.from({length:cfg.limit},(_,i)=>canon[Math.floor(i*canon.length/cfg.limit)]);
  const previews=new Map(),labels=new Map();let renderer,current=-1,renderError=null;
  if(!cfg.analyzeOnly&&selected.length){
    try{
      renderer=await startRenderer(files,cfg);
      for(const c of selected){
        const key=hash([version,c.assetHash,c.index,c.fingerprint,cfg.frames,cfg.size,cfg.fps]),png=path.join(previewDir,key+'.png'),mp4=path.join(previewDir,key+'.mp4');
        const record={status:'ready',contactSheet:relative(cfg.output,png),video:null};
        try{
          if(!existsSync(png)||(cfg.video&&!existsSync(mp4))){
            if(current!==c.assetIndex){await renderer.page.evaluate(i=>window.catalogRenderer.load('/asset/'+i),c.assetIndex);current=c.assetIndex}
            await renderer.page.evaluate(a=>window.catalogRenderer.prepare(a.index,a.size,a.frames),{index:c.index,size:cfg.size,frames:cfg.frames});
            if(!existsSync(png)){
              const sheet=await renderer.page.evaluate(n=>window.catalogRenderer.sheet(n),cfg.frames);
              await writeAtomic(png,Buffer.from(sheet,'base64'));
            }
            if(cfg.video&&!existsSync(mp4))await video(renderer.page,c,cfg,mp4);
          }
          if(cfg.video)record.video=relative(cfg.output,mp4);
          if(cfg.classifier&&c.classification.review){
            const labelPath=path.join(previewDir,key+'.label.json');
            try{
              const label=existsSync(labelPath)?JSON.parse(await fs.readFile(labelPath,'utf8')):classify(cfg.classifier,c,png);
              labels.set(c.fingerprint,label);await writeAtomic(labelPath,JSON.stringify(label));
            }catch(e){failures.push({source:c.source,index:c.index,stage:'classification',error:String(e.message||e)})}
          }
        }catch(e){record.status='error';record.error=String(e.message||e);if(!existsSync(png))record.contactSheet=null;failures.push({source:c.source,index:c.index,stage:'preview',error:record.error});current=-1}
        previews.set(c.fingerprint,record);
      }
    }catch(e){renderError=String(e.message||e);failures.push({stage:'renderer',error:renderError})}
    finally{await renderer?.close()}
  }
  for(const c of all){
    c.preview=previews.get(c.fingerprint)||{status:cfg.analyzeOnly?'not_requested':renderError?'renderer_unavailable':'not_selected'};
    if(c.duplicateOf)c.preview={...c.preview,sharedFrom:c.duplicateOf};
    if(c.classification.review&&labels.has(c.fingerprint))c.classification=labels.get(c.fingerprint);
  }
  const summary={files:files.length,animations:all.length,uniqueAnimations:canon.length,duplicates:all.length-canon.length,previewCandidates:selected.length,previewReady:[...previews.values()].filter(x=>x.status==='ready').length,unclassified:all.filter(c=>c.classification.review).length,failures:failures.length,analysisSeconds:+((analyzedAt-start)/1000).toFixed(3),totalSeconds:+((performance.now()-start)/1000).toFixed(3)};
  const catalog={schemaVersion:1,game:cfg.game,renderer:{version,front:'+Z',side:'+X',frames:cfg.frames,size:cfg.size,fps:cfg.fps,video:cfg.video},summary,assets,failures};
  await writeAtomic(path.join(cfg.output,'catalog.json'),JSON.stringify(catalog,null,2)+'\n');
  console.log(JSON.stringify(summary,null,2));
  if(failures.length)process.exitCode=2;
}
main().catch(e=>{console.error(e.message||e);process.exitCode=1});
