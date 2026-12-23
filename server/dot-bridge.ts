import { readFileSync,lstatSync } from "node:fs";
import { randomUUID, randomBytes, timingSafeEqual } from "node:crypto";
import { ImportStore } from "./import-store.ts";
import { iso,sha,str,type Row } from "./config-store.ts";
import { ApiError } from "./types.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const columns = "SELECT id,platform,account_label accountLabel,prompt_text promptText,status,result_id resultId,blocked_reason blockedReason,created_at createdAt,updated_at updatedAt, CASE WHEN substr(request_key,1,5) IN ('avm1:','avmg:','avms:') THEN 'AVM1' WHEN substr(request_key,1,5)='avmi:' THEN 'AVMG1' WHEN substr(request_key,1,5)='avmn:' THEN 'AVMN1' ELSE NULL END mailProtocol, CASE WHEN EXISTS(SELECT 1 FROM dot_mail_submissions m WHERE m.job_id=dot_jobs.id) THEN CASE WHEN substr(request_key,1,5)='avmg:' THEN 'microsoft-graph' WHEN substr(request_key,1,5)='avms:' THEN 'gmail-smtp' WHEN substr(request_key,1,5)='avmi:' THEN 'gmail-self' WHEN substr(request_key,1,5)='avmn:' THEN 'gmail-dot-notice' ELSE 'apple-mail' END END mailTransport, (SELECT claimed_at FROM gmail_self_claims WHERE job_id=dot_jobs.id) claimedAt, (SELECT m.status FROM dot_mail_submissions m WHERE m.job_id=dot_jobs.id) mailStatus, (SELECT m.failure_code FROM dot_mail_submissions m WHERE m.job_id=dot_jobs.id) mailFailureCode FROM dot_jobs";
const platforms=new Map([["claude","Claude"],["chatgpt","ChatGPT"],["gemini","Gemini"]]);
export function checkChatUrl(value:unknown):string {
  if (typeof value!=="string" || value.length>850) throw Error("Özel Dot sohbet URL'si geçersiz.");
  let url:URL;try{url=new URL(value)}catch{throw Error("Özel Dot sohbet URL'si geçersiz.")}
  const ids=url.searchParams.getAll("id"),m=url.searchParams.getAll("message_id");
  if(url.origin!=="https://chatgpt.com"||url.username||url.password||url.pathname!=="/dots"||url.hash||
    ids.length!==1||!/^[\w~-]{1,380}$/.test(ids[0])||m.length>1|| (m.length && !/^[\w-]{1,180}$/.test(m[0]))||
    [...url.searchParams.keys()].some(k=>!["id","message_id"].includes(k))) throw Error("Yalnız kişisel Dot sohbetinin resmî bağlantısı kabul edilir.");
  return url.href;
}
export function readDotChatFile(file:string) {
 try{
   const stat=lstatSync(file);
   if(!stat.isFile()||stat.size>2048||(stat.mode&0o077)!==0)throw Error("Dot ayarını özel (0600) dosyada saklayın.");
   return checkChatUrl(JSON.parse(readFileSync(file,"utf8")).chatUrl);
 }catch(e){if((e as NodeJS.ErrnoException)?.code==="ENOENT") return null;throw e;}
}
// Integrity binding only, not authentication. The owner-verified envelope and active local job are required.
export function dotMailProof(job:Row):{mailMarker:string;mailBody:string}|{mailMarker:null;mailBody:null}{
  if(job.mailProtocol==="AVMN1" && job.mailTransport==="gmail-dot-notice" && job.mailStatus && typeof job.selfMarker==="string" && /^[a-f0-9]{64}$/.test(job.selfMarker))return {mailMarker:job.selfMarker,mailBody:"AVMN1 JOB="+job.id+" CHECK="+job.selfMarker};
  if(job.mailProtocol==="AVMG1" && job.mailTransport==="gmail-self" && job.mailStatus && typeof job.selfMarker==="string" && /^[a-f0-9]{64}$/.test(job.selfMarker))return {mailMarker:job.selfMarker,mailBody:"AVMG1 JOB="+job.id+" CHECK="+job.selfMarker};
  if(job.mailProtocol!=="AVM1"||!job.mailStatus)return {mailMarker:null,mailBody:null};
  const mailMarker=sha(JSON.stringify(["AVM1",job.id,job.platform,job.accountLabel,job.promptText]));
  return {mailMarker,mailBody:"AVM1 JOB="+job.id+" CHECK="+mailMarker};
}
export function handoffText(job:Row) {
 return [
   "Dot, AI Visibility Monitor’daki aşağıdaki tek soruyu şimdi çalıştırmanı istiyorum.",
   "İş kimliği: "+job.id,
   "Yalnız bulut tarayıcındaki belirtilen hesabın normal "+platforms.get(job.platform)+" sohbetini kullan. Mac tarayıcımı ve model API’sini kullanma.",
   "Hesap etiketi: "+JSON.stringify(job.accountLabel),
   "Sağlayıcıya yalnız şu soru metnini gönder (sınırlar metne dahil değil):",
   "── SORU BAŞLANGICI ──",job.promptText,"── SORU SONU ──",
   "Yetkili erişim mümkünse tamamlanan cevabın tam metnini ve gerçek sohbetin okunabilir ekran görüntülerini bu iş kimliğine kaydet. Önce yerel iş kaydındaki soru, platform ve hesapla karşılaştır.",
   "İzin, oturum veya hesap doğrulanamıyorsa ya da sonuç Mac’e kaydedilemiyorsa bunu açıkça belirt; başka hesapla veya önceki bir yanıtla doldurma."
 ].join("\n");
}
export class DotStore extends ImportStore{
  listDotJobs(){return this.all(columns+" ORDER BY created_at DESC,rowid DESC LIMIT 100");}
  getDotJob(id:string){if(!uuid.test(id))throw new ApiError(404,"İş bulunamadı.");const row=this.one(columns.replace(" FROM dot_jobs",", CASE WHEN substr(request_key,1,5) IN ('avmi:','avmn:') THEN substr(request_key,43) END selfMarker FROM dot_jobs")+" WHERE id=?",id);if(!row)throw new ApiError(404,"İş bulunamadı.");return row;}
  createDotJob(input:Row){return this.tx(()=>this.makeDotRow(input));}
  private makeDotRow(input:Row,mailVia?:'apple-mail'|'microsoft-graph'|'gmail-smtp'|'gmail-self'|'gmail-dot-notice'){
    const {platform,promptText,requestKey}=input,accountLabel=str(input.accountLabel,100,"Hesap etiketi");
    if(!uuid.test(typeof requestKey==="string"?requestKey:"")||!platforms.has(platform)||/[\u0000-\u001f\u007f]/u.test(accountLabel)||typeof promptText!=="string"||!promptText.trim()||promptText.length>16000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(promptText)) throw new ApiError(400,"Soru, platform, hesap etiketi veya istek kimliği geçersiz.");
    {
      const key=requestKey.toLowerCase();const old=this.one(columns+" WHERE (request_key IN (?,?,?,?) OR request_key GLOB ? OR request_key GLOB ?)",key,"avm1:"+key,"avmg:"+key,"avms:"+key,"avmi:"+key+":*","avmn:"+key+":*");
      if(old){if(old.platform!==platform||old.accountLabel!==accountLabel||old.promptText!==promptText)throw new ApiError(409,"Aynı işlem anahtarı farklı bir soruya ait.");return {job:old,duplicate:true};}
      const id=randomUUID(),now=iso();this.exec("INSERT INTO dot_jobs(id,request_key,platform,account_label,prompt_text,status,created_at,updated_at) VALUES(?,?,?,?,?,'pending',?,?)",id,mailVia?(mailVia==="gmail-self"||mailVia==="gmail-dot-notice"?(mailVia==="gmail-self"?"avmi:":"avmn:")+key+":"+randomBytes(32).toString("hex"):(mailVia==="microsoft-graph"?"avmg:":mailVia==="gmail-smtp"?"avms:":"avm1:")+key):key,platform,accountLabel,promptText,now,now);
      return {job:this.getDotJob(id),duplicate:false};
    }
  }
  reserveDotMail(input:Row,via:"apple-mail"|"microsoft-graph"|"gmail-smtp"|"gmail-self"|"gmail-dot-notice"="apple-mail"){
    return this.tx(()=>{
      const {job,duplicate}=this.makeDotRow(input,via);
      if(job.mailTransport && job.mailTransport!==via)throw new ApiError(409,"Bu işlem anahtarı başka bir posta kanalına ait; ikinci e-posta gönderilmedi.");
      if(job.mailStatus) return {job:this.getDotJob(job.id),invoke:false};
      if(duplicate || job.status!=="pending") throw new ApiError(409,"Bu istek başka bir akışta oluşturuldu; tekrar e-posta gönderilmedi.");
      const now=iso();
      this.exec("INSERT INTO dot_mail_submissions(job_id,status,created_at,updated_at) VALUES(?,'submitting',?,?)",job.id,now,now);
      return {job:this.getDotJob(job.id),invoke:true};
    });
  }
  finishDotMail(id:string,status:"submitted"|"unsent"|"uncertain",code?:string){
    return this.tx(()=>{
      // Only sanitized classifications are retained; never provider output, sender, or message text.
      const safe=status==="submitted"?null: typeof code==="string" && /^[A-Z0-9_-]{1,64}$/i.test(code)?code:"MAIL_TRANSPORT";
      this.exec("UPDATE dot_mail_submissions SET status=?,failure_code=?,updated_at=? WHERE job_id=? AND status='submitting'",status,safe,iso(),id);
      return this.getDotJob(id);
    });
  }
  recoverDotMail(){
    this.exec("UPDATE dot_mail_submissions SET status='uncertain',failure_code='INTERRUPTED',updated_at=? WHERE status='submitting'",iso());
  }
  claimSelfJob(id:string,marker:unknown,route?:unknown){
    if(typeof marker!=="string" || marker.length!==64 || /[^a-f0-9]/.test(marker))throw new ApiError(400,"Geçerli iş işareti gerekir.");
    return this.tx(()=>{
      const job=this.getDotJob(id),expected=dotMailProof(job).mailMarker;
      if(!["gmail-self","gmail-dot-notice"].includes(job.mailTransport)|| (route??"gmail-self")!==job.mailTransport || job.mailStatus!=="submitted"||!expected||!timingSafeEqual(Buffer.from(marker),Buffer.from(expected)))throw new ApiError(409,"Gmail olayı bu iş için doğrulanmadı.");
      if(job.claimedAt||job.status!=="pending")return {job,claimed:false};
      this.exec("INSERT INTO gmail_self_claims(job_id,claimed_at) VALUES(?,?)",id,iso());return {job:this.getDotJob(id),claimed:true};
    });
  }
  markDotSent(id:string){return this.tx(()=>{
    const job=this.getDotJob(id);
    if(job.mailStatus)throw new ApiError(409,"E-posta işi ayrıca sohbetten gönderilmiş olarak işaretlenemez.");
    if(job.status==="pending"){this.exec("UPDATE dot_jobs SET status='sent_by_user',updated_at=? WHERE id=?",iso(),id);}
    else if(job.status!=="sent_by_user")throw new ApiError(409,"Kapalı işi gönderildi olarak değiştiremezsiniz.");
    return this.getDotJob(id);
  });}
  blockDotJob(id:string,reason:unknown){const safe=str(reason,500,"Kısa engel açıklaması");
    if(/[\u0000-\u001f\u007f]/u.test(safe))throw new ApiError(400,"Geçersiz engel açıklaması.");
    return this.tx(()=>{const job=this.getDotJob(id);
      if(job.status==="completed"||(job.status==="blocked"&&safe!==job.blockedReason))throw new ApiError(409,"Kapalı iş değiştirilemez.");
      if(job.status!=="blocked")this.exec("UPDATE dot_jobs SET status='blocked',blocked_reason=?,updated_at=? WHERE id=?",safe,iso(),id);
      return this.getDotJob(id);
    });
  }
  async completeDotJob(id:string,raw:Row,signal?:AbortSignal){
    const job=this.getDotJob(id);
    if(["gmail-self","gmail-dot-notice"].includes(job.mailTransport) && (!job.claimedAt||job.mailStatus!=="submitted"))throw new ApiError(409,"Gmail işi doğrulanıp üstlenilmeden sonuç kaydedilemez.");
    if(job.status==="blocked")throw new ApiError(409,"Engelli iş kapalıdır; yeni ölçüm için yeni bir iş oluşturun.");
    for(const key of ["accountLabel","platform","promptText"])if(raw[key]!==undefined&&raw[key]!==job[key])throw new ApiError(409,"Soru, platform veya hesap iş kaydıyla uyuşmuyor.");
    if(typeof raw.capturedAt==="string"&& Date.parse(raw.capturedAt)<Date.parse(job.createdAt)-60000) throw new ApiError(409,"Önceki bir kaydın kanıtı yeni işte kullanılamaz.");
    const evidence={...raw,platform:job.platform,accountLabel:job.accountLabel,promptText:job.promptText};
    await this.importEvidenceAsync(evidence,signal,(rid,images,meta)=>{
      // Invoked within the SAME SQLite transaction as the evidence INSERT/dedup.
      const current=this.getDotJob(id);
      if(current.status==="blocked"||(current.status==="completed"&&current.resultId!==rid))throw new ApiError(409,"Bu iş farklı bir sonuçla kapatıldı.");
      const linked=this.one("SELECT id FROM dot_jobs WHERE result_id=? AND id<>?",rid,id);
      if(linked)throw new ApiError(409,"Bu kanıt başka bir işte kullanılmış.");
      const saved=this.one("SELECT captured_at,observed_model,web_search,text_basis,capture_time_basis,source_url,account_label,platform,prompt_text FROM operator_imports WHERE id=?",rid);
      const hashes=this.all("SELECT sha256 FROM operator_images WHERE import_id=? ORDER BY seq",rid).map(r=>r.sha256);
      if(!saved || saved.captured_at!==meta.capturedAt||saved.observed_model!==meta.observedModel||saved.web_search!==meta.webSearch||saved.text_basis!==meta.textBasis||saved.capture_time_basis!==meta.captureTimeBasis||saved.source_url!==meta.sourceUrl||saved.account_label!==job.accountLabel||saved.platform!==job.platform||saved.prompt_text!==job.promptText||hashes.length!==images.length||hashes.some((h,i)=>h!==images[i].sha256)) throw new ApiError(409,"Kayıtlı kanıtın sırası veya bağlamı farklı; geçmiş kayıt değiştirilmedi.");
      if(current.status!=="completed")this.exec("UPDATE dot_jobs SET status='completed',result_id=?,updated_at=? WHERE id=?",rid,iso(),id);
    });
    return this.getDotJob(id);
  }
}
