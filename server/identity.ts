import { constants as F, closeSync,lstatSync,fstatSync,openSync,readSync } from "node:fs";
import { dirname,resolve,join,isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
export type PortableIdentity=Readonly<{gmailOwner:string;dotAddress:string;graphOwner:string}>;
export const DATA_DIR=resolve(process.env.AVM_DATA_DIR||fileURLToPath(new URL("../.data/",import.meta.url)));
export const PORTABLE_TEST_MODE=process.env.AVM_PORTABLE_TEST==="1";
// Explicit isolated test seam only. Production launcher and actual mail adapters refuse this mode.
const synthetic:PortableIdentity=Object.freeze({gmailOwner:"avm.qa.owner.000000000@gmail.com",dotAddress:"avm-qa.invalid@dotmail.com",graphOwner:"avm-qa@example.invalid"});
const simple=(v:unknown,domain:string):v is string=>typeof v==="string"&&v.length<=254&&!/[^\x21-\x7e]/.test(v)&&v===v.toLowerCase()&&v.endsWith("@"+domain)&&/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(v.slice(0,-domain.length-1))&&!v.slice(0,-domain.length-1).includes("..");
export const validGmail=(v:unknown):v is string=>simple(v,"gmail.com")&&!/[_-]/.test((v as string).split("@")[0]);
export const validDotAddress=(v:unknown):v is string=>simple(v,"dotmail.com");
const general=(v:unknown):v is string=>typeof v==="string"&&v.length<=254&&!/[^\x21-\x7e]/.test(v)&&/^[a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(v)&&!v.includes("..")&&v.split("@")[1].split(".").every(part=>part.length>0&&part.length<=63&&!part.startsWith("-")&&!part.endsWith("-"));
export function parseIdentity(input:unknown):PortableIdentity|null{
 if(!input||typeof input!=="object"||Array.isArray(input))return null;
 const x=input as Record<string,unknown>;if(Object.keys(x).sort().join()!=="dotAddress,gmailOwner,graphOwner,version"||x.version!==1||!validGmail(x.gmailOwner)||!validDotAddress(x.dotAddress)||(x.graphOwner!==null&&!general(x.graphOwner)))return null;
 return Object.freeze({gmailOwner:x.gmailOwner,dotAddress:x.dotAddress,graphOwner:x.graphOwner===null?"":x.graphOwner as string});
}
export function readIdentityAt(dir:string):PortableIdentity|null{
 if(PORTABLE_TEST_MODE)return synthetic;
 let fd:number|undefined;
 try{
  if(!isAbsolute(dir)||resolve(dir)!==dir||dir===dirname(dir))return null;
  for(let cur=dirname(dir);;cur=dirname(cur)){if(!lstatSync(cur).isDirectory())return null;if(cur===dirname(cur))break;}
  const st=lstatSync(dir);if(!st.isDirectory()||!process.getuid||st.uid!==process.getuid()||(st.mode&0o7777)!==0o700)return null;
  fd=openSync(join(dir,"identity.json"),F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK);
  const meta=fstatSync(fd);if(!meta.isFile()||meta.uid!==process.getuid()||meta.nlink!==1||(meta.mode&0o7777)!==0o600||meta.size<2||meta.size>4096)return null;
  const buf=Buffer.alloc(meta.size+1);let n=0;while(n<buf.length){const r=readSync(fd,buf,n,buf.length-n,null);if(!r)break;n+=r}
  return n===meta.size?parseIdentity(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(0,n)))):null;
 }catch{return null;}finally{if(fd!==undefined)closeSync(fd)}
}
const selected=readIdentityAt(DATA_DIR);
export const identityConfigured=selected!==null;
export const GMAIL_OWNER=selected?.gmailOwner??"";
export const DOT_ADDRESS=selected?.dotAddress??"";
export const GRAPH_OWNER=selected?.graphOwner??"";
