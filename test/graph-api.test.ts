import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../server/app.ts";
import { sendGraphMail, diagnoseGraphMail } from "../server/graph-mail.ts";

test("Explicit Graph selection → fixed envelope; no Apple fallback, duplicate, remote GET or legacy receipt changes",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"avm-graph-routes-"));writeFileSync(join(dir,"index.html"),"local");
 let connected=false,apple=0,auth=0,requests=0,fail=false,deny=false;
 const bearer=async()=>{auth++;if(deny)throw Object.assign(new Error(),{code:"GRAPH_OWNER_MISMATCH"});return "opaque-local-qa-bearer"};
 const app=await startApp({port:0,file:join(dir,"db"),webDir:dir,dotMailConfig:{enabled:true,ownerVerified:true,transport:"apple-mail",sender:"owner@example.invalid"},
  dotMailTransport:async()=>{apple++;return{state:"submitted"}},graph:{connected:()=>connected, check:()=>diagnoseGraphMail(bearer), send:job=>sendGraphMail(job,bearer,async(u,i)=>{
   requests++;assert.equal(u,"https://graph.microsoft.com/v1.0/me/sendMail");assert.equal(i?.method,"POST");const b=JSON.parse(String(i?.body));assert.equal(b.message.toRecipients[0].emailAddress.address,"avm-qa.invalid@dotmail.com");assert.equal(b.message.body.content,job.message);if(fail)throw Error("simulated transport ambiguity");return new Response(null,{status:202});
  })}});
 t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true})});
 const cookie=(await fetch(app.origin)).headers.get("set-cookie")!.split(";")[0];const headers={cookie,origin:app.origin,"X-AVM-Request":"local","content-type":"application/json"};
 const read=async()=> (await fetch(app.origin+"/api/dot-jobs",{headers})).json();
 const post=(path:string,b:unknown)=>fetch(app.origin+"/api/dot-jobs/"+path,{method:"POST",headers,body:JSON.stringify(b)});
 const body={platform:"claude",accountLabel:"Yerel kullanıcı",promptText:"Soru e-postaya eklenmez.",transport:"microsoft-graph",requestKey:randomUUID(),confirmSend:true};
 assert.deepEqual((await read()).mailChannels,{"apple-mail":true,"microsoft-graph":false,"gmail-smtp":false,"gmail-self":false,"gmail-dot-notice":false});assert.equal((await post("mail",body)).status,503);assert.equal(apple,0);assert.equal(app.store.listDotJobs().length,0);
 connected=true;await read();await read();assert.equal(auth,0);assert.equal(requests,0);assert.equal((await post("mail",{...body,transport:"smtp"})).status,400);assert.equal((await post("mail",{...body,recipient:"other@example.invalid"})).status,400);
 assert.equal((await (await post("mail-check",{confirmCheck:true,transport:"microsoft-graph"})).json()).ready,true);assert.equal(auth,1);assert.equal(requests,0);assert.equal(app.store.listDotJobs().length,0);
 let job=(await (await post("mail",body)).json()).job;assert.equal(job.mailTransport,"microsoft-graph");assert.equal(job.mailStatus,"submitted");assert.equal(job.status,"pending");assert.equal(requests,1);const saved=job.id;
 assert.equal((await (await post("mail",body)).json()).job.id,saved);assert.equal((await post("mail",{...body,transport:"apple-mail"})).status,409);assert.equal(requests,1);assert.equal(apple,0);
 fail=true;const failed={...body,requestKey:randomUUID()};job=(await (await post("mail",failed)).json()).job;assert.equal(job.mailStatus,"uncertain");assert.equal(requests,2);await post("mail",failed);assert.equal(requests,2);assert.equal(apple,0);
 deny=true;job=(await (await post("mail",{...body,requestKey:randomUUID()})).json()).job;assert.equal(job.mailFailureCode,"GRAPH_OWNER_MISMATCH");assert.equal(job.mailStatus,"unsent");assert.equal(requests,2);assert.equal(apple,0);
 const old=(await (await post("mail",{...body,transport:"apple-mail",requestKey:randomUUID()})).json()).job;assert.equal(old.mailTransport,"apple-mail");assert.equal(apple,1);assert.equal((await read()).jobs.find((j:{id:string})=>j.id===saved).mailTransport,"microsoft-graph");
});
