import { spawn } from "node:child_process";
import { Buffer } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants as F, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GMAIL_OWNER, PORTABLE_TEST_MODE, readIdentityAt } from "./identity.ts";

// No SMTP or Microsoft/OAuth behavior here. Runtime calls are gated by an
// independently verified owner record; the public setup CLI can never write it.
type Code="GMAIL_LOCAL_ONLY"|"GMAIL_OWNER_REQUIRED"|"GMAIL_OWNER_MISMATCH"|"GMAIL_SETUP_REQUIRED"|"GMAIL_PRIVATE_STORAGE"|"GMAIL_PASSWORD_FORMAT"|"GMAIL_KEYCHAIN_DENIED"|"GMAIL_KEYCHAIN_UNAVAILABLE"|"GMAIL_SETUP_BUSY";
export class GmailCredentialError extends Error {readonly code:Code;constructor(code:Code){super(code);this.name="GmailCredentialError";this.code=code}}
const fail=(code:Code):never=>{throw new GmailCredentialError(code)};
const missing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==="ENOENT";
const safe=(e:unknown,code:Code):never=>{if(e instanceof GmailCredentialError)throw e;return fail(code)};
const gmail=(a:unknown):a is string=>typeof a==="string"&&a.length<=74&&/^[a-z0-9](?:[a-z0-9.]{0,62}[a-z0-9])?@gmail\.com$/.test(a)&&!a.includes("..");
const cryptoHash=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const source=fileURLToPath(new URL("../scripts/gmail-keychain.swift",import.meta.url));
export const GMAIL_SELF_OWNER = GMAIL_OWNER; // informational/configured owner only; use the explicit dataDir for authorization.
type Scope="dotmail"|"self";
type Context={scope:Scope;dataDir:string;directory:string;helper:string};
type Adapter={platform?:string;mode?:string;build?:(source:string,output:string,scope:Scope)=>Promise<void>;invoke?:(binary:string,op:"get"|"set",stdin:Buffer)=>Promise<Buffer>};
function local(dep?:Adapter){return (dep?.platform??process.platform)==="darwin"&&(dep?.mode??process.env.AVM_MODE??"local")==="local"&&(dep!==undefined||process.env.NODE_ENV!=="production")}
function location(dataDir:string,ensure:boolean,scope:Scope="dotmail"):Context{
  if(!isAbsolute(dataDir)||resolve(dataDir)!==dataDir||dirname(dataDir)===dataDir)return fail("GMAIL_PRIVATE_STORAGE");
  try {
    for(let p=dirname(dataDir);;p=dirname(p)){if(!lstatSync(p).isDirectory())return fail("GMAIL_PRIVATE_STORAGE");if(dirname(p)===p)break}
    const directory=join(dataDir,scope==="self"?"gmail-self":"gmail");
    for(const d of [dataDir,directory]){
      if(d===directory&&ensure)try{mkdirSync(d,{mode:0o700})}catch(e){if((e as NodeJS.ErrnoException)?.code!=="EEXIST")throw e}
      const st=lstatSync(d);if(!st.isDirectory()||!process.getuid||st.uid!==process.getuid()||(st.mode&0o7777)!==0o700)return fail("GMAIL_PRIVATE_STORAGE");
    }
    return {scope,dataDir,directory,helper:join(directory,scope==="self"?"avm-gmail-self-keychain":"avm-gmail-keychain")};
  }catch(e){if(missing(e))return fail("GMAIL_SETUP_REQUIRED");return safe(e,"GMAIL_PRIVATE_STORAGE")}
}
function bounded(path:string,max:number,mode:0o600|0o700):Buffer{
  let fd:number|undefined;
  try{
    fd=openSync(path,F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK);
    const st=fstatSync(fd);if(!st.isFile()||!process.getuid||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o7777)!==mode||st.size<1||st.size>max)return fail("GMAIL_PRIVATE_STORAGE");
    const buf=Buffer.alloc(st.size+1);let n=0;while(n<buf.length){const r=readSync(fd,buf,n,buf.length-n,null);if(!r)break;n+=r}if(n!==st.size)return fail("GMAIL_PRIVATE_STORAGE");
    return buf.subarray(0,n);
  }finally{if(fd!==undefined)closeSync(fd)}
}
function owner(c:Context):string{
  // Resolve the actual selected data directory each time. Never fall back to
  // an original installation, global owner, job value or form choice.
  const exact=readIdentityAt(c.dataDir)?.gmailOwner;
  if(!gmail(exact))return fail("GMAIL_OWNER_REQUIRED");
  if(c.scope==="self")return exact;
  try{const o=JSON.parse(bounded(join(c.dataDir,"gmail-owner.json"),512,0o600).toString("utf8"));
    if(!o||Object.keys(o).join()!=="address"||!gmail(o.address))return fail("GMAIL_OWNER_REQUIRED");if(o.address!==exact)return fail("GMAIL_OWNER_MISMATCH");return o.address;
  }catch(e){if(missing(e))return fail("GMAIL_OWNER_REQUIRED");return safe(e,"GMAIL_PRIVATE_STORAGE")}
}
function connection(c:Context){
  try{const r=JSON.parse(bounded(join(c.directory,"connection.json"),512,0o600).toString("utf8"));
    if(!r||Object.keys(r).sort().join()!==(c.scope==="self"?"address,helperDigest,scope,version":"address,helperDigest,version")||(c.scope==="self"&&r.scope!=="self")||r.version!==1||!gmail(r.address)||typeof r.helperDigest!=="string"||!/^[a-f0-9]{64}$/.test(r.helperDigest))return fail("GMAIL_PRIVATE_STORAGE");
    if(r.address!==owner(c))return fail("GMAIL_OWNER_MISMATCH");return r as {address:string;helperDigest:string;version:1};
  }catch(e){if(missing(e))return fail("GMAIL_SETUP_REQUIRED");return safe(e,"GMAIL_PRIVATE_STORAGE")}
}
export function gmailSelfConnectionPresent(dataDir:string):boolean{
  if(!local())return false;try{connection(location(dataDir,false,"self"));return true}catch{return false}
}
export function gmailConnectionPresent(dataDir:string):boolean{
  if(!local())return false;try{connection(location(dataDir,false));return true}catch{return false}
}
function metadata(c:Context,address:string,digest:string){
  const dest=join(c.directory,"connection.json"),temp=join(c.directory,".meta-"+randomBytes(16).toString("hex"));
  let fd:number|undefined,created=false;
  try{
    try{bounded(dest,512,0o600)}catch(e){if(!missing(e))throw e}
    fd=openSync(temp,F.O_WRONLY|F.O_EXCL|F.O_CREAT|F.O_NOFOLLOW,0o600);created=true;
    writeFileSync(fd,JSON.stringify({version:1,address,helperDigest:digest,...(c.scope==="self"?{scope:"self"}:{})}));fsyncSync(fd);closeSync(fd);fd=undefined;
    renameSync(temp,dest);created=false;
  }catch(e){return safe(e,"GMAIL_PRIVATE_STORAGE")}
  finally{if(fd!==undefined)closeSync(fd);if(created)try{unlinkSync(temp)}catch{}}
}
const compile=async(src:string,output:string,scope:Scope)=>new Promise<void>((ok,no)=>{
  const child=spawn("/usr/bin/xcrun",["swiftc","-O",...(scope==="self"?["-D","AVM_GMAIL_SELF"]:[]),"-framework","Security","-framework","LocalAuthentication",src,"-o",output],{shell:false,stdio:"ignore",timeout:90_000});
  child.once("error",()=>no(new GmailCredentialError("GMAIL_KEYCHAIN_UNAVAILABLE")));child.once("close",n=>n===0?ok():no(new GmailCredentialError("GMAIL_KEYCHAIN_UNAVAILABLE")));
});
async function ensureHelper(c:Context,dep:Adapter){
  try{
    const bytes=bounded(c.helper,8*1024*1024,0o700);const m=connection(c);
    if(cryptoHash(bytes)!==m.helperDigest) return fail("GMAIL_PRIVATE_STORAGE");return m.helperDigest;
  }catch(e){
    // A canceled first setup may leave a compiled helper but NO usable connection
    // receipt. Never execute that orphan. Recompile the fixed project source and
    // atomically replace it; no mailbox or Keychain access is involved.
    if(!missing(e)&&!(e instanceof GmailCredentialError&&e.code==="GMAIL_SETUP_REQUIRED"))return safe(e,"GMAIL_PRIVATE_STORAGE");
  }
  const temp=join(c.directory,".native-"+randomBytes(16).toString("hex"));
  try{
    const src=lstatSync(source);if(!src.isFile()||(src.mode&0o022)!==0||src.size>32000)return fail("GMAIL_PRIVATE_STORAGE");
    await (dep.build??compile)(source,temp,c.scope);const st=lstatSync(temp);if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid?.())return fail("GMAIL_PRIVATE_STORAGE");
    chmodSync(temp,0o700);const digest=cryptoHash(bounded(temp,8*1024*1024,0o700));renameSync(temp,c.helper);return digest;
  }finally{try{unlinkSync(temp)}catch{}}
}
// Child stdout is a private bounded pipe and is never printed. stdin carries
// only the App Password for set; native independently verifies the owner record.
const invoke=async(binary:string,op:"get"|"set",input:Buffer)=>new Promise<Buffer>((ok,no)=>{
  const child=spawn(binary,[op],{shell:false,stdio:["pipe","pipe","ignore"],timeout:20_000,killSignal:"SIGKILL",env:{PATH:"/usr/bin:/bin"}});
  const cap=Buffer.alloc(32);let n=0,tooLarge=false;
  child.stdout.on("data",(chunk:Buffer)=>{if(n+chunk.length>cap.length){tooLarge=true;child.kill("SIGKILL")}else{chunk.copy(cap,n);n+=chunk.length}chunk.fill(0)});
  child.once("error",()=>{cap.fill(0);no(new GmailCredentialError("GMAIL_KEYCHAIN_UNAVAILABLE"))});
  child.once("close",code=>{if(code===0&&!tooLarge){const result=Buffer.from(cap.subarray(0,n));cap.fill(0);ok(result)}
    else{cap.fill(0);no(new GmailCredentialError(code===3?"GMAIL_SETUP_REQUIRED":code===4?"GMAIL_KEYCHAIN_DENIED":code===6?"GMAIL_OWNER_MISMATCH":"GMAIL_KEYCHAIN_UNAVAILABLE"))}});
  child.stdin.on("error",()=>{});child.stdin.end(input);
});
const goodPass=(b:Buffer)=>b.length===16&&b.every(n=>n>=48&&n<=57||n>=65&&n<=90||n>=97&&n<=122);
type Connect={dataDir:string;address:string;readPassword:()=>Promise<Buffer>};
export function connectGmail(o:Connect,dep?:Adapter){return connectScoped(o,"dotmail",dep)}
export function connectGmailSelf(o:Connect,dep?:Adapter){return connectScoped(o,"self",dep)}
async function connectScoped(o:Connect,scope:Scope,dep?:Adapter):Promise<void>{
  if(!local(dep)||(PORTABLE_TEST_MODE&&(!dep?.invoke||!dep?.build)))return fail("GMAIL_LOCAL_ONLY");if(!gmail(o.address))return fail("GMAIL_OWNER_MISMATCH");
  const c=location(o.dataDir,true,scope);if(owner(c)!==o.address)return fail("GMAIL_OWNER_MISMATCH");
  const lock=join(c.directory,".setup-lock");let lockFd:number;
  try{lockFd=openSync(lock,F.O_CREAT|F.O_EXCL|F.O_NOFOLLOW|F.O_WRONLY,0o600)}catch(e){return fail((e as NodeJS.ErrnoException)?.code==="EEXIST"?"GMAIL_SETUP_BUSY":"GMAIL_PRIVATE_STORAGE")}
  let secret:Buffer|undefined;
  try{
    const digest=await ensureHelper(c,dep??{});if(owner(c)!==o.address)return fail("GMAIL_OWNER_MISMATCH");
    secret=await o.readPassword();if(!Buffer.isBuffer(secret)||!goodPass(secret))return fail("GMAIL_PASSWORD_FORMAT");
    if(owner(c)!==o.address)return fail("GMAIL_OWNER_MISMATCH");
    const frame=Buffer.concat([Buffer.from(o.address+"\n","ascii"),secret]);let receipt:Buffer|undefined;
    try{receipt=await (dep?.invoke??invoke)(c.helper,"set",frame);if(receipt.length!==0)return fail("GMAIL_KEYCHAIN_UNAVAILABLE")}
    finally{frame.fill(0);receipt?.fill(0)}
    metadata(c,o.address,digest);
  }catch(e){return safe(e,"GMAIL_KEYCHAIN_UNAVAILABLE")}
  finally{secret?.fill(0);closeSync(lockFd);try{unlinkSync(lock)}catch{}}
}
export function getGmailCredentials(dataDir:string,dep?:Adapter){return getScoped(dataDir,"dotmail",dep)}
export function getGmailSelfCredentials(dataDir:string,dep?:Adapter){return getScoped(dataDir,"self",dep)}
async function getScoped(dataDir:string,scope:Scope,dep?:Adapter):Promise<{address:string;appPassword:string}>{
  if(!local(dep)||(PORTABLE_TEST_MODE&&!dep?.invoke))return fail("GMAIL_LOCAL_ONLY");
  const c=location(dataDir,false,scope),r=connection(c);
  try{
    if(cryptoHash(bounded(c.helper,8*1024*1024,0o700))!==r.helperDigest)return fail("GMAIL_PRIVATE_STORAGE");
    const bytes=await (dep?.invoke??invoke)(c.helper,"get",Buffer.from(r.address+"\n","ascii"));
    try{if(!goodPass(bytes))return fail("GMAIL_KEYCHAIN_UNAVAILABLE");if(owner(c)!==r.address)return fail("GMAIL_OWNER_MISMATCH");return {address:r.address,appPassword:bytes.toString("ascii")}}
    finally{bytes.fill(0)}
  }catch(e){return safe(e,"GMAIL_KEYCHAIN_UNAVAILABLE")}
}
