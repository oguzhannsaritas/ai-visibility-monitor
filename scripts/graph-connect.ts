import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connectGraph, GraphAuthError } from "../server/graph-auth.ts";

const args=process.argv.slice(2);
if(args.length!==1||args[0]==="--help"){
  console.log("Kullanım: node scripts/graph-connect.ts <Microsoft public client ID>\nKişisel hesapları destekleyen Mobile/Desktop uygulamasında http://localhost dönüş adresi kayıtlı olmalı. İzinler: User.Read, Mail.Send, offline_access. Parola veya istemci sırrı girmeyin. Bu işlem ileti göndermez ve etkin taşıyıcıyı değiştirmez.");
  process.exitCode=args[0]==="--help"?0:2;
}else if(process.platform!=="darwin"||(process.env.AVM_MODE??"local")!=="local"||process.env.NODE_ENV==="production"){
  console.error("Graph bağlantısını yerel Mac’te başlatın.");process.exitCode=1;
}else{
  process.umask(0o077);
  try{
    const dataDir=resolve(process.env.AVM_DATA_DIR??fileURLToPath(new URL("../.data/",import.meta.url)));
    await connectGraph({clientId:args[0],dataDir,openBrowser:(loginUrl)=>new Promise<void>((ok,no)=>{
      console.log("Microsoft girişini açıyorum. Hesabı ve izinleri tarayıcıda kontrol edin; kodu terminale yazmayın.");
      const child=spawn("/usr/bin/open",[loginUrl],{shell:false,stdio:"ignore"});child.once("error",no);child.once("close",n=>n===0?ok():no(new Error()));
    })});
    console.log("Microsoft Graph hesabı doğrulandı. Posta taşıyıcısı değiştirilmedi ve e-posta gönderilmedi.");
  }catch(e){console.error("Graph bağlantısı tamamlanmadı:",e instanceof GraphAuthError?e.code:"GRAPH_AUTH_UNAVAILABLE");process.exitCode=1}
}
