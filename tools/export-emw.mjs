#!/usr/bin/env node
import {readFile,readdir,mkdir,writeFile,rename} from 'node:fs/promises';
import path from 'node:path';
import {parseCharacterEmd,parseEmw,weaponIdentity} from './native-emw/decode.mjs';
import {exportEmw} from './native-emw/export.mjs';
import {openDisc} from './native-emw/iso.mjs';

const usage=`Usage:
  node tools/export-emw.mjs --disc /path/game.bin --base-glbs /path/LocalRE1/Source --out /path/emw-export [--weapons W03,W12] [--fps 30]
  node tools/export-emw.mjs --emd CHAR10.EMD --emw W03.EMW --base-glb CHAR10.glb --out /path/emw-export [--fps 30]

Read-only input. Writes new armed character GLBs, joint14-local weapon GLBs and an evidence manifest.
Source speed metadata is retained; --fps controls preview timing, not verified original cadence.`;
function args(values) {
  const result={fps:30};const allowed=new Set(['disc','base-glbs','out','weapons','fps','emd','emw','base-glb']);
  for(let i=0;i<values.length;i++){if(values[i]==='--help'){console.log(usage);process.exit(0);}const key=values[i].replace(/^--/,'');if(!values[i].startsWith('--')||!allowed.has(key)||i+1>=values.length)throw new Error(usage);result[key]=values[++i];}
  if(!result.out)throw new Error(usage);result.fps=Number(result.fps);
  const batch=!!result.disc,pair=!!(result.emd||result.emw||result['base-glb']);
  if(batch===pair || (batch&&!result['base-glbs']) || (pair&&!(result.emd&&result.emw&&result['base-glb'])))throw new Error(usage);
  return result;
}
async function glbs(root) {
  const found=[];async function walk(dir){for(const e of await readdir(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())await walk(p);else if(e.isFile()&&/\.glb$/i.test(e.name))found.push(p);}}await walk(root);return found;
}
async function atomic(filename,bytes){const temp=`${filename}.tmp`;await writeFile(temp,bytes);await rename(temp,filename);}

async function main() {
  const cfg=args(process.argv.slice(2));await mkdir(cfg.out,{recursive:true});let disc=null;
  const results=[],errors=[];
  try {
    let jobs=[];
    if(cfg.disc) {
      disc=openDisc(cfg.disc);const files=await glbs(cfg['base-glbs']);
      const requested=cfg.weapons?new Set(cfg.weapons.split(',').map(x=>x.trim().toUpperCase())):null;
      const weapons=disc.entries.filter(e=>/^PSX\/PLAYERS\/W[0-3][0-9A-F]\.EMW$/i.test(e.path)).filter(e=>!requested||requested.has(weaponIdentity(e.path).id));
      if(requested)for(const id of requested)if(!weapons.some(e=>path.basename(e.path).toUpperCase()===`${id}.EMW`))errors.push({weapon:id,error:'Requested weapon bank is absent from this source disc'});
      for(const weapon of weapons) {
        const identity=weaponIdentity(weapon.path),emd=disc.entries.find(e=>e.path.toUpperCase()===`PSX/ENEMY/${identity.characterId}.EMD`),base=files.filter(f=>path.basename(f).toUpperCase()===`${identity.characterId}.GLB`);
        jobs.push({identity,read:async()=>{if(!emd)throw new Error(`Missing native character EMD ${identity.characterId}`);if(base.length!==1)throw new Error(`Expected one ${identity.characterId}.glb, found ${base.length}`);return{emd:disc.read(emd),emw:disc.read(weapon),base:await readFile(base[0])};}});
      }
    }else jobs=[{identity:weaponIdentity(cfg.emw),read:async()=>({emd:await readFile(cfg.emd),emw:await readFile(cfg.emw),base:await readFile(cfg['base-glb'])})}];
    if(!jobs.length&&!errors.length)throw new Error('No native RE1 weapon banks found');
    for(const job of jobs) {
      try {
        const source=await job.read(),character=parseCharacterEmd(source.emd),emw=parseEmw(source.emw,character),output=exportEmw(source.base,character,emw,job.identity,{fps:cfg.fps});
        const stem=`${job.identity.id}-${job.identity.characterId}`,characterFile=`${stem}-armed.glb`,weaponFile=`${stem}-weapon.glb`;
        await atomic(path.join(cfg.out,characterFile),output.characterGlb);await atomic(path.join(cfg.out,weaponFile),output.weaponGlb);
        results.push({...output.manifest,characterFile,weaponFile});console.log(`${stem}: ${output.manifest.exportedClipCount}/${output.manifest.clipCount} clips; native joint14 weapon exported`);
      }catch(error){errors.push({weapon:job.identity.id,error:String(error.message||error)});console.error(`${job.identity.id}: ${error.message||error}`);}
    }
    const manifest={format:'RE1 native EMW batch v1',generatedAt:new Date().toISOString(),disc:cfg.disc?path.basename(cfg.disc):null,discLayout:disc?.layout||null,previewFps:cfg.fps,rotationOrder:'RxRyRz',rootPoseHeightApplied:true,rootMotionApplied:false,sourceTimingApplied:false,visualReview:'pending',exportedBanks:results.length,failures:errors.length,models:results,errors};
    await atomic(path.join(cfg.out,'emw-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
    console.log(`Exported ${results.length} weapon banks; ${errors.length} failures. Visual review and original timing validation remain pending.`);
    if(errors.length)process.exitCode=2;
  }finally{disc?.close();}
}
main().catch(error=>{console.error(error.message||error);process.exitCode=1;});
