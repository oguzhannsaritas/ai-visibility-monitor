import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {startApp} from "../server/app.ts";
import type {DotMailConfig} from "../server/dot-mail.ts";
const sender:DotMailConfig={enabled:true,ownerVerified:true,transport:"apple-mail",sender:"owner@example.invalid"};
const task={platform:"claude",accountLabel:"Kurumsal takma ad",promptText:"Örnek soru; tam metin.",confirmSend:true};
test("Tek kullanıcının tek tıklaması; fixed-recipient/confirmation, no double handoff, conservative crash recovery",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"avm-mail-api-"));const file=join(dir,"db");writeFileSync(join(dir,"index.html"),"avm");const reqKey=randomUUID();let calls=0,release!:()=>void,entered!:()=>void;
 const delayed=new Promise<void>(r=>release=r),called=new Promise<void>(r=>entered=r);
 let app=await startApp({port:0,file,webDir:dir,dotMailConfig:sender,dotMailTransport:async (j,config)=>{
  assert.ok(config);assert.match(j.id,/^[\da-f-]+$/);assert.match(j.message,new RegExp("^AVM1 JOB="+j.id+" CHECK=[a-f0-9]{64}$"));assert.ok(!j.message.includes(task.promptText)&&!j.message.includes(task.accountLabel));assert.ok(!j.message.includes("owner@example.invalid"));calls++;entered();await delayed;return {state:"submitted"};
 }});
 t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true})});
 let cookie="";const refresh=async()=>{cookie=(await fetch(app.origin+"/")).headers.get("set-cookie")!.split(";")[0]};await refresh();
 const read=async()=>await (await fetch(app.origin+"/api/dot-jobs",{headers:{cookie}})).json();
 const post=(b:unknown,origin:string|null=app.origin)=>fetch(app.origin+"/api/dot-jobs/mail",{method:"POST",headers:{cookie,"Content-Type":"application/json","X-AVM-Request":"local",...(origin?{origin}:{})},body:JSON.stringify(b)});
 const body={...task,requestKey:reqKey};const state=await read();assert.equal(state.mailConfigured,true);assert.equal(state.mailAvailable,true);assert.equal(state.mailRecipient,"avm-qa.invalid@dotmail.com");
 assert.equal((await post({...body,cc:["nobody@example.invalid"]})).status,400);assert.equal((await post({...body,confirmSend:false})).status,400);assert.equal((await post(body,null)).status,403);assert.equal((await post(body,"http://invalid.test")).status,403);assert.equal(calls,0);
 const first=post(body);await called;const duplicate=await (await post(body)).json();assert.equal(duplicate.job.mailStatus,"submitting");release();const result=await (await first).json();assert.equal(calls,1);assert.equal(result.job.mailStatus,"submitted");assert.match(result.mailMarker,/^[a-f0-9]{64}$/);assert.equal(result.mailBody,"AVM1 JOB="+result.job.id+" CHECK="+result.mailMarker);assert.equal(result.job.status,"pending");assert.equal(result.job.resultId,null);
 const again=await (await post(body)).json();assert.equal(again.job.id,result.job.id);assert.equal(again.job.mailStatus,"submitted");assert.equal(calls,1);
 assert.equal((await post({...body,promptText:"başka soru"})).status,409);
 // Persist an interrupted attempt, then restart without launching any external process.
 const orphan=app.store.reserveDotMail({...task,requestKey:randomUUID()}).job;
 await app.close();app=await startApp({port:0,file,webDir:dir,dotMailConfig:sender,dotMailTransport:async()=>{calls++;throw Error("unexpected or unknown timeout");}});await refresh();assert.equal(app.store.getDotJob(orphan.id).mailStatus,"uncertain");assert.equal(app.store.getDotJob(orphan.id).mailFailureCode,"INTERRUPTED");
 const errKey=randomUUID();const uncertain=await (await post({...body,requestKey:errKey})).json();assert.equal(uncertain.job.mailStatus,"uncertain");assert.equal(calls,2);await post({...body,requestKey:errKey});assert.equal(calls,2);
 assert.equal((await read()).jobs.length,3);assert.equal((await post(body)).status,200);assert.equal(calls,2);assert.equal(app.store.one("SELECT COUNT(*) n FROM operator_imports")?.n,0);assert.equal(app.store.one("SELECT COUNT(*) n FROM schedules")?.n,0);
});
test("Yapılandırma kapalı: kalıcı iş, otomatik gönderim veya kimlik bilgisi yok",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"avm-disabled-"));writeFileSync(join(dir,"index.html"),"avm");let calls=0;const app=await startApp({port:0,file:join(dir,"db"),webDir:dir,dotMailTransport:async()=>{calls++;return{state:"uncertain"}}});t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true})});
 const cookie=(await fetch(app.origin)).headers.get("set-cookie")!.split(";")[0];const h={cookie,origin:app.origin,"Content-Type":"application/json","X-AVM-Request":"local"};
 const state=await (await fetch(app.origin+"/api/dot-jobs",{headers:h})).json();assert.equal(state.mailAvailable,false);assert.equal(state.mailConfigured,false);
 assert.equal((await fetch(app.origin+"/api/dot-jobs/mail",{method:"POST",headers:h,body:JSON.stringify({...task,requestKey:randomUUID()})})).status,503);assert.equal(calls,0);assert.equal(app.store.listDotJobs().length,0);
});
test("Gönderimsiz kontrol ayrı çağrı; iş, taslak, e-posta taşıyıcısı veya kalıcı kayıt üretmez", async t=>{
 const dir=mkdtempSync(join(tmpdir(),"avm-mail-check-"));writeFileSync(join(dir,"index.html"),"avm");
 let calls=0,sends=0;
 const app=await startApp({port:0,file:join(dir,"db"),webDir:dir,dotMailConfig:sender,
   dotMailTransport:async()=>{sends++;throw Error("Gönderilmeyecek");},
   dotMailDiagnostic:async()=>{calls++;return{ready:false,code:"PREFLIGHT_ACCOUNTS_N1743",stage:"ACCOUNTS",number:-1743};}});
 t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true})});
 const cookie=(await fetch(app.origin+"/")).headers.get("set-cookie")!.split(";")[0];
 const check=(origin:string|null,data:unknown)=>fetch(app.origin+"/api/dot-jobs/mail-check",{method:"POST",headers:{cookie,"content-type":"application/json","X-AVM-Request":"local",...(origin?{origin}:{})},body:JSON.stringify(data)});
 assert.equal((await check(null,{confirmCheck:true})).status,403);
 assert.equal((await check(app.origin,{confirmCheck:true,confirmSend:true})).status,400);
 assert.equal((await check(app.origin,{})).status,400);
 assert.equal(calls,0);
 const result=await check(app.origin,{confirmCheck:true});assert.equal(result.status,200);
 assert.deepEqual(await result.json(),{ready:false,code:"PREFLIGHT_ACCOUNTS_N1743",stage:"ACCOUNTS",number:-1743});assert.equal(calls,1);assert.equal(sends,0);
 assert.equal(app.store.listDotJobs().length,0);assert.equal(app.store.one("SELECT COUNT(*) n FROM dot_mail_submissions")?.n,0);
});
