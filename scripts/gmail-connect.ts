import { constants as F, openSync } from "node:fs";
import { ReadStream } from "node:tty";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { PORTABLE_TEST_MODE } from "../server/identity.ts";
import { connectGmail, GmailCredentialError } from "../server/gmail-credentials.ts";

export async function hiddenAppPassword():Promise<Buffer>{
  if(!process.stdin.isTTY||!process.stderr.isTTY)throw new GmailCredentialError("GMAIL_PASSWORD_FORMAT");
  const tty=new ReadStream(openSync("/dev/tty",F.O_RDONLY|F.O_NOCTTY));
  return new Promise<Buffer>((ok,no)=>{
    const buffer=Buffer.alloc(16);let n=0,done=false;const old=tty.isRaw;
    const tidy=()=>{clearTimeout(timer);tty.off("data",onData);tty.off("end",cancel);tty.off("error",cancel);process.off("SIGTERM",cancel);process.off("SIGHUP",cancel);process.off("SIGINT",cancel);tty.setRawMode(old);tty.destroy();process.stderr.write("\n")};
    const cancel=()=>{if(done)return;done=true;tidy();buffer.fill(0);no(new GmailCredentialError("GMAIL_PASSWORD_FORMAT"))};
    function onData(chunk:Buffer){try{
      for(const byte of chunk){
        if(byte===13||byte===10){if(n!==16)return cancel();done=true;tidy();ok(buffer);return}
        if(byte===3||byte===27||byte===4)return cancel();
        if(byte===127||byte===8){if(n>0)buffer[--n]=0;continue}
        if(byte===32)continue;
        if(n>=16||!(byte>=48&&byte<=57||byte>=65&&byte<=90||byte>=97&&byte<=122))return cancel();
        buffer[n++]=byte;
      }
    }finally{chunk.fill(0)}}
    const timer=setTimeout(cancel,90000);
    tty.setRawMode(true);tty.on("data",onData);tty.once("end",cancel);tty.once("error",cancel);process.once("SIGTERM",cancel);process.once("SIGHUP",cancel);process.once("SIGINT",cancel);tty.resume();
    process.stderr.write("Google’ın 16 karakterli uygulama şifresini gir ve Enter’a bas (ekranda görünmez): ");
  });
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
if(process.argv.length!==3||process.argv[2]==="--help"){
  console.log("Kullanım: node scripts/gmail-connect.ts <doğrulanmış-adres@gmail.com>\nŞifreyi komuta, ortama, dosyaya veya sohbete yazma. Bu komut yalnız özel listede doğrulanmış adresi bağlar; herhangi bir e-posta göndermez veya etkin posta taşıyıcısını değiştirmez.");
  process.exitCode=process.argv[2]==="--help"?0:2;
}else if(PORTABLE_TEST_MODE||process.platform!=="darwin"||(process.env.AVM_MODE??"local")!=="local"||process.env.NODE_ENV==="production"||!process.stdin.isTTY||!process.stderr.isTTY){
  console.error("Yerel Mac Terminal’inde etkileşimli çalıştırılmalı.");process.exitCode=1;
}else{
  process.umask(0o077);const address=process.argv[2];
  try{
    await connectGmail({address,dataDir:resolve(process.env.AVM_DATA_DIR??fileURLToPath(new URL("../.data/",import.meta.url))),readPassword:async()=>{
      const confirm=createInterface({input:process.stdin,output:process.stderr,terminal:true});
      let text:string;try{text=await confirm.question("Doğrulanmış "+address+" hesabının uygulama şifresi, bu uygulamanın Mac Anahtar Zinciri kaydını oluşturacak veya değiştirecek. Onaylamak için BAGLA yaz: ")}finally{confirm.close()}
      if(text!=="BAGLA")throw new GmailCredentialError("GMAIL_KEYCHAIN_DENIED");
      return hiddenAppPassword();
    }});
    console.log("Uygulama şifresi Mac Anahtar Zinciri’ne kaydedildi. E-posta gönderilmedi; SMTP bağlantısı ve etkin taşıyıcı değiştirilmedi.");
  }catch(e){console.error("Gmail bağlantısı tamamlanmadı:",e instanceof GmailCredentialError?e.code:"GMAIL_KEYCHAIN_UNAVAILABLE");process.exitCode=1}
}

}
