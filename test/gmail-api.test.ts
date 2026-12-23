import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../server/app.ts";
test("Gmail is explicit, requires readiness, single address and no cross-channel replay; no network/credentials",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"avm-gmail-routes-"));writeFileSync(join(dir,"index.html"),"local");
 let connected=false,sends=0,checks=0,apple=0;
 const app=await startApp({port:0,file:join(dir,"db"),webDir:dir,dotMailConfig:{enabled:true,ownerVerified:true,transport:"apple-mail",sender:"owner@example.invalid"},
 dotMailTransport:async()=>{apple++;return {state:"submitted"}},gmail:{connected:()=>connected,check:async()=>{checks++;return {ready:true,code:"READY",stage:"GMAIL_ACCOUNT"}},send:async j=>{sends++;assert.match(j.message,new RegExp("^AVM1 JOB="+j.id+" CHECK=[a-f0-9]{64}$"));return {state:sends===1?"uncertain":"submitted"}}}});
 t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true})});
 const cookie=(await fetch(app.origin)).headers.get("set-cookie")!.split(";")[0];
 const h={cookie,origin:app.origin,"content-type":"application/json","X-AVM-Request":"local"};
 const post=(route:string,body:unknown)=>fetch(app.origin+"/api/dot-jobs/"+route,{method:"POST",headers:h,body:JSON.stringify(body)});
 const payload={requestKey:randomUUID(),platform:"claude",accountLabel:"Yerel",promptText:"Özel soru",transport:"gmail-smtp",confirmSend:true};
 const state=async()=>(await fetch(app.origin+"/api/dot-jobs",{headers:h})).json();
 assert.equal((await state()).mailChannels["gmail-smtp"],false);assert.equal((await post("mail",payload)).status,503);assert.equal(sends,0);assert.equal(apple,0);
 connected=true;assert.equal((await state()).mailChannels["gmail-smtp"],true);assert.equal(checks,0);assert.equal((await (await post("mail-check",{confirmCheck:true,transport:"gmail-smtp"})).json()).ready,true);assert.equal(checks,1);assert.equal(sends,0);
 for(const bad of [{from:"another@gmail.com"},{appPassword:"NEVER_SEND_THIS"},{cc:["someone@example.invalid"]},{to:"other@example.invalid"}])assert.equal((await post("mail",{...payload,...bad})).status,400);
 const {job}=await (await post("mail",payload)).json();assert.equal(job.mailTransport,"gmail-smtp");assert.equal(job.mailStatus,"uncertain");
 assert.equal((await (await post("mail",payload)).json()).job.id,job.id);assert.equal((await post("mail",{...payload,transport:"apple-mail"})).status,409);assert.equal(sends,1);assert.equal(apple,0);
 const res=await (await post("mail",{...payload,requestKey:randomUUID()})).json();assert.equal(res.job.mailStatus,"submitted");assert.equal(res.job.status,"pending");assert.match(res.mailBody,/^AVM1 JOB=/);assert.equal(sends,2);assert.equal(apple,0);assert.equal((await state()).jobs.length,2);
});
