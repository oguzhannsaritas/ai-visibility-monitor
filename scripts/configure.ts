// Non-secret address setup. App passwords are entered only in the separate local Keychain command.
import { constants as F,openSync,closeSync,writeFileSync,fsyncSync,lstatSync,mkdirSync } from "node:fs";
import { dirname,join } from "node:path";
import { createInterface } from "node:readline/promises";
import { DATA_DIR,PORTABLE_TEST_MODE,parseIdentity,readIdentityAt } from "../server/identity.ts";
if(process.argv[2]==="--help"){console.log("npm run configure — yerel terminalde kendi Gmail ve Dotmail adreslerini kaydet. Parola ve API key girme.");process.exit(0);}
if(PORTABLE_TEST_MODE||process.platform!=="darwin"||!process.stdin.isTTY||!process.stdout.isTTY){console.error("Kendi Mac terminalinde çalıştır. Etkileşimsiz kurulum veya test modu desteklenmez.");process.exit(1);}
if(process.argv.length!==2){console.error("Kimlikler komut argümanı olarak alınmaz. npm run configure kullan.");process.exit(1);}
process.umask(0o077);
const secure=()=>{for(let p=dirname(DATA_DIR);;p=dirname(p)){if(!lstatSync(p).isDirectory())throw Error();if(p===dirname(p))break;}try{mkdirSync(DATA_DIR,{mode:0o700})}catch(e){if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;}const a=lstatSync(DATA_DIR);if(!a.isDirectory()||a.uid!==process.getuid?.()||(a.mode&0o7777)!==0o700)throw Error();}
const target=join(DATA_DIR,"identity.json");
let rl:ReturnType<typeof createInterface>|undefined;
try {
 secure();let exists=false;try{lstatSync(target);exists=true}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
 if(exists){console.log(readIdentityAt(DATA_DIR)?"Kimlik ayarı zaten mevcut. Değişiklik yapılmadı; farklı hesap için ayrı AVM_DATA_DIR kullan.":"Eski kimlik ayarı geçersiz. Otomatik üzerine yazılmaz.");process.exitCode=1;}
 else{
  rl=createInterface({input:process.stdin,output:process.stdout});
  const gmailOwner=(await rl.question("Dot’a bağladığın kendi Gmail adresin: ")).trim().toLowerCase();
  const dotAddress=(await rl.question("Kendi Dotmail adresin (@dotmail.com): ")).trim().toLowerCase();
  const graphOwner=(await rl.question("İsteğe bağlı Microsoft e-posta adresi (boş bırakabilirsin; Graph etkin değil): ")).trim().toLowerCase()||null;
  const input={version:1,gmailOwner,dotAddress,graphOwner};
  if(!parseIdentity(input)){console.error("Adres biçimi geçersiz. Dosya oluşturulmadı.");process.exitCode=1;}
  else if((await rl.question("Bunların sana ait, izinli hesaplar olduğunu ve sabit bildirim alıcısını teyit etmek için ONAY yaz: ")).trim()!=="ONAY"){console.error("İptal edildi.");process.exitCode=1;}
  else{const fd=openSync(target,F.O_WRONLY|F.O_CREAT|F.O_EXCL|F.O_NOFOLLOW,0o600);try{writeFileSync(fd,JSON.stringify(input)+"\n",{encoding:"utf-8"});fsyncSync(fd);}finally{closeSync(fd)}console.log("Adres ayarı oluşturuldu; hiçbir posta veya giriş işlemi yapılmadı. Ardından gmail-self:connect ile kendi uygulama şifreni gizli istemde bağla ve paneli başlat.")}
 }
}catch{console.error("Özel adres dosyası güvenli biçimde oluşturulamadı. Mevcut dosyaya dokunulmadı.");process.exitCode=1;}
finally{rl?.close()}
