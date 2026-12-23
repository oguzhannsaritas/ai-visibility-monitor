import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "./store.ts";
import { ApiError, type BrowserRunner } from "./types.ts";
import {
  captureFixture,
  fixturePage,
  fixtureScript,
  fixtureStyle,
} from "../runner/fixture.ts";
import {
  authenticated,
  isLoopback,
  readiness,
  type CloudAccess,
  type readReviews,
} from "./deployment.ts";
import {DOT_MAIL_RECIPIENT,sendDotMail,diagnoseDotMail,type DotMailConfig,type DotMailDiagnosis,type DotMailOutcome} from "./dot-mail.ts";
import {identityConfigured,GMAIL_OWNER,DOT_ADDRESS} from "./identity.ts";
import {checkChatUrl,handoffText,dotMailProof} from "./dot-bridge.ts";
type LocalMailAdapter={connected:()=>boolean;send:(job:{id:string;message:string})=>Promise<DotMailOutcome>;check:()=>Promise<DotMailDiagnosis>};
type Opts = {
  dotChatUrl?:string|null;
  dotMailConfig?:DotMailConfig|null;
  graph?:LocalMailAdapter;
  gmail?:LocalMailAdapter;
  gmailSelf?:LocalMailAdapter;
  gmailDotNotice?:LocalMailAdapter;
  // Injected local no-send double for isolated tests; no HTTP control can configure a transport.
  dotMailTransport?:typeof sendDotMail;
  dotMailDiagnostic?:typeof diagnoseDotMail;
  uiMode?: "real" | "qa";
  access?: CloudAccess;
  reviews?: ReturnType<typeof readReviews>;
  port: number;
  file: string;
  workers?: boolean;
  runner?: BrowserRunner;
  webDir?: string;
};
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};
async function body(req: IncomingMessage, limit = 16384) {
  const length = Number(req.headers["content-length"]);
  if (Number.isFinite(length) && length > limit)
    throw new ApiError(413, "İstek çok büyük.");
  if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""))
    throw new ApiError(415, "JSON bekleniyor.");
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) throw new ApiError(413, "İstek çok büyük.");
    chunks.push(c);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (!data || typeof data !== "object" || Array.isArray(data)) throw Error();
    return data;
  } catch {
    throw new ApiError(400, "Geçersiz JSON nesnesi.");
  }
}
export async function startApp(o: Opts) {
  const access: CloudAccess = o.access ?? {
    mode: "local",
    bindHost: "127.0.0.1",
  };
  const reviews = o.reviews ?? [];
  let lastHealthyTick = Date.now();
  const failedLogins = new Map<string, { n: number; until: number }>();
  const qa = o.uiMode === "qa";
  const dotUrl=o.dotChatUrl?checkChatUrl(o.dotChatUrl):null;
  const store = new Store(o.file, { fixtures: qa });
  const mailConfig=o.dotMailConfig??null;
  const mailUsable=identityConfigured&&!!mailConfig&&!qa&&access.mode==="local"&&(!!o.dotMailTransport||(process.platform==="darwin"&&existsSync("/usr/bin/osascript")));
  const mailTransport=o.dotMailTransport??sendDotMail;
  const mailDiagnostic=o.dotMailDiagnostic??diagnoseDotMail;
  // Local metadata only. A GET never renews a token, opens login, or calls Microsoft.
  const local=identityConfigured&&!qa&&access.mode==="local";
  const carriers={"microsoft-graph":local?o.graph:undefined,"gmail-smtp":local?o.gmail:undefined,"gmail-self":local?o.gmailSelf:undefined,"gmail-dot-notice":local?o.gmailDotNotice:undefined};
  type MailChannel="apple-mail"|keyof typeof carriers;
  const ready=(via:MailChannel)=>{try{return via==="apple-mail"?mailUsable:carriers[via]?.connected()===true;}catch{return false;}};
  const selectChannel=(raw:unknown):MailChannel=>{if(raw===undefined||raw==="apple-mail")return "apple-mail";if(raw==="microsoft-graph"||raw==="gmail-smtp"||raw==="gmail-self"||raw==="gmail-dot-notice")return raw;throw new ApiError(400,"Bilinmeyen posta kanalı.");};
  const checks=new Map<MailChannel,Promise<DotMailDiagnosis>>();
  const webDir =
    o.webDir ?? fileURLToPath(new URL("../dist/web/", import.meta.url));
  let port = 0,
    origin = "",
    closed = false;
  const key = randomBytes(32).toString("base64url"),
    cookieName = "avm_pilot",
    workerId = randomUUID();
  const inFlight = new Set<Promise<void>>(),
    cancellers = new Set<AbortController>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const mailInFlight=new Set<Promise<unknown>>();
  const runner = o.runner ?? captureFixture;
  function json(res: ServerResponse, status: number, value: unknown) {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
    });
    res.end(JSON.stringify(value));
  }
  const server = createServer(async (req, res) => {
    try {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      );
      if (
        req.headers.host !== "127.0.0.1:" + port &&
        req.headers.host !== "localhost:" + port
      )
        throw new ApiError(403, "Yalnız yerel erişim.");
      const currentOrigin = "http://" + req.headers.host;
      if (req.headers.origin && req.headers.origin !== currentOrigin)
        throw new ApiError(403, "Farklı kaynaktan istek engellendi.");
      const url = new URL(req.url ?? "/", currentOrigin);
      if (url.origin !== currentOrigin)
        throw new ApiError(403, "Kaynak geçersiz.");
      const path = url.pathname,
        method = req.method ?? "GET";
      const get = method === "GET";
      if (!get && !["POST", "PATCH"].includes(method))
        throw new ApiError(405, "Yöntem desteklenmiyor.");
      if (get && (path === "/health" || path === "/healthz")) {
        if (access.mode === "cloud" && !isLoopback(req.socket.remoteAddress))
          throw new ApiError(404, "Bulunamadı.");
        let ready = false;
        try {
          ready =
            !closed &&
            (!qa ||
              o.workers === false ||
              Date.now() - lastHealthyTick < 30_000) &&
            store.one("SELECT 1 AS ok FROM project LIMIT 1")?.ok === 1;
        } catch {}
        json(res, ready ? 200 : 503, {
          ok: ready,
          mode: qa
            ? access.mode === "cloud"
              ? "cloud-fixture"
              : "local-fixture"
            : access.mode + "-evidence",
        });
        return;
      }
      if (
        get &&
        ["/fixture", "/fixture/client.js", "/fixture/style.css"].includes(path)
      ) {
        if (!qa || !isLoopback(req.socket.remoteAddress))
          throw new ApiError(404, "Bulunamadı.");
        const vals: Record<string, [string, () => string]> = {
          "/fixture": [mime[".html"], fixturePage],
          "/fixture/client.js": [mime[".js"], fixtureScript],
          "/fixture/style.css": [mime[".css"], fixtureStyle],
        };
        const [type, fn] = vals[path];
        res.writeHead(200, { "Content-Type": type });
        res.end(fn());
        return;
      }
      if (access.mode === "cloud") {
        const remote = req.socket.remoteAddress ?? "local",
          now = Date.now(),
          entry = failedLogins.get(remote);
        if (entry && entry.until <= now) failedLogins.delete(remote);
        else if (entry && entry.n >= 12) {
          res.setHeader("Retry-After", "60");
          throw new ApiError(429, "Bir dakika sonra yeniden deneyin.");
        }
        if (!authenticated(req.headers.authorization, access)) {
          if (req.headers.authorization) {
            if (failedLogins.size > 256)
              for (const [k, v] of failedLogins) {
                if (v.until <= now) failedLogins.delete(k);
              }
            if (failedLogins.size < 512 || failedLogins.has(remote))
              failedLogins.set(remote, {
                n: (failedLogins.get(remote)?.n ?? 0) + 1,
                until: failedLogins.get(remote)?.until ?? now + 60000,
              });
          }
          res.setHeader(
            "WWW-Authenticate",
            'Basic realm="AI Visibility Monitor", charset="UTF-8"',
          );
          throw new ApiError(401, "Operatör girişi gerekli.");
        }
        failedLogins.delete(remote);
      }
      if (path.startsWith("/api/")) {
        if (
          req.headers["sec-fetch-site"] === "cross-site" ||
          !(req.headers.cookie ?? "")
            .split(";")
            .some((x) => x.trim() === cookieName + "=" + key)
        )
          throw new ApiError(403, "Panel oturumu gerekli. Sayfayı yenileyin.");
        if (!get && req.headers["x-avm-request"] !== "local")
          throw new ApiError(403, "Yerel istek başlığı eksik.");
        if (!qa && /^\/api\/(accounts|schedules)(?:\/|$)/.test(path))
          throw new ApiError(404, "Bu işlem yok.");
        const b = get
            ? {}
            : await body(
                req,
                (path === "/api/imports" || /^\/api\/dot-jobs\/[0-9a-f-]{36}\/complete$/i.test(path)) && method === "POST"
                  ? 9 * 1024 * 1024
                  : ["/api/dot-jobs","/api/dot-jobs/mail"].includes(path) ? 128 * 1024 : 16384,
              ),
          parts = path.split("/").filter(Boolean),
          id = parts[2];
        if(parts[1]==="dot-jobs"){
          if(qa)throw new ApiError(404,"Bu işlem yok.");
          const mailIdentity=(job:Record<string,any>)=>({...job,...(["gmail-self","gmail-dot-notice"].includes(job.mailTransport)&&identityConfigured?{mailFrom:GMAIL_OWNER,mailTo:job.mailTransport==="gmail-self"?GMAIL_OWNER:DOT_ADDRESS}:{})});
          const envelope=(job:Record<string,any>)=>({job:mailIdentity(job),message:handoffText(job),chatUrl:dotUrl,...dotMailProof(job)});
          if(get&&parts.length===2){const channels={"apple-mail":mailUsable,"microsoft-graph":ready("microsoft-graph"),"gmail-smtp":ready("gmail-smtp"),"gmail-self":ready("gmail-self"),"gmail-dot-notice":ready("gmail-dot-notice")};const available=Object.values(channels).some(Boolean);json(res,200,{configured:!!dotUrl,identityConfigured,gmailOwner:identityConfigured?GMAIL_OWNER:null,mailRecipient:identityConfigured?DOT_ADDRESS:null,mailConfigured:identityConfigured&&(!!mailConfig||available),mailAvailable:available,mailChannels:channels,jobs:store.listDotJobs().map(mailIdentity)});return;}
          if(method==="POST"&&path==="/api/dot-jobs/mail-check"){
            if(closed||req.headers.origin!==currentOrigin)throw new ApiError(403,"Hazırlık kontrolü yalnız yerel panelden istenebilir.");
            if(b.confirmCheck!==true||Object.keys(b).some(k=>!["confirmCheck","transport"].includes(k)))throw new ApiError(400,"Yalnız açık gönderimsiz kontrol kabul edilir.");
            const via=selectChannel(b.transport);
            if(!ready(via)){json(res,200,{ready:false,code:via==="microsoft-graph"?"GRAPH_AUTH_REQUIRED":(via==="gmail-smtp"||via==="gmail-self"||via==="gmail-dot-notice")?"GMAIL_CONFIG":"NOT_CONFIGURED",stage:"CONFIG"});return;}
            // Strictly separate read-only adapter: no draft creation, address recipients, message access, or send.
            let active=checks.get(via);if(!active){active=via==="apple-mail"?mailDiagnostic(mailConfig):carriers[via]!.check();checks.set(via,active);mailInFlight.add(active);}
            try{
              const x=await active;
              const safe=(v:unknown,max:number)=>typeof v==="string"&&v.length<=max&&/^[A-Z_0-9]+$/.test(v);
              const diagnosis={ready:x.ready===true,code:safe(x.code,64)?x.code:"UNKNOWN",stage:safe(x.stage,32)?x.stage:"UNKNOWN",...(Number.isSafeInteger(x.number)&&Math.abs(x.number!)<=2147483647?{number:x.number}:{})};
              json(res,200,diagnosis);
            }catch{json(res,200,{ready:false,code:"CHECK_UNAVAILABLE",stage:"PREPARE"});}
            finally{mailInFlight.delete(active);if(checks.get(via)===active)checks.delete(via);}
            return;
          }
          if(method==="POST"&&path==="/api/dot-jobs/mail"){
            const via=selectChannel(b.transport);
            if(!ready(via))throw new ApiError(503,via==="microsoft-graph"?"Microsoft Graph bağlı değil. E-posta gönderilmedi.":(via==="gmail-smtp"||via==="gmail-self"||via==="gmail-dot-notice")?"Bağlanan kişisel Gmail hesabı ve Anahtar Zinciri bağlantısı gerekli. E-posta gönderilmedi.":"Apple Mail yerel göndericisi hazır değil. E-posta gönderilmedi.");
            if(closed||req.headers.origin!==currentOrigin)throw new ApiError(403,"E-posta yalnız açık yerel panelden istenebilir.");
            if(b.confirmSend!==true||Object.keys(b).some(k=>!["platform","accountLabel","promptText","requestKey","confirmSend","transport"].includes(k)))throw new ApiError(400,"Yalnız belirtilen iş ve sabit alıcıya açık gönderim kabul edilir.");
            const {job,invoke}=store.reserveDotMail(b,via);
            // Persist a single attempt BEFORE calling the external application. Replay never submits twice.
            if(!invoke){json(res,200,envelope(job));return;}
            const work=(async()=>{
              try{
                const proof=dotMailProof(job);if(!proof.mailBody)return store.finishDotMail(job.id,"unsent","INVALID_MARKER");
                const message={id:job.id,message:proof.mailBody};
                const outcome=via==="apple-mail"?await mailTransport(message,mailConfig):await carriers[via]!.send(message);
                const mark=outcome.state==="submitted"||outcome.state==="unsent"?outcome.state:"uncertain";
                return store.finishDotMail(job.id,mark,outcome.code);
              }catch{return store.finishDotMail(job.id,"uncertain","MAIL_TRANSPORT");}
            })();mailInFlight.add(work);
            try{json(res,200,envelope(await work));}finally{mailInFlight.delete(work);}
            return;
          }
          if(get&&parts.length===3){json(res,200,envelope(store.getDotJob(id)));return;}
          if(method==="POST"&&parts.length===2){
            if(!dotUrl)throw new ApiError(503,"Özel Dot sohbeti bu panelde yapılandırılmamış.");
            const saved=store.createDotJob(b);json(res,saved.duplicate?200:201,envelope(saved.job));return;
          }
          if(method==="POST"&&parts.length===4){
            if(parts[3]==="claim"){if(access.mode!=="local"||Object.keys(b).some(k=>!["mailMarker","mailTransport"].includes(k))||!Object.hasOwn(b,"mailMarker"))throw new ApiError(400,"Yerel iş işareti gerekir.");const result=store.claimSelfJob(id,b.mailMarker,b.mailTransport);json(res,200,{job:result.job,claimed:result.claimed});return;}
            if(parts[3]==="sent"){json(res,200,{job:store.markDotSent(id)});return;}
            if(parts[3]==="block"){json(res,200,{job:store.blockDotJob(id,b.reason)});return;}
            if(parts[3]==="complete"){
              const controller=new AbortController(),onClose=()=>{if(!res.writableEnded)controller.abort();};res.once("close",onClose);
              try{json(res,200,{job:await store.completeDotJob(id,b,controller.signal)});}finally{res.off("close",onClose);}return;
            }
          }
          throw new ApiError(404,"İş yolu bulunamadı.");
        }
        if (get && path === "/api/state") {
          json(res, 200, {
            ...store.state(url.searchParams.get("cohort") || undefined),
            runtime: {
              mode: access.mode,
              uiMode: qa ? "qa" : "real",
              source: qa ? "fixture" : "operator_import",
            },
            providers: readiness(reviews),
          });
          return;
        }
        if (get && path === "/api/readiness") {
          json(res, 200, {
            mode: access.mode,
            automatedLiveAdapters: 0,
            providers: readiness(reviews),
          });
          return;
        }
        if (method === "POST" && path === "/api/imports") {
          const controller = new AbortController();
          const onClose = () => {
            if (!res.writableEnded) controller.abort();
          };
          res.once("close", onClose);
          try {
            const result = await store.importEvidenceAsync(
              b,
              controller.signal,
            );
            json(res, result.duplicate ? 200 : 201, result);
          } finally {
            res.off("close", onClose);
          }
          return;
        }
        if (method === "POST" && path === "/api/prompts") {
          json(res, 201, store.prompt(b));
          return;
        }
        if (
          method === "PATCH" &&
          parts.length === 3 &&
          parts[1] === "prompts"
        ) {
          json(res, 200, store.prompt(b, id));
          return;
        }
        if (method === "POST" && path === "/api/entities") {
          json(res, 201, store.entity(b));
          return;
        }
        if (method === "POST" && path === "/api/accounts") {
          json(res, 201, store.account(b));
          return;
        }
        if (
          method === "POST" &&
          parts.length === 4 &&
          parts[1] === "accounts" &&
          parts[3] === "resume"
        ) {
          json(res, 200, store.resume(id));
          return;
        }
        if (method === "POST" && path === "/api/schedules") {
          json(res, 201, store.schedule(b));
          return;
        }
        if (
          method === "PATCH" &&
          parts.length === 3 &&
          parts[1] === "schedules"
        ) {
          json(res, 200, store.toggle(id, b.enabled));
          return;
        }
        if (
          method === "POST" &&
          parts.length === 4 &&
          parts[1] === "schedules" &&
          parts[3] === "run"
        ) {
          const replay = req.headers["idempotency-key"];
          if (Array.isArray(replay))
            throw new ApiError(400, "Tek anahtar bekleniyor.");
          json(res, 202, store.manual(id, replay));
          return;
        }
        if (get && parts.length === 3 && parts[1] === "runs") {
          json(res, 200, store.detail(id));
          return;
        }
        if (get && parts.length === 3 && parts[1] === "artifacts") {
          const a =
            store.one(
              "SELECT bytes,mime FROM operator_images WHERE id=?",
              id,
            ) ??
            (qa
              ? store.one("SELECT bytes,mime FROM artifacts WHERE id=?", id)
              : undefined);
          if (!a) throw new ApiError(404, "Görüntü yok.");
          res.writeHead(200, {
            "Content-Type":
              a.mime === "image/jpeg" ? "image/jpeg" : "image/png",
          });
          res.end(Buffer.from(a.bytes));
          return;
        }
        throw new ApiError(404, "API yolu bulunamadı.");
      }
      if (!get) throw new ApiError(405, "Yalnız okuma.");
      let asset: string;
      if (path === "/") {
        asset = resolve(webDir, "index.html");
        res.setHeader(
          "Set-Cookie",
          cookieName + "=" + key + "; Path=/; HttpOnly; SameSite=Strict",
        );
      } else if (
        /^\/assets\/[\w.-]+$/.test(path) ||
        /^\/[\w-]+\.(?:svg|ico|png)$/.test(path)
      )
        asset = resolve(webDir, "." + path);
      else throw new ApiError(404, "Sayfa bulunamadı.");
      if (!existsSync(asset) || !statSync(asset).isFile())
        throw new ApiError(
          path === "/" ? 503 : 404,
          path === "/"
            ? "Arayüz henüz derlenmedi. npm run build çalıştırın."
            : "Dosya bulunamadı.",
        );
      res.writeHead(200, {
        "Content-Type": mime[extname(asset)] ?? "application/octet-stream",
      });
      res.end(readFileSync(asset));
    } catch (e) {
      if (!res.headersSent)
        json(res, e instanceof ApiError ? e.status : 500, {
          error: e instanceof ApiError ? e.message : "İşlem tamamlanamadı.",
        });
      else res.end();
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  try {
    await new Promise<void>((ok, no) => {
      server.once("error", no);
      server.listen(o.port, access.bindHost, () => {
        server.off("error", no);
        ok();
      });
    });
  } catch (e) {
    store.close();
    throw e;
  }
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Port alınamadı.");
  port = address.port;
  // Reconcile only after successful bind; a second process cannot change the live owner’s claim on port conflict.
  if(!qa)store.recoverDotMail();
  origin = "http://127.0.0.1:" + port;
  function pump() {
    if (closed) return;
    try {
      store.tick();
      lastHealthyTick = Date.now();
      while (inFlight.size < 2) {
        const job = store.claim(workerId);
        if (!job) break;
        const controller = new AbortController();
        cancellers.add(controller);
        const timeout = setTimeout(() => controller.abort(), 60000);
        const work = (async () => {
          try {
            const result = await runner({
              origin,
              expectedPort: port,
              prompt: job.prompt,
              accountId: job.accountId,
              scenario: job.scenario,
              signal: controller.signal,
              onStage: (state) => store.stage(job.id, state),
            });
            if (controller.signal.aborted)
              throw Object.assign(Error(), { code: "TIMED_OUT" });
            store.success(job.id, result);
          } catch (e) {
            const code = closed
              ? "INTERRUPTED"
              : controller.signal.aborted
                ? "TIMED_OUT"
                : String((e as { code?: string })?.code ?? "FAILED");
            store.fail(job.id, code);
          } finally {
            clearTimeout(timeout);
            cancellers.delete(controller);
          }
        })();
        inFlight.add(work);
        void work.finally(() => inFlight.delete(work)).catch(() => {});
      }
    } catch (e) {
      console.error(
        "Kuyruk adımı tamamlanamadı:",
        e instanceof Error ? e.name : "Hata",
      );
    }
  }
  if (qa && o.workers !== false) {
    timer = setInterval(pump, 750);
  }
  async function close() {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    for (const c of cancellers) c.abort();
    await Promise.allSettled([...inFlight,...mailInFlight]);
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    });
    store.close();
  }
  return { origin, port, store, pump, close };
}
