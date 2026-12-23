#!/usr/bin/env node
// Dot's local bridge: data goes only to the explicit loopback AVM instance.
// No provider login, browser automation, DB/archive access, saved cookies or remote requests.
import { GMAIL_OWNER,DOT_ADDRESS,identityConfigured } from "../server/identity.ts";
import { request } from "node:http";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";

const MiB = 1024 * 1024,
  UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const actions = new Set(["get", "claim", "complete", "block"]);
const rawFields = new Set([
  "platform",
  "customPlatform",
  "accountLabel",
  "promptText",
  "answerText",
  "capturedAt",
  "captureTimeBasis",
  "textBasis",
  "sourceUrl",
  "observedModel",
  "webSearch",
  "permissionConfirmed",
  "screenshots",
]);
const help =
  "Kullanım: node scripts/dot-job.mjs get|claim|complete|block <iş-UUID>\nget yerel soru/hesap bağlamını, varsa mailMarker ve mailStatus değerlerini döndürür; bir gönderim yetkisi değildir. complete ve block JSON nesnesini stdin üzerinden alır.\nAdres: http://127.0.0.1:<AVM_PORT veya PORT, varsayılan 4317>. Bulut için AVM_CLOUD_USER + AVM_PASSWORD_FILE.";
class Problem extends Error {
  constructor(code, msg, status) {
    super(msg);
    this.code = code;
    this.status = status;
  }
}
const bad = (code, msg, status) => {
  throw new Problem(code, msg, status);
};
function hostPort() {
  const raw = process.env.AVM_PORT ?? process.env.PORT ?? "4317";
  if (!/^[1-9]\d{0,4}$/.test(raw) || Number(raw) > 65535)
    bad("PORT", "AVM_PORT/PORT 1–65535 arasında bir port numarası olmalı.");
  return Number(raw);
}
async function mutationInput(action) {
  if (process.stdin.isTTY)
    bad("INPUT", "Bu işlem stdin üzerinden bir JSON nesnesi gerektirir.");
  let bytes = 0;
  const chunks = [],
    limit = ["block","claim"].includes(action) ? 4096 : 9 * MiB;
  const timer = setTimeout(
    () => process.stdin.destroy(new Error("stdin timeout")),
    30000,
  );
  timer.unref();
  try {
    for await (const part of process.stdin) {
      const b = Buffer.from(part);
      bytes += b.length;
      if (bytes > limit)
        bad("INPUT_SIZE", "JSON gövdesi bu işlem için fazla büyük.", 413);
      chunks.push(b);
    }
  } catch (e) {
    if (e instanceof Problem) throw e;
    bad("INPUT", "JSON girdisi okunamadı.");
  } finally {
    clearTimeout(timer);
  }
  let v;
  try {
    v = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    bad("INPUT", "Geçerli bir UTF-8 JSON nesnesi gerekli.");
  }
  if (!v || typeof v !== "object" || Array.isArray(v))
    bad("INPUT", "JSON nesnesi gerekli.");
  if (action === "claim") {
    if(Object.keys(v).some(k=>!["mailMarker","mailTransport"].includes(k))||(v.mailTransport!==undefined&&!["gmail-self","gmail-dot-notice"].includes(v.mailTransport))||typeof v.mailMarker!=="string"||v.mailMarker.length!==64||/[^a-f0-9]/.test(v.mailMarker))bad("INPUT","claim için 64 küçük hex mailMarker ve yeni bildirim için mailTransport gerekir.");
  } else if (action === "block") {
    if (
      Object.keys(v).length !== 1 ||
      typeof v.reason !== "string" ||
      !v.reason.trim() ||
      v.reason.length > 1000 ||
      /[\u0000-\u001f\u007f]/.test(v.reason)
    )
      bad(
        "INPUT",
        "block için kısa bir reason alanı gerekir; sır veya giriş bilgisi eklemeyin.",
      );
  } else {
    if (Object.keys(v).some((k) => !rawFields.has(k)))
      bad(
        "INPUT",
        "Desteklenmeyen kanıt alanı var. Kimlik bilgisi göndermeyin.",
      );
    if (v.permissionConfirmed !== true)
      bad(
        "PERMISSION",
        "İzin ve gizlilik kontrolü onaylanmadan kanıt gönderilemez.",
      );
    if (
      typeof v.answerText !== "string" ||
      !v.answerText.trim() ||
      !Array.isArray(v.screenshots) ||
      v.screenshots.length < 1 ||
      v.screenshots.length > 4
    )
      bad(
        "INPUT",
        "Tam yanıt ve bir ile dört orijinal PNG/JPEG görüntüsü gerekir.",
      );
    let total = 0;
    for (const x of v.screenshots) {
      if (
        !x ||
        typeof x !== "object" ||
        Array.isArray(x) ||
        Object.keys(x).some((k) => k !== "mime" && k !== "dataBase64") ||
        !["image/png", "image/jpeg"].includes(x.mime) ||
        typeof x.dataBase64 !== "string" ||
        !x.dataBase64 ||
        x.dataBase64.length % 4
      )
        bad("INPUT", "Her görsel mime ve dataBase64 alanları içermeli.");
      const s = x.dataBase64,
        n =
          (s.length / 4) * 3 - (s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0);
      if (n > 3 * MiB || (total += n) > 6 * MiB)
        bad(
          "INPUT_SIZE",
          "Görsel başına 3 MiB, toplamda 6 MiB sınırı var.",
          413,
        );
    }
  }
  return Buffer.from(JSON.stringify(v), "utf8");
}
async function authorization() {
  const path = process.env.AVM_PASSWORD_FILE,
    user = process.env.AVM_CLOUD_USER;
  if (
    !path ||
    !isAbsolute(path) ||
    !user ||
    !/^[A-Za-z0-9._-]{1,64}$/.test(user)
  )
    bad(
      "AUTH",
      "Bulut girişi için AVM_CLOUD_USER ve mutlak AVM_PASSWORD_FILE ayarlayın.",
      401,
    );
  let h;
  try {
    h = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const s = await h.stat();
    if (!s.isFile() || s.size < 32 || s.size > 1024) throw Error();
    const buf = Buffer.alloc(1025);
    const { bytesRead } = await h.read(buf, 0, buf.length, 0);
    if (bytesRead !== s.size) throw Error();
    const pass = buf.toString("utf8", 0, bytesRead).replace(/\r?\n$/, "");
    buf.fill(0);
    if (!/^[\x21-\x7e]{32,256}$/.test(pass)) throw Error();
    return "Basic " + Buffer.from(user + ":" + pass).toString("base64");
  } catch {
    bad("AUTH", "Operatör kimlik dosyası geçersiz veya okunamıyor.", 401);
  } finally {
    if (h) await h.close();
  }
}
function http(
  port,
  path,
  { method = "GET", body, auth, cookie, bootstrap = false } = {},
) {
  return new Promise((resolve, reject) => {
    const host = "127.0.0.1:" + port;
    // Use node:http with a literal IP and one direct connection, not fetch, a
    // configurable base URL or a redirect-capable cookie jar.
    const headers = {
      Host: host,
      Origin: "http://" + host,
      Accept: bootstrap ? "text/html" : "application/json",
      "X-AVM-Request": "local",
      "Cache-Control": "no-store",
    };
    if (auth) headers.Authorization = auth;
    if (cookie) headers.Cookie = cookie;
    if (body) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(body.length);
    }
    const req = request(
      {
        protocol: "http:",
        hostname: "127.0.0.1",
        family: 4,
        port,
        path,
        method,
        headers,
        agent: false,
        maxHeaderSize: 16384,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (bootstrap || status < 200 || status >= 300) {
          // Headers only: never consume, evaluate, or print an error page or Location.
          resolve({ status, headers: res.headers });
          res.destroy();
          return;
        }
        if (
          !/^application\/json(?:;|$)/i.test(res.headers["content-type"] ?? "")
        ) {
          res.destroy();
          reject(new Problem("RESPONSE", "Beklenmeyen panel yanıtı."));
          return;
        }
        const chunks = [];
        let length = 0;
        res.on("data", (part) => {
          length += part.length;
          if (length > 256 * 1024) {
            reject(new Problem("RESPONSE", "Panel yanıtı fazla büyük."));
            res.destroy();
          } else chunks.push(part);
        });
        res.on("end", () => {
          try {
            const json = JSON.parse(
              new TextDecoder("utf-8", { fatal: true }).decode(
                Buffer.concat(chunks),
              ),
            );
            resolve({ status, headers: res.headers, json });
          } catch {
            reject(new Problem("RESPONSE", "Panel geçerli JSON döndürmedi."));
          }
        });
        res.on("error", () =>
          reject(
            new Problem(
              "NETWORK",
              "Yerel bağlantı tamamlanmadı. Önce get ile iş durumunu doğrulayın.",
            ),
          ),
        );
      },
    );
    const deadline = setTimeout(() => req.destroy(new Error("timeout")), 25000);
    deadline.unref();
    req.on("close", () => clearTimeout(deadline));
    req.on("error", () =>
      reject(
        new Problem(
          "NETWORK",
          "Yerel panele ulaşılamadı veya işlem zaman aşımına uğradı. Önce get ile durumu kontrol edin.",
        ),
      ),
    );
    req.end(body);
  });
}
function httpError(status) {
  const labels = {
    400: "Alanlar geçersiz; görüntü ve kaynak bilgilerini kontrol edin.",
    401: "Operatör girişi gerekli veya doğrulanamadı.",
    403: "Bu panel işlemi için erişim reddedildi.",
    404: "Yerel panel veya istenen iş bulunamadı.",
    409: "İş durumu veya değişmez kaynak bilgileri çakışıyor. Önce get ile kontrol edin.",
    413: "Kanıt gövdesi veya görüntüler kabul sınırını aştı.",
    415: "Desteklenmeyen dosya biçimi.",
    429: "Panel meşgul veya istek sınırı dolu; daha sonra kontrol edin.",
    503: "Panel hazır değil.",
  };
  if (status >= 300 && status < 400)
    bad(
      "REDIRECT",
      "Yönlendirme takip edilmez; yerel paneli ve portu kontrol edin.",
      status,
    );
  // Intentionally do not reflect server-controlled error strings, secrets or uploaded text.
  bad(
    "HTTP",
    labels[status] ?? "Panel işlemi tamamlamadı. get ile durumu kontrol edin.",
    status,
  );
}
function cookieFor(response) {
  if (response.status !== 200) httpError(response.status);
  const rows = response.headers["set-cookie"] ?? [];
  const session = rows.filter((x) => /^avm_pilot=/.test(x));
  if (session.length !== 1) bad("SESSION", "Yerel panel oturumu alınamadı.");
  const segments = session[0].split(";").map((x) => x.trim()),
    pair = segments.shift();
  if (
    !/^avm_pilot=[A-Za-z0-9_-]{32,128}$/.test(pair) ||
    !segments.some((x) => x.toLowerCase() === "httponly") ||
    !segments.some((x) => x.toLowerCase() === "samesite=strict") ||
    !segments.includes("Path=/")
  )
    bad("SESSION", "Beklenen yerel panel oturumu alınamadı.");
  return pair;
}
function receipt(response, id, action) {
  const j = response?.job ?? response;
  if (
    !j ||
    typeof j !== "object" ||
    typeof j.id !== "string" ||
    j.id.toLowerCase() !== id ||
    typeof j.status !== "string" ||
    !["pending", "sent_by_user", "completed", "blocked"].includes(j.status)
  )
    bad(
      "RESPONSE",
      "İş kimliği/durumu yanıtta doğrulanamadı. Önce get ile kontrol edin.",
    );
  const out = { id: j.id, status: j.status };
  if (action === "get") {
    // Mail is only a pointer to this local record. Never echo server-provided
    // mailBody, a second set of task instructions, headers, or addresses.
    const markers = [response?.mailMarker, j.mailMarker].filter(
      (x) => x != null,
    );
    if (
      markers.some(
        (x) =>
          typeof x !== "string" ||
          x.length !== 64 ||
          !/^[0-9a-f]{64}$/.test(x) ||
          x !== markers[0],
      )
    )
      bad("RESPONSE", "Yerel işin posta bütünlük işareti geçersiz.");
    if (markers.length) out.mailMarker = markers[0];
    if (j.mailStatus != null) {
      if (
        !["submitting", "submitted", "unsent", "uncertain"].includes(
          j.mailStatus,
        )
      )
        bad("RESPONSE", "Yerel işteki Mail devir durumu geçersiz.");
      out.mailStatus = j.mailStatus;
    }
    if(j.mailTransport!=null){
      if(!["gmail-self","gmail-dot-notice","gmail-smtp","apple-mail","microsoft-graph"].includes(j.mailTransport))bad("RESPONSE","Posta kanalı geçersiz.");
      out.mailTransport=j.mailTransport;
      if(j.mailTransport==="gmail-dot-notice"){
        if(!out.mailMarker||!out.mailStatus||j.mailProtocol!=="AVMN1")bad("RESPONSE","Gmail uyarı protokolü doğrulanamadı.");
        if(!identityConfigured||j.mailFrom!==GMAIL_OWNER||j.mailTo!==DOT_ADDRESS)bad("RESPONSE","Yapılandırılmış bildirim adresleri uyuşmuyor.");
        out.mailSource="gmail-dot-notice";out.mailFrom=GMAIL_OWNER;out.mailTo=DOT_ADDRESS;
        out.mailSubject="AVM GMAIL NOTICE "+id;out.mailBody="AVMN1 JOB="+id+" CHECK="+out.mailMarker;
      }else if(j.mailTransport==="gmail-self"){
        if(!out.mailMarker||!out.mailStatus||j.mailProtocol!=="AVMG1")bad("RESPONSE","Gmail iş protokolü doğrulanamadı.");
        if(!identityConfigured||j.mailFrom!==GMAIL_OWNER||j.mailTo!==GMAIL_OWNER)bad("RESPONSE","Yapılandırılmış Gmail adresi uyuşmuyor.");
        out.mailSource="gmail-connected-self";out.mailFrom=out.mailTo=GMAIL_OWNER;
        out.mailSubject="AVM GMAIL JOB "+id;out.mailBody="AVMG1 JOB="+id+" CHECK="+out.mailMarker;
      }
    }
    if(j.claimedAt!=null){if(typeof j.claimedAt!=="string"||!/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(j.claimedAt)||j.claimedAt.length>30)bad("RESPONSE","İşlenme zamanı geçersiz.");out.claimedAt=j.claimedAt;}
    for (const [key, max] of [
      ["promptText", 16000],
      ["platform", 100],
      ["accountLabel", 100],
    ]) {
      const val = j[key];
      if (typeof val !== "string" || !val.trim() || val.length > max)
        bad("RESPONSE", "İşin değişmez soru/hesap bağlamı eksik.");
      out[key] = val;
    }
    for (const key of ["createdAt", "updatedAt"])
      if (
        typeof j[key] === "string" &&
        /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(j[key]) &&
        j[key].length < 40
      )
        out[key] = j[key];
  }
  const resultId = j.resultId ?? response?.resultId;
  if (typeof resultId === "string" && UUID.test(resultId))
    out.resultId = resultId;
  if (
    (action === "complete" && (j.status !== "completed" || !out.resultId)) ||
    (action === "block" && j.status !== "blocked")
  ) {
    bad(
      "RESPONSE",
      "İstenen durum kayıtta doğrulanamadı. Yeniden göndermeden önce get ile kontrol edin.",
    );
  }
  if(action==="claim"){if(typeof response.claimed!=="boolean"||!["gmail-self","gmail-dot-notice"].includes(j.mailTransport)||j.mailStatus!=="submitted"||(response.claimed===true&&(!j.claimedAt||j.status!=="pending")))bad("RESPONSE","İş üstlenme makbuzu doğrulanamadı.");return {ok:true,claimed:response.claimed,job:{...out,mailTransport:j.mailTransport,claimedAt:j.claimedAt??null}};}
  return { ok: true, job: out };
}
async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ["-h", "--help"].includes(args[0])) {
    console.log(help);
    return;
  }
  if (args.length !== 2 || !actions.has(args[0]) || !UUID.test(args[1]))
    bad(
      "USAGE",
      "get|claim|complete|block ve geçerli bir UUID gerekir. --help ile kullanımı gösterin.",
    );
  const action = args[0],
    id = args[1].toLowerCase(),
    port = hostPort();
  const body = action === "get" ? undefined : await mutationInput(action);
  let session = await http(port, "/", { bootstrap: true }),
    auth;
  if (session.status === 401) {
    if (
      !/^Basic realm="AI Visibility Monitor"(?:,\s*charset="UTF-8")?$/i.test(
        session.headers["www-authenticate"] ?? "",
      )
    )
      bad(
        "AUTH",
        "Beklenen panel doğrulaması bulunamadı; kimlik bilgisi gönderilmedi.",
        401,
      );
    auth = await authorization();
    session = await http(port, "/", { auth, bootstrap: true });
  }
  const cookie = cookieFor(session);
  const path = "/api/dot-jobs/" + id + (action === "get" ? "" : "/" + action);
  const response = await http(port, path, {
    cookie,
    auth,
    method: body ? "POST" : "GET",
    body,
  });
  if (!(
    response.status === 200 ||
    (action === "complete" && response.status === 201)
  ))
    httpError(response.status);
  console.log(JSON.stringify(receipt(response.json, id, action)));
}
main().catch((e) => {
  const err =
    e instanceof Problem
      ? e
      : new Problem(
          "FAIL",
          "İşlem tamamlanamadı. get ile durumu kontrol edin.",
        );
  console.error(
    JSON.stringify({
      ok: false,
      code: err.code,
      ...(err.status ? { status: err.status } : {}),
      message: err.message,
    }),
  );
  process.exitCode = 1;
});
