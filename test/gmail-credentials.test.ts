import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, chmodSync, rmSync, writeFileSync, readFileSync, lstatSync, readdirSync, unlinkSync, symlinkSync, linkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectGmail,getGmailCredentials,gmailConnectionPresent,GmailCredentialError } from "../server/gmail-credentials.ts";

const address="avm.qa.owner.000000000@gmail.com", secret="abcdEFGH0123xyzz"; // synthetic, never an actual credential
const expected=(code:string)=>(e:unknown)=>e instanceof GmailCredentialError&&e.code===code&&e.message===code;
function temp(){const d=mkdtempSync(join(realpathSync(tmpdir()),"avm-gmail-test-"));chmodSync(d,0o700);return d}
function setOwner(d:string,a=address){writeFileSync(join(d,"gmail-owner.json"),JSON.stringify({address:a}),{mode:0o600})}
function fake(){
  const state={builds:0,ops:[] as string[],last:Buffer.alloc(0) as Buffer,key:"",allow:true};
  const dep={platform:"darwin",mode:"local",
    build:async(_s:string,out:string)=>{state.builds++;writeFileSync(out,"fake native binary",{mode:0o700})},
    invoke:async(binary:string,op:"get"|"set",stdin:Buffer)=>{
      state.ops.push(op);assert(binary.endsWith("/gmail/avm-gmail-keychain"));state.last=stdin;const [a,p]=stdin.toString().split("\n");
      assert.equal(a,address);if(!state.allow)throw new Error("untrusted helper output "+secret);
      if(op==="set"){assert.equal(stdin.indexOf(10),address.length);assert.equal(stdin.length,address.length+1+16);assert.equal(p,secret);state.key=p;return Buffer.alloc(0)}
      assert.equal(p,"");return Buffer.from(state.key);
    }
  };return {state,dep};
}
test("verified setup, exact account, process-private stdin, no password in project state or status, original buffers wiped",async()=>{
  const d=temp(),{dep,state}=fake();try{
    setOwner(d);const bytes=Buffer.from(secret);
    await connectGmail({dataDir:d,address,readPassword:async()=>bytes},dep);
    assert(bytes.every(n=>n===0));assert(state.last.every(n=>n===0));assert.deepEqual(state.ops,["set"]);
    assert.deepEqual(readdirSync(join(d,"gmail")).sort(),["avm-gmail-keychain","connection.json"]);
    for(const name of readdirSync(join(d,"gmail")))assert(!readFileSync(join(d,"gmail",name)).includes(secret));
    assert.equal(lstatSync(join(d,"gmail","connection.json")).mode&0o777,0o600);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(d,"gmail","connection.json"),"utf8"))).sort(),["address","helperDigest","version"]);
    if(process.platform==="darwin")assert(gmailConnectionPresent(d));
    assert.deepEqual(state.ops,["set"]);assert.deepEqual(await getGmailCredentials(d,dep),{address,appPassword:secret});
    assert.deepEqual(state.ops,["set","get"]);assert.equal(state.builds,1);
    state.allow=false;await assert.rejects(getGmailCredentials(d,dep),expected("GMAIL_KEYCHAIN_UNAVAILABLE"));
  }finally{rmSync(d,{recursive:true,force:true})}
});
test("owner allowlist must pre-exist and be exact, owner-only and non-symlink; CLI cannot self-attest, cloud cannot access",async()=>{
  const d=temp(),{dep,state}=fake();let prompts=0;const opts={dataDir:d,address,readPassword:async()=>{prompts++;return Buffer.from(secret)}};
  try{
    await assert.rejects(connectGmail(opts,dep),expected("GMAIL_OWNER_REQUIRED"));assert(!existsSync(join(d,"gmail-owner.json")));
    setOwner(d);for(const a of [address.toUpperCase(),"verifiedtestaccount@gmail.com",address.replace("@","+tag@"),"unknown@gmail.com"])
      await assert.rejects(connectGmail({...opts,address:a},dep),expected("GMAIL_OWNER_MISMATCH"));
    await assert.rejects(connectGmail(opts,{...dep,mode:"cloud"}),expected("GMAIL_LOCAL_ONLY"));
    await assert.rejects(connectGmail(opts,{...dep,platform:"linux"}),expected("GMAIL_LOCAL_ONLY"));
    const file=join(d,"gmail-owner.json");chmodSync(file,0o644);await assert.rejects(connectGmail(opts,dep),expected("GMAIL_PRIVATE_STORAGE"));
    unlinkSync(file);writeFileSync(join(d,"other"),JSON.stringify({address}),{mode:0o600});symlinkSync(join(d,"other"),file);
    await assert.rejects(connectGmail(opts,dep),expected("GMAIL_PRIVATE_STORAGE"));
    unlinkSync(file);linkSync(join(d,"other"),file);await assert.rejects(connectGmail(opts,dep),expected("GMAIL_PRIVATE_STORAGE"));
    assert.equal(prompts,0);assert.equal(state.builds,0);assert.deepEqual(state.ops,[]);
  }finally{rmSync(d,{recursive:true,force:true})}
});
test("canceled first setup can be retried; unsafe/tampered helper or changed owner never releases the Keychain secret",async()=>{
 const d=temp(),{dep,state}=fake();try{
  setOwner(d);const malformed=Buffer.from("not-password");await assert.rejects(connectGmail({dataDir:d,address,readPassword:async()=>malformed},dep),expected("GMAIL_PASSWORD_FORMAT"));
  assert(malformed.every(n=>n===0));assert(!gmailConnectionPresent(d));assert.deepEqual(state.ops,[]);
  await connectGmail({dataDir:d,address,readPassword:async()=>Buffer.from(secret)},dep);assert.equal(state.builds,2);
  setOwner(d,"other.account@gmail.com");await assert.rejects(getGmailCredentials(d,dep),expected("GMAIL_OWNER_MISMATCH"));
  setOwner(d);const h=join(d,"gmail","avm-gmail-keychain");writeFileSync(h,"untrusted",{mode:0o700});await assert.rejects(getGmailCredentials(d,dep),expected("GMAIL_PRIVATE_STORAGE"));
  unlinkSync(h);symlinkSync(join(d,"gmail-owner.json"),h);await assert.rejects(getGmailCredentials(d,dep),expected("GMAIL_KEYCHAIN_UNAVAILABLE"));
  assert.deepEqual(state.ops,["set"]);
 }finally{rmSync(d,{recursive:true,force:true})}
});
test("helper native source contains fixed Keychain scope and review of owner; CLI requires real TTY and emits no secrets",()=>{
  const swift=readFileSync(new URL("../scripts/gmail-keychain.swift",import.meta.url),"utf8");
  assert.match(swift,/kSecClassGenericPassword/);assert.match(swift,/kSecAttrAccount as String:owner/);assert.match(swift,/privateOwner\(\)/);
  assert.match(swift,/interactionNotAllowed=true/);assert.doesNotMatch(swift,/SecItemDelete|kSecMatchLimitAll|URLSession|NSLog/);
  const cli=readFileSync(new URL("../scripts/gmail-connect.ts",import.meta.url),"utf8");assert.match(cli,/tty\.setRawMode\(true\)/);
  assert.match(cli,/new ReadStream\(openSync\("\/dev\/tty"/);assert.doesNotMatch(cli,/appPassword.*process\.env|spawn\(.*security/);
});
test("self mailbox uses the exact approved account and separate compile, receipt and credential service, without old gmail-owner.json",async()=>{
  const {connectGmailSelf,getGmailSelfCredentials,gmailSelfConnectionPresent,GMAIL_SELF_OWNER}=await import("../server/gmail-credentials.ts");
  const d=temp(),builds:string[]=[],store=new Map<string,string>(),ops:string[]=[];
  const dep={platform:"darwin",mode:"local",build:async(_:string,out:string,scope:"self"|"dotmail")=>{builds.push(scope);writeFileSync(out,"synthetic executable: "+scope,{mode:0o700})},
    invoke:async(bin:string,op:"get"|"set",input:Buffer)=>{ops.push(bin);const [account,pwd]=input.toString().split("\n");assert.equal(account,GMAIL_SELF_OWNER);if(op==="set"){store.set(bin,pwd);return Buffer.alloc(0)}return Buffer.from(store.get(bin)!)}};
  try{
    const forbidden=()=>{throw Error("unexpected prompt")};for(const a of [GMAIL_SELF_OWNER.toUpperCase(),GMAIL_SELF_OWNER.replace("@","+sub@"),"other@gmail.com"]){
      await assert.rejects(connectGmailSelf({dataDir:d,address:a,readPassword:forbidden},dep),expected("GMAIL_OWNER_MISMATCH"));
    }
    const keySelf="testSELF1234abcd",keyOld="testOLDX9876abcd";
    await connectGmailSelf({dataDir:d,address:GMAIL_SELF_OWNER,readPassword:async()=>Buffer.from(keySelf)},dep);
    assert(!existsSync(join(d,"gmail-owner.json")));assert(!existsSync(join(d,"gmail")));
    if(process.platform==="darwin"){assert(gmailSelfConnectionPresent(d));assert(!gmailConnectionPresent(d))}
    assert.deepEqual(await getGmailSelfCredentials(d,dep),{address:GMAIL_SELF_OWNER,appPassword:keySelf});
    assert(ops.every(p=>p.endsWith("/gmail-self/avm-gmail-self-keychain")));assert.deepEqual(builds,["self"]);
    const receipt=JSON.parse(readFileSync(join(d,"gmail-self/connection.json"),"utf8"));assert.equal(receipt.scope,"self");assert(!JSON.stringify(receipt).includes(keySelf));
    await assert.rejects(getGmailCredentials(d,dep),expected("GMAIL_SETUP_REQUIRED"));
    // Even the same owner configured for a different purpose uses a distinct helper and secret.
    setOwner(d,GMAIL_SELF_OWNER);await connectGmail({dataDir:d,address:GMAIL_SELF_OWNER,readPassword:async()=>Buffer.from(keyOld)},dep);
    assert.deepEqual(builds,["self","dotmail"]);assert.equal(store.size,2);
    assert.equal((await getGmailSelfCredentials(d,dep)).appPassword,keySelf);assert.equal((await getGmailCredentials(d,dep)).appPassword,keyOld);
    writeFileSync(join(d,"gmail-self","connection.json"),readFileSync(join(d,"gmail","connection.json")));
    await assert.rejects(getGmailSelfCredentials(d,dep),expected("GMAIL_PRIVATE_STORAGE"));
    const src=readFileSync(new URL("../scripts/gmail-keychain.swift",import.meta.url),"utf8");
    assert.match(src,/#if AVM_GMAIL_SELF\nlet service = "com\.avm\.portable\.gmail\.self\.smtp\.v1"/);assert.match(src,/exe\.lastPathComponent=="avm-gmail-self-keychain"/);
  }finally{rmSync(d,{recursive:true,force:true})}
});

test("test flag cannot fall through to any real Keychain invocation",(async()=>{
  const d=temp(),{connectGmailSelf,getGmailSelfCredentials,GMAIL_SELF_OWNER}=await import("../server/gmail-credentials.ts");
  try{
    await assert.rejects(connectGmailSelf({dataDir:d,address:GMAIL_SELF_OWNER,readPassword:async()=>{throw Error("unexpected prompt")}}),expected("GMAIL_LOCAL_ONLY"));
    await assert.rejects(getGmailSelfCredentials(d),expected("GMAIL_LOCAL_ONLY"));
    await assert.rejects(connectGmailSelf({dataDir:d,address:GMAIL_SELF_OWNER,readPassword:async()=>{throw Error("unexpected prompt")}}, {platform:"darwin",mode:"local",build:async()=>{throw Error("unexpected build")}}),expected("GMAIL_LOCAL_ONLY"));
  }finally{rmSync(d,{recursive:true,force:true})}
}));
test("share native helper reads the selected owner file directly; not an inherited owner or job value",()=>{
  const source=readFileSync(new URL("../scripts/gmail-keychain.swift",import.meta.url),"utf8");
  assert.match(source,/privateJSON\(base\.appendingPathComponent\("identity\.json"\),4096\)/);
  assert.match(source,/let owner=identity\["gmailOwner"\] as\? String,isGmail\(owner\)/);
  assert.match(source,/wanted==owner/);
  assert.match(source,/privateDirectory\(scopeDir\) && privateDirectory\(base\)/);
  assert.doesNotMatch(source,/return "[^"]+@[^"]+"/);
});

test("non-test runtime reads only the selected private identity; changing it invalidates the old receipt",async()=>{
  const {spawnSync}=await import("node:child_process");
  const d=temp();
  try{
    const child=spawnSync(process.execPath,["--input-type=module","-e",`
      import assert from "node:assert/strict";
      import {writeFileSync, chmodSync} from "node:fs";
      import {join} from "node:path";
      import {connectGmailSelf,getGmailSelfCredentials,gmailSelfConnectionPresent} from "./server/gmail-credentials.ts";
      const dir=process.argv[1],owner="local.owner.qa.111@gmail.com",other="local.owner.qa.222@gmail.com";
      let prompts=0,ops=0;
      const dep={platform:"darwin",mode:"local",build:async(_s,p)=>writeFileSync(p,"fake helper",{mode:0o700}),invoke:async(_path,op,b)=>{
        ops++;assert.equal(b.toString().split("\\n")[0],owner);
        return op==="get"?Buffer.from("abcdefGHIJ012345"):Buffer.alloc(0);
      }};
      const opt={dataDir:dir,address:owner,readPassword:async()=>{prompts++;return Buffer.from("abcdefGHIJ012345")}};
      const save=(gmailOwner)=>writeFileSync(join(dir,"identity.json"),JSON.stringify({version:1,gmailOwner,dotAddress:"avm-example@dotmail.com",graphOwner:null}),{mode:0o600});
      await assert.rejects(connectGmailSelf(opt,dep),e=>e.code==="GMAIL_OWNER_REQUIRED");assert.equal(prompts,0);
      save(owner);
      chmodSync(join(dir,"identity.json"),0o644);await assert.rejects(connectGmailSelf(opt,dep),e=>e.code==="GMAIL_OWNER_REQUIRED");
      chmodSync(join(dir,"identity.json"),0o600);
      await connectGmailSelf(opt,dep);assert.equal(prompts,1);assert.equal(ops,1);
      assert.equal((await getGmailSelfCredentials(dir,dep)).address,owner);
      save(other);await assert.rejects(getGmailSelfCredentials(dir,dep),e=>e.code==="GMAIL_OWNER_MISMATCH");assert.equal(ops,2);
      assert.equal(gmailSelfConnectionPresent(dir),false);
    `,d],{cwd:new URL("..",import.meta.url),env:{PATH:process.env.PATH??"/usr/bin:/bin",AVM_MODE:"local",AVM_PORTABLE_TEST:"0"},encoding:"utf8",timeout:10000});
    assert.equal(child.status,0,child.stderr);
  }finally{rmSync(d,{recursive:true,force:true})}
});
