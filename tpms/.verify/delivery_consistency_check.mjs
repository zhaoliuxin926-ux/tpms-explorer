// node tpms/.verify/delivery_consistency_check.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here=path.dirname(fileURLToPath(import.meta.url));
const reservation=createServer();
reservation.listen(0,'127.0.0.1');
await once(reservation,'listening');
const port=reservation.address().port;
await new Promise(resolve=>reservation.close(resolve));
const base='http://127.0.0.1:'+port;
const server=spawn(process.execPath,[path.join(here,'static-server.mjs'),String(port),path.join(here,'../../docs/platform')],{stdio:'ignore',windowsHide:true});
let browser;
function storedEntries(buf){
  const out=new Map();
  for(let pos=0; pos+30<=buf.length && buf.readUInt32LE(pos)===0x04034b50;){
    assert.equal(buf.readUInt16LE(pos+8),0);
    const size=buf.readUInt32LE(pos+18), n=buf.readUInt16LE(pos+26), extra=buf.readUInt16LE(pos+28);
    const name=buf.toString('utf8',pos+30,pos+30+n), head=pos+30+n+extra;
    assert(!out.has(name) && head+size<=buf.length);
    out.set(name,buf.subarray(head,head+size));
    pos=head+size;
  }
  return out;
}
try {
  let ready=false;
  for(let i=0;i<80;i++){
    if(server.exitCode!==null) throw Error('test static server stopped');
    try{if((await fetch(base)).ok){ready=true;break;}}catch{/* startup */}
    await delay(100);
  }
  assert(ready,'test server not ready');
  const chrome=process.env.TPMS_CHROME_PATH || (process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
  browser=await chromium.launch({
    ...(chrome?{executablePath:chrome}:{channel:'chrome'}),
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'],
  });
  const page=await browser.newPage({viewport:{width:1280,height:800},acceptDownloads:true});
  await page.goto(base+'/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>Number((document.querySelector('#stat-tris')?.textContent||'').replace(/[^\d.]/g,''))>0,undefined,{timeout:60_000});
  const invoke=()=>page.locator('.xm-item[data-export="pkg"]').evaluate(el=>el.click());
  const normal=page.waitForEvent('download',{timeout:120_000});
  await invoke();
  const download=await normal;
  const entries=storedEntries(await readFile(await download.path()));
  assert.equal(entries.size,3);
  const m=JSON.parse(entries.get('manifest.json').toString('utf8'));
  assert.equal(m.files.length,2);
  for(const f of m.files){
    const bytes=entries.get(f.name);
    assert(bytes);
    assert.equal(bytes.length,f.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex').slice(0,16),f.sha256_16);
  }
  for(const k of ['openEdges','nonManifoldEdges','degenTris']) assert.equal(m.meshAudit[k],0);
  console.log('PASS downloaded ZIP contains the audited STL and exact manifest hashes');
  let extra=0; page.on('download',()=>extra++);
  await page.evaluate(()=>{
    const subtle=crypto.subtle, original=subtle.digest.bind(subtle);
    let release;
    const wait=new Promise(resolve=>{release=resolve});
    window.__releaseDigest=release;
    window.__digestReached=false;
    Object.defineProperty(subtle,'digest',{configurable:true,value:(...args)=>{
      window.__digestReached=true;
      return wait.then(()=>original(...args));
    }});
  });
  await invoke();
  await page.waitForFunction(()=>window.__digestReached,undefined,{timeout:60_000});
  await page.evaluate(()=>{
    const el=document.querySelector('#porosity');
    const before=Number(el.value), after=before>=Number(el.max)?before-1:before+1;
    el.value=String(after);
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
    window.__releaseDigest();
  });
  await page.waitForFunction(()=>document.getElementById('toast')?.textContent?.includes('请重新导出交付包'),undefined,{timeout:20_000});
  assert.equal(extra,0,'changed design must not download a mixed ZIP');
  console.log('PASS changing porosity during hash computation cancels the ZIP');
} finally {
  await browser?.close();
  server.kill();
}
