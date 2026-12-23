import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID,randomBytes,createHash} from "node:crypto";
import {mkdtempSync,rmSync,writeFileSync,readFileSync,chmodSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {PNG} from "pngjs";
import {startApp} from "../server/app.ts";
import {checkChatUrl,readDotChatFile} from "../server/dot-bridge.ts";
const url='https://chatgpt.com/dots?id=qa-owner~qa-dot&message_id=qa-message';
test("Sadece doğrulanabilir kişisel Dot adresi ve özel dosya kabul edilir",()=>{
 const dir=mkdtempSync(join(tmpdir(),"avm-link-"));try{
 assert.equal(checkChatUrl(url),url);
 for(const v of ["https://example.org/dots?id=1","http://chatgpt.com/dots?id=a","https://chatgpt.com/dots?id=a&id=b","https://chatgpt.com/dots?id=a&url=x","https://abc@chatgpt.com/dots?id=a","https://chatgpt.com/dots?id=a#x"])assert.throws(()=>checkChatUrl(v));
 const file=join(dir,"dot.json");assert.equal(readDotChatFile(file),null);writeFileSync(file,JSON.stringify({chatUrl:url}),{mode:0o600});assert.equal(readDotChatFile(file),url);chmodSync(file,0o644);assert.throws(()=>readDotChatFile(file));
 }finally{rmSync(dir,{recursive:true,force:true})}
});
test("Köprü: v2 geçişi; kalıcı değişmez soru, manuel gönderim, atomik kanıt, replay ve restart",async(t)=>{
 const dir=mkdtempSync(join(tmpdir(),"avm-dot-")); t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,"db"),v2=new DatabaseSync(file);v2.exec(readFileSync(new URL("../server/schema-v2.sql",import.meta.url),"utf8"));v2.close();writeFileSync(join(dir,"index.html"),"panel");
 let app=await startApp({port:0,file,webDir:dir,dotChatUrl:url});t.after(async()=>app.close());assert.equal(app.store.one('PRAGMA user_version')?.user_version,6);
 let cookie="";const fresh=async()=>{cookie=(await fetch(app.origin)).headers.get('set-cookie')!.split(';')[0]};await fresh();
 const req=(method:string,path:string,data?:unknown)=>fetch(app.origin+path,{method,headers:{cookie,origin:app.origin,'X-AVM-Request':'local','Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
 const base='/api/dot-jobs',q={requestKey:randomUUID(),platform:'claude',accountLabel:'A',promptText:'  Bir soru?\\n　 '};
 assert.equal((await fetch(app.origin+base)).status,403);
 const made=await req("POST",base,q);assert.equal(made.status,201);const out=await made.json(),id=out.job.id,path=base+'/'+id;assert.equal(out.job.status,'pending');assert.equal(out.chatUrl,url);assert.ok(out.message.includes(q.promptText));assert.ok(out.message.includes(id));assert.equal(out.job.promptText,q.promptText);
 assert.equal((await (await req('POST',base,q)).json()).job.id,id);assert.equal((await req('POST',base,{...q,promptText:'Farklı'})).status,409);
 assert.equal((await (await req('POST',path+'/sent',{})).json()).job.status,'sent_by_user');assert.equal((await req('POST',path+'/sent',{})).status,200);
 const im=new PNG({width:64,height:48});im.data=randomBytes(64*48*4);const raw=PNG.sync.write(im),shot={mime:'image/png',dataBase64:raw.toString('base64')},e={permissionConfirmed:true,answerText:'Cevap bir.\n1. ExampleBrand',sourceUrl:null,capturedAt:new Date().toISOString(),observedModel:null,webSearch:'UNKNOWN',screenshots:[shot]};
 assert.equal((await req('POST',path+'/complete',{...e,promptText:'Başka'})).status,409);
 assert.equal((await req('POST',path+'/complete',{...e,screenshots:[]})).status,400);
 const done=await req('POST',path+'/complete',e);assert.equal(done.status,200);const j=(await done.json()).job;assert.equal(j.status,'completed');assert.ok(j.resultId);
 const d=await (await req('GET','/api/runs/'+j.resultId)).json();assert.equal(d.run.source,'operator_import');assert.equal(d.run.promptText,q.promptText);assert.equal(d.answer.text,e.answerText);assert.equal(d.artifacts[0].sha256,createHash('sha256').update(raw).digest('hex'));
 assert.deepEqual(Buffer.from(await (await req('GET',d.artifacts[0].url)).arrayBuffer()),raw);
 assert.equal((await (await req('POST',path+'/complete',e)).json()).job.resultId,j.resultId);
 assert.equal((await req('POST',path+'/complete',{...e,answerText:'Çelişkili.'})).status,409);
 assert.equal((await req('POST',path+'/complete',{...e,observedModel:'Çelişkili model'})).status,409);
 assert.equal((await req('POST',path+'/block',{reason:'geç'})).status,409);
 const q2=await (await req('POST',base,{...q,requestKey:randomUUID()})).json(),p2=base+'/'+q2.job.id;assert.equal((await req('POST',p2+'/complete',e)).status,409);
 assert.equal((await req('POST',p2+'/block',{reason:'Oturum yok.'})).status,200);assert.equal((await req('POST',p2+'/complete',e)).status,409);
 assert.equal(app.store.one('SELECT COUNT(*) n FROM operator_imports')?.n,1);assert.equal(app.store.one('SELECT COUNT(*) n FROM operator_images')?.n,1);assert.equal(app.store.one('SELECT COUNT(*) n FROM runs')?.n,0);
 await app.close(); app=await startApp({port:0,file,webDir:dir,dotChatUrl:url});await fresh();
 const restored=await (await req('GET',path)).json();assert.equal(restored.job.resultId,j.resultId);assert.equal((await (await req('GET',base)).json()).jobs.length,2);
});
