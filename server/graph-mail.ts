// Only the mail adapter knows the send endpoint. OAuth and delegated /me identity
// verification belong in the injected getBearer; neither data source is selected by the job.
import type { DotMailDiagnosis, DotMailOutcome } from "./dot-mail.ts";

const SEND_URL = "https://graph.microsoft.com/v1.0/me/sendMail";
import {
  DOT_ADDRESS,
  GRAPH_OWNER,
  identityConfigured,
  PORTABLE_TEST_MODE,
} from "./identity.ts";
const RECIPIENT = DOT_ADDRESS;
const canGraph = () =>
  identityConfigured &&
  RECIPIENT.endsWith("@dotmail.com") &&
  !/[^a-z0-9._@-]/.test(RECIPIENT) &&
  GRAPH_OWNER.length > 0 &&
  !/[^A-Za-z0-9._%+@-]/.test(GRAPH_OWNER);
const V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AUTH_TIMEOUT = 15000;
const SEND_TIMEOUT = 15000;
type Job = { id: string; message: string };

// No recipients, headers, subject, arbitrary instructions, or bearer supplied by the job.
// Read data descriptors once: the values checked before auth are the ones sent after auth.
function checked(job: Job): Job | null {
  if (job === null || typeof job !== "object") return null;
  const p = Object.getPrototypeOf(job);
  if (p !== null && p !== Object.prototype) return null;
  const keys = Reflect.ownKeys(job);
  if (keys.length !== 2 || !keys.includes("id") || !keys.includes("message"))
    return null;
  const id = Object.getOwnPropertyDescriptor(job, "id")?.value;
  const message = Object.getOwnPropertyDescriptor(job, "message")?.value;
  if (
    typeof id !== "string" ||
    id.length !== 36 ||
    !V4.test(id) ||
    typeof message !== "string" ||
    message.length !== 116 ||
    Buffer.byteLength(message, "utf8") !== 116
  )
    return null;
  const prefix = "AVM1 JOB=" + id + " CHECK=";
  if (
    !message.startsWith(prefix) ||
    !/^[0-9a-f]{64}$/.test(message.slice(prefix.length))
  )
    return null;
  return { id, message };
}

async function verifiedBearer(
  getBearer: () => Promise<string>,
): Promise<string> {
  // The caller MUST supply graph-auth's owner/scope-verified delegated provider.
  // Tokens are opaque; reject invalid bearer header contents. Never inspect/log claims.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const token = await Promise.race([
      Promise.resolve().then(getBearer),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject({ code: "GRAPH_AUTH_UNAVAILABLE" }),
          AUTH_TIMEOUT,
        );
      }),
    ]);
    if (
      typeof token !== "string" ||
      token.length === 0 ||
      token.length > 32768 ||
      /[^A-Za-z0-9+/_~.=-]/.test(token) ||
      !/^[A-Za-z0-9+/_~.-]+=*$/.test(token)
    )
      throw new Error("auth unavailable");
    return token;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
const nope = (code: string, reason: string): DotMailOutcome => ({
  state: "unsent",
  code,
  reason,
});
const unknown = (): DotMailOutcome => ({
  state: "uncertain",
  code: "GRAPH_UNKNOWN_HANDOFF",
  reason:
    "Graph'ın isteği kabul edip etmediği doğrulanamadı. Aynı işi yeniden göndermeyin.",
});
const authHints = {
  GRAPH_AUTH_REQUIRED:
    "Önce yetkili Microsoft hesabını bağlayın. Graph’a posta gönderilmedi.",
  GRAPH_OWNER_MISMATCH:
    "Doğrulanan Microsoft hesabı yapılandırılmış gönderenle eşleşmiyor. Graph’a posta gönderilmedi.",
  GRAPH_SCOPE:
    "Yetkili hesaba gereken Graph izinleri verilmemiş. Graph’a posta gönderilmedi.",
  GRAPH_AUTH_UNAVAILABLE:
    "Gönderen doğrulaması şu anda tamamlanamadı. Graph’a posta gönderilmedi.",
  GRAPH_AUTH:
    "Microsoft göndereni ve yetkilendirme doğrulanamadı. Graph’a posta gönderilmedi.",
} as const;
function authCode(e: unknown): keyof typeof authHints {
  try {
    const c =
      e && typeof e === "object"
        ? Object.getOwnPropertyDescriptor(e, "code")?.value
        : undefined;
    return typeof c === "string" && Object.hasOwn(authHints, c)
      ? (c as keyof typeof authHints)
      : "GRAPH_AUTH";
  } catch {
    return "GRAPH_AUTH";
  }
}
export async function diagnoseGraphMail(
  getBearer: () => Promise<string>,
): Promise<DotMailDiagnosis> {
  if (!canGraph())
    return {
      ready: false,
      code: "GRAPH_AUTH_REQUIRED",
      stage: "GRAPH_ACCOUNT",
    };
  try {
    await verifiedBearer(getBearer);
    return { ready: true, code: "READY", stage: "GRAPH_ACCOUNT" };
  } catch (e) {
    return { ready: false, code: authCode(e), stage: "GRAPH_ACCOUNT" };
  }
}

