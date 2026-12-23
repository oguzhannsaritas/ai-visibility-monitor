import test from "node:test";import assert from "node:assert/strict";import {parseIdentity} from "../server/identity.ts";import {spawnSync} from "node:child_process";import {mkdtempSync,chmodSync,writeFileSync,rmSync} from "node:fs";import {join} from "node:path";import {tmpdir} from "node:os";
const values={version:1,gmailOwner:"avm.test.newowner.0000@gmail.com",dotAddress:"avm-new.test000@dotmail.com",graphOwner:null};
test("Private address grammar: invalid placeholders, injected newlines, alternative recipient and unknown fields rejected",()=>{
 assert.ok(parseIdentity(values));for(const x of [{...values,gmailOwner:"***"},{...values,dotAddress:"***"},{...values,dotAddress:"other@domain.invalid"},{...values,gmailOwner:"avm\n@gmail.com"},{...values,dotAddress:"avm\n@dotmail.com"},{...values,graphOwner:"avm@example.invalid\n"},{...values,appPassword:"not-a-field"}])assert.equal(parseIdentity(x),null);
});
test("Actual empty install fails closed, then a different owner's private addresses control the local API, but never send",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"avm-portable-identity-"));const real=(await import("node:fs/promises")).realpath(dir);const d=await real;chmodSync(d,0o700);t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const proc=(configured:boolean)=>spawnSync(process.execPath,["--input-type=module","--disable-warning=ExperimentalWarning","-e",`
  import assert from 'node:assert/strict';
  import {identityConfigured,GMAIL_OWNER,DOT_ADDRESS} from './server/identity.ts';import {startApp} from './server/app.ts';
  assert.equal(identityConfigured,${configured});if(!identityConfigured)assert.equal(GMAIL_OWNER+DOT_ADDRESS,'');
  const app=await startApp({port:0,file:':memory:',webDir:'web'});try{assert.equal(app.store.one('SELECT count(*) n FROM prompts').n,0);assert.equal(app.store.one('SELECT count(*) n FROM entities').n,0);assert.equal(app.store.listDotJobs().length,0);
    const r=await fetch(app.origin),cookie=r.headers.get('set-cookie').split(';')[0];const list=await(await fetch(app.origin+'/api/dot-jobs',{headers:{cookie}})).json();
    assert.equal(list.identityConfigured,${configured});assert.equal(list.gmailOwner,${configured}?${JSON.stringify(values.gmailOwner)}:null);assert.equal(list.mailRecipient,${configured}?${JSON.stringify(values.dotAddress)}:null);assert.equal(list.mailAvailable,false);
  }finally{await app.close()}`],{env:{...process.env,AVM_PORTABLE_TEST:"0",AVM_DATA_DIR:d},encoding:"utf8",timeout:12000});
 let out=proc(false);assert.equal(out.status,0,out.stderr);writeFileSync(join(d,"identity.json"),JSON.stringify(values),{mode:0o600});out=proc(true);assert.equal(out.status,0,out.stderr);chmodSync(join(d,"identity.json"),0o644);out=proc(false);assert.equal(out.status,0,out.stderr);
 const refuse=spawnSync(process.execPath,["server/main.ts"],{env:{...process.env,AVM_PORTABLE_TEST:"1",AVM_DATA_DIR:d},encoding:"utf8",timeout:2000});assert.equal(refuse.status,1);assert.match(refuse.stderr,/Test kimliği/);
});