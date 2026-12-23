import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { identityConfigured,PORTABLE_TEST_MODE } from "./identity.ts";
import { loadDotMailConfig } from "./dot-mail.ts";
import { gmailSelfConnectionPresent,getGmailSelfCredentials } from "./gmail-credentials.ts";
import { sendGmailSelfMail,diagnoseGmailSelfMail,sendGmailDotNotice,diagnoseGmailDotNotice } from "./gmail-mail.ts";
import { readDotChatFile } from "./dot-bridge.ts";
import { startApp } from "./app.ts";
import { deploymentConfig, readReviews } from "./deployment.ts";
if(PORTABLE_TEST_MODE)throw Error("Test kimliği gerçek paneli başlatamaz.");
process.umask(0o077);
const access = deploymentConfig(process.env),
  reviews = readReviews(process.env.AVM_PROVIDER_REVIEW_FILE);
const dir = resolve(
  process.env.AVM_DATA_DIR ||
    fileURLToPath(new URL("../.data/", import.meta.url)),
);
mkdirSync(dir, { recursive: true, mode: 0o700 });
const port = Number(process.env.PORT ?? 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("PORT 1–65535 arası olmalı.");
const app = await startApp({
  port,
  file: resolve(dir, "monitor.sqlite"),
  access,
  dotChatUrl:readDotChatFile(resolve(dir,"dot-bridge.json")),
  dotMailConfig:identityConfigured&&access.mode==="local"&&process.platform==="darwin"?loadDotMailConfig(resolve(dir,"dot-mail.json")):null,
  // Graph is retained in source, intentionally not wired to normal runtime (no approved tenant/app).
  ...(identityConfigured&&access.mode==="local"&&process.platform==="darwin"&&process.env.NODE_ENV!=="production"?{gmailSelf:{
    connected:()=>gmailSelfConnectionPresent(dir),
    check:()=>diagnoseGmailSelfMail(()=>getGmailSelfCredentials(dir)),
    send:(job:{id:string;message:string})=>sendGmailSelfMail(job,()=>getGmailSelfCredentials(dir)),
  },gmailDotNotice:{
    connected:()=>gmailSelfConnectionPresent(dir),
    check:()=>diagnoseGmailDotNotice(()=>getGmailSelfCredentials(dir)),
    send:(job:{id:string;message:string})=>sendGmailDotNotice(job,()=>getGmailSelfCredentials(dir)),
  }}:{}),
  reviews,
});
console.log(
  (access.mode === "cloud"
    ? "AI Visibility Monitor · Özel sunucu (SSH tüneli): "
    : "AI Visibility Monitor · Gerçek kaynak paneli: ") +
    app.origin +
    "\nHesabınızda soru sorun, tam yanıtı ve orijinal görüntüleri aktarın. Durdurmak için Ctrl+C.",
);
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.once(sig, () => {
    void app.close().then(() => process.exit(0));
  });