export async function sendGraphMail(
  job: Job,
  getBearer: () => Promise<string>,
  fetcher: typeof fetch = fetch,
): Promise<DotMailOutcome> {
  if (!canGraph() || (PORTABLE_TEST_MODE && fetcher === fetch))
    return nope("GRAPH_AUTH_REQUIRED", authHints.GRAPH_AUTH_REQUIRED);
  let message: Job | null;
  try {
    message = checked(job);
  } catch {
    message = null;
  }
  if (!message)
    return nope(
      "GRAPH_PAYLOAD",
      "İş kimliği veya tek satırlık AVM1 işareti geçersiz; Graph'a posta gönderilmedi.",
    );
  let bearer: string;
  try {
    bearer = await verifiedBearer(getBearer);
  } catch (e) {
    const code = authCode(e);
    return nope(code, authHints[code]);
  }
  // Microsoft Graph v1.0 user:sendMail. Only a 202 means accepted for processing,
  // NOT delivered. Retain the service's normal Sent Items behavior.
  // https://learn.microsoft.com/graph/api/user-sendmail?view=graph-rest-1.0
  try {
    const r = await fetcher(SEND_URL, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: {
        authorization: "Bearer " + bearer,
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(SEND_TIMEOUT),
      body: JSON.stringify({
        message: {
          subject: "AVM JOB " + message.id,
          body: { contentType: "Text", content: message.message },
          toRecipients: [{ emailAddress: { address: RECIPIENT } }],
        },
      }),
    });
    // Do not decode/provider-log a body, location or header (can contain PII or tokens).
    // Release the response stream without reading it or letting cleanup change the outcome.
    try {
      void r.body?.cancel().catch(() => {});
    } catch {}
    if (
      r.redirected ||
      r.type === "opaqueredirect" ||
      (r.url !== "" && r.url !== SEND_URL)
    )
      return unknown();
    if (r.status === 202) return { state: "submitted" };
    switch (r.status) {
      case 401:
        return nope(
          "GRAPH_AUTH",
          "Microsoft Graph oturumu reddetti; gönderen hesabı ve yetkilendirmeyi kontrol edin.",
        );
      case 403:
        return nope(
          "GRAPH_PERMISSION",
          "Microsoft Graph gönderimi reddetti; yetkili hesap, Mail.Send izni ve kurum ilkesini kontrol edin.",
        );
      case 404:
        return nope(
          "GRAPH_MAILBOX",
          "Microsoft Graph gönderim kaynağını bulamadı. Doğrulanmış hesabın posta kutusunu kontrol edin.",
        );
      case 429:
        return nope(
          "GRAPH_THROTTLED",
          "Microsoft Graph hız sınırı nedeniyle isteği reddetti. Otomatik tekrar yapılmadı.",
        );
      case 400:
      case 405:
      case 406:
      case 410:
      case 411:
      case 412:
      case 413:
      case 414:
      case 415:
      case 422:
        return nope(
          "GRAPH_REQUEST",
          "Microsoft Graph istek biçimini veya koşullarını reddetti. Otomatik tekrar yapılmadı.",
        );
      default:
        return unknown();
    }
  } catch {
    return unknown();
  }
}
