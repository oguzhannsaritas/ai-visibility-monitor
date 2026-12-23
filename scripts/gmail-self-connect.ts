import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connectGmailSelf, GmailCredentialError } from "../server/gmail-credentials.ts";
import { PORTABLE_TEST_MODE, readIdentityAt } from "../server/identity.ts";
import { hiddenAppPassword } from "./gmail-connect.ts";
if(process.argv.length!==3||process.argv[2]==="--help"){
  console.log("Kullanım: node scripts/gmail-self-connect.ts <kendi Gmail adresin>\nBu kurulum yalnız kendi Gmail posta kutun içindir; Dotmail’den ayrıdır. Google uygulama şifresini sadece gizli Terminal isteminde gir. Şifreyi komuta, dosyaya veya sohbete yazma. Kurulum e-posta göndermez.");
  process.exitCode=process.argv[2]==="--help"?0:2;
}else if(PORTABLE_TEST_MODE||process.platform!=="darwin"||(process.env.AVM_MODE??"local")!=="local"||process.env.NODE_ENV==="production"||!process.stdin.isTTY||!process.stderr.isTTY){
  console.error("Yerel Mac Terminal’inde etkileşimli çalıştırılmalı.");process.exitCode=1;
}else{
  process.umask(0o077);
  try{
    const dataDir=resolve(process.env.AVM_DATA_DIR??fileURLToPath(new URL("../.data/",import.meta.url)));
    const owner=readIdentityAt(dataDir)?.gmailOwner;
    if(!owner)throw new GmailCredentialError("GMAIL_OWNER_REQUIRED");
    if(process.argv[2]!==owner)throw new GmailCredentialError("GMAIL_OWNER_MISMATCH");
    await connectGmailSelf({address:process.argv[2],dataDir,readPassword:async()=>{
      console.error("Yalnız kendi "+owner+" posta kutunun kaydı oluşturulacak veya değişecek. İptal için Ctrl+C.");
      return hiddenAppPassword();
    }});
    console.log("Kişisel Gmail uygulama şifresi ayrı Mac Anahtar Zinciri kaydına yazıldı. E-posta gönderilmedi; SMTP bağlantısı henüz doğrulanmadı.");
  }catch(e){console.error("Gmail kurulumu tamamlanmadı:",e instanceof GmailCredentialError?e.code:"GMAIL_KEYCHAIN_UNAVAILABLE");process.exitCode=1}
}
