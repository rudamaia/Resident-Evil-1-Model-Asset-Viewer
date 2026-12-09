import {openSync,closeSync,readSync,fstatSync} from 'node:fs';

// Read-only ISO9660 access for already-owned raw Mode1/Mode2 BIN or 2048-byte ISO.
export function openDisc(filename) {
  const fd=openSync(filename,'r'),fileSize=fstatSync(fd).size;
  try {
    function read(length,offset) {
      if(!Number.isSafeInteger(length)||length<0||!Number.isSafeInteger(offset)||offset<0||offset+length>fileSize)throw new Error('Disc read outside source file');
      const b=Buffer.alloc(length);let done=0;
      while(done<length){const n=readSync(fd,b,done,length-done,offset+done);if(!n)throw new Error('Truncated disc read');done+=n;}return b;
    }
    function record(b,p) {
      const length=b[p];if(length<34||p+length>b.length)throw new Error('Truncated ISO directory record');
      const nameLength=b[p+32];if(33+nameLength>length)throw new Error('Truncated ISO filename');
      return{length,extent:b.readUInt32LE(p+2),size:b.readUInt32LE(p+10),directory:!!(b[p+25]&2),name:b.subarray(p+33,p+33+nameLength).toString('latin1')};
    }
    let layout=null;
    for(const [sectorSize,dataOffset] of [[2048,0],[2352,24],[2352,16]]) {
      const p=16*sectorSize+dataOffset;if(p+2048>fileSize)continue;const descriptor=read(2048,p);
      if(descriptor[0]===1&&descriptor.subarray(1,6).toString('ascii')==='CD001'&&descriptor[6]===1){layout={sectorSize,dataOffset,root:record(descriptor,156)};break;}
    }
    if(!layout)throw new Error('No supported ISO9660 primary volume descriptor');
    function extent(entry,maxSize=64*1024*1024) {
      if(entry.size>maxSize)throw new Error(`Source file exceeds bounded read limit: ${entry.path||entry.name}`);
      const b=Buffer.alloc(entry.size);for(let offset=0;offset<entry.size;offset+=2048){const n=Math.min(2048,entry.size-offset);read(n,(entry.extent+offset/2048)*layout.sectorSize+layout.dataOffset).copy(b,offset);}return b;
    }
    const entries=[],visited=new Set();
    function walk(directory,prefix,depth) {
      if(depth>16)throw new Error('Excessive ISO directory nesting');
      if(visited.has(directory.extent))throw new Error('Cyclic ISO directory');visited.add(directory.extent);
      const b=extent(directory,8*1024*1024);
      for(let p=0;p<b.length;) {
        if(!b[p]){p=Math.ceil((p+1)/2048)*2048;continue;}
        const r=record(b,p);p+=r.length;if(r.name.charCodeAt(0)<=1&&r.name.length===1)continue;
        const name=r.name.replace(/;[0-9]+$/,'');
        if(name.includes('/')||name.includes('\\')||name==='.'||name==='..')throw new Error('Invalid ISO path segment');
        const path=prefix?`${prefix}/${name}`:name;
        if(r.directory)walk(r,path,depth+1);else entries.push({...r,path});
      }
    }
    walk(layout.root,'',0);
    return{entries,layout:{sectorSize:layout.sectorSize,dataOffset:layout.dataOffset},read:extent,close:()=>closeSync(fd)};
  }catch(error){closeSync(fd);throw error;}
}
