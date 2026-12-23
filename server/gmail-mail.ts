// The trusted credential provider (not the job) binds the configured sending account.
// One SMTP session, one fixed destination, no retry, fallback, library logging or raw errors.
import SMTPConnection, {
  type SMTPConnectionOptions,
} from "nodemailer/lib/smtp-connection";
import { Readable } from "node:stream";
import {
  DOT_MAIL_RECIPIENT,
  type DotMailDiagnosis,
  type DotMailOutcome,
} from "./dot-mail.ts";

// No public function accepts a route or recipient. Each protocol has a distinct marker.
import {
  GMAIL_OWNER,
  identityConfigured,
  PORTABLE_TEST_MODE,
} from "./identity.ts";
export const GMAIL_SELF_RECIPIENT = GMAIL_OWNER;
type Route = "dotmail" | "self" | "notice";
const routeSpec = {
  dotmail: {
    prefix: "AVM1",
    size: 116,
    recipient: DOT_MAIL_RECIPIENT,
    subject: "AVM JOB ",
    messageId: "avm.",
    stage: "GMAIL_SMTP_AUTH",
  },
  self: {
    prefix: "AVMG1",
    size: 117,
    recipient: GMAIL_SELF_RECIPIENT,
    subject: "AVM GMAIL JOB ",
    messageId: "avmg.",
    stage: "GMAIL_SELF_SMTP_AUTH",
  },
  notice: {
    prefix: "AVMN1",
    size: 117,
    recipient: DOT_MAIL_RECIPIENT,
    subject: "AVM GMAIL NOTICE ",
    messageId: "avmn.",
    stage: "GMAIL_DOT_NOTICE_SMTP_AUTH",
  },
} as const;
type Job = { id: string; message: string };
export type GmailCredentials = { address: string; appPassword: string };
type GetCredentials = () => Promise<GmailCredentials>;
type Session = Pick<
  SMTPConnection,
  | "secure"
  | "allowsAuth"
  | "authenticated"
  | "lastServerResponse"
  | "on"
  | "connect"
  | "login"
  | "send"
  | "close"
>;
type MakeConnection = (options: SMTPConnectionOptions) => Session;
const makeSMTP: MakeConnection = (options) => new SMTPConnection(options);
const host = "smtp.gmail.com";
const options = (): SMTPConnectionOptions => ({
  host,
  port: 465,
  secure: true,
  servername: host,
  name: "[127.0.0.1]",
  tls: { servername: host, minVersion: "TLSv1.2", rejectUnauthorized: true },
  dnsTimeout: 8000,
  connectionTimeout: 12000,
  greetingTimeout: 8000,
  socketTimeout: 12000,
  socketCloseTimeout: 0,
  maxResponseSize: 65536,
  lmtp: false,
  logger: false,
  debug: false,
  transactionLog: false,
});

const hints = {
  GMAIL_PAYLOAD: "İş kimliği veya AVM1 işareti geçersiz. Posta gönderilmedi.",
  GMAIL_SELF_PAYLOAD:
    "İş kimliği veya AVMG1 işareti geçersiz. Posta gönderilmedi.",
  GMAIL_DOT_NOTICE_PAYLOAD:
    "İş kimliği veya AVMN1 işareti geçersiz. Posta gönderilmedi.",
  GMAIL_CONFIG:
    "Gmail göndereni veya uygulama şifresi doğrulanamadı. Posta gönderilmedi.",
  GMAIL_LOCAL_ONLY:
    "Bu Gmail bağlantısı yalnızca sahibin yerel Mac oturumunda kullanılabilir.",
  GMAIL_OWNER_REQUIRED: "Doğrulanmış Gmail göndereni henüz ayarlanmadı.",
  GMAIL_OWNER_MISMATCH: "Gmail göndereni doğrulanmış hesapla eşleşmiyor.",
  GMAIL_SETUP_REQUIRED:
    "Gmail bağlantısını ve uygulama şifresini önce yerel Mac'te ayarlayın.",
  GMAIL_PRIVATE_STORAGE:
    "Yerel Gmail ayarlarının sahipliği veya izinleri doğrulanamadı.",
  GMAIL_PASSWORD_FORMAT: "Gmail uygulama şifresinin biçimi geçersiz.",
  GMAIL_KEYCHAIN_DENIED: "Anahtar Zinciri erişimi reddedildi.",
  GMAIL_KEYCHAIN_UNAVAILABLE: "Anahtar Zinciri kullanılamıyor.",
  GMAIL_SETUP_BUSY: "Gmail bağlantısı ayarlanıyor. Posta gönderilmedi.",
  GMAIL_AUTH:
    "Gmail, gönderen hesabını veya uygulama şifresini doğrulamadı. Posta gönderilmedi.",
  GMAIL_CONNECTION:
    "Gmail SMTP bağlantısı gönderimden önce kesildi veya doğrulanamadı. Posta gönderilmedi.",
  GMAIL_REJECTED:
    "Gmail SMTP isteği reddetti. Posta kabul edilmedi; otomatik tekrar yapılmadı.",
  GMAIL_UNKNOWN_HANDOFF:
    "Gmail SMTP'nin son kabul yanıtı doğrulanamadı. Aynı işi yeniden göndermeyin.",
} as const;
type Code = keyof typeof hints;
const no = (code: Code): DotMailOutcome => ({
  state: "unsent",
  code,
  reason: hints[code],
});
// Only recognized credential provider codes may cross the boundary, never raw provider errors.
function vaultCode(e: unknown): Code {
  const allowed = [
    "GMAIL_LOCAL_ONLY",
    "GMAIL_OWNER_REQUIRED",
    "GMAIL_OWNER_MISMATCH",
    "GMAIL_SETUP_REQUIRED",
    "GMAIL_PRIVATE_STORAGE",
    "GMAIL_PASSWORD_FORMAT",
    "GMAIL_KEYCHAIN_DENIED",
    "GMAIL_KEYCHAIN_UNAVAILABLE",
    "GMAIL_SETUP_BUSY",
  ];
  try {
    const c =
      e && typeof e === "object"
        ? Object.getOwnPropertyDescriptor(e, "code")?.value
        : null;
    return typeof c === "string" && allowed.includes(c)
      ? (c as Code)
      : "GMAIL_CONFIG";
  } catch {
    return "GMAIL_CONFIG";
  }
}
const uncertain = (): DotMailOutcome => ({
  state: "uncertain",
  code: "GMAIL_UNKNOWN_HANDOFF",
  reason: hints.GMAIL_UNKNOWN_HANDOFF,
});

function fields(
  o: unknown,
  keys: readonly string[],
): Record<string, unknown> | null {
  if (!o || typeof o !== "object") return null;
  const p = Object.getPrototypeOf(o);
  if (p !== null && p !== Object.prototype) return null;
  const own = Reflect.ownKeys(o);
  if (own.length !== keys.length || keys.some((k) => !own.includes(k)))
    return null;
  return Object.fromEntries(
    keys.map((k) => [k, Object.getOwnPropertyDescriptor(o, k)?.value]),
  );
}
function jobSnapshot(o: unknown, route: Route): Job | null {
  const spec = routeSpec[route];
  const v = fields(o, ["id", "message"]);
  if (!v) return null;
  const { id, message } = v;
  if (
    typeof id !== "string" ||
    id.length !== 36 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      id,
    )
  )
    return null;
  if (
    typeof message !== "string" ||
    Buffer.byteLength(message) !== spec.size ||
    message.length !== spec.size ||
    !message.startsWith(spec.prefix + " JOB=" + id + " CHECK=") ||
    /[^0-9a-f]/.test(message.slice(-64))
  )
    return null;
  return { id, message };
}

async function credentials(get: GetCredentials): Promise<GmailCredentials> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      Promise.resolve().then(get),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error()), 12000);
      }),
    ]);
    const v = fields(raw, ["address", "appPassword"]);
    if (!v) throw new Error();
    const { address, appPassword } = v;
    // No display names, address lists, header control characters or password whitespace.
    // Restrict the application's SMTP identities to Gmail consumer mailboxes as configured.
    if (
      typeof address !== "string" ||
      address.length > 254 ||
      /[^A-Za-z0-9.@]/.test(address) ||
      !/^[a-z0-9](?:[a-z0-9.]{0,62}[a-z0-9])?@gmail\.com$/.test(address) ||
      address.includes("..") ||
      typeof appPassword !== "string" ||
      appPassword.length !== 16 ||
      /[^a-zA-Z0-9]/.test(appPassword)
    )
      throw new Error();
    return { address, appPassword };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function replyIs(response: unknown, code: "235" | "250") {
  if (typeof response !== "string" || response.length > 65536) return false;
  const lines = response.split(/\r?\n/);
  const last = lines.pop()!;
  return (
    (last === code || last.startsWith(code + " ")) &&
    lines.every((s) => s.startsWith(code + "-"))
  );
}
function negData(e: unknown) {
  if (!e || typeof e !== "object") return false;
  const err = e as {
    command?: unknown;
    responseCode?: unknown;
    response?: unknown;
    code?: unknown;
  };
  const n = err.responseCode;
  return (
    err.command === "DATA" &&
    err.code === "EMESSAGE" &&
    typeof n === "number" &&
    n >= 400 &&
    n <= 599 &&
    typeof err.response === "string" &&
    (err.response === String(n) ||
      err.response.startsWith(n + " ") ||
      err.response.startsWith(n + "-"))
  );
}

type PhaseResult =
  { kind: "ready" } | { kind: "sent"; outcome: DotMailOutcome };
async function exchange(
  route: Route,
  get: GetCredentials,
  job: Job | null,
  makeConnection: MakeConnection,
): Promise<PhaseResult> {
  const destination = routeSpec[route].recipient;
  const domain = route === "self" ? "gmail.com" : "dotmail.com";
  if (
    !identityConfigured ||
    !GMAIL_OWNER ||
    destination.length > 254 ||
    /[^a-z0-9._@-]/.test(destination) ||
    !destination.endsWith("@" + domain) ||
    (PORTABLE_TEST_MODE && makeConnection === makeSMTP)
  )
    return { kind: "sent", outcome: no("GMAIL_CONFIG") };
  let conf: GmailCredentials;
  try {
    conf = await credentials(get);
  } catch (e) {
    return { kind: "sent", outcome: no(vaultCode(e)) };
  }
  // All portable Gmail routes belong to exactly the locally configured owner.
  if (conf.address !== GMAIL_OWNER)
    return { kind: "sent", outcome: no("GMAIL_OWNER_MISMATCH") };
  const spec = routeSpec[route];
  let conn: Session;
  try {
    conn = makeConnection(options());
  } catch {
    return { kind: "sent", outcome: no("GMAIL_CONNECTION") };
  }
  return new Promise((resolve) => {
    let done = false,
      bodyStarted = false;
    let source: Readable | undefined;
    const finish = (r: PhaseResult) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      try {
        source?.destroy();
      } catch {}
      try {
        conn.close();
      } catch {}
      resolve(r);
    };
    const stop = (outcome: DotMailOutcome) => finish({ kind: "sent", outcome });
    const disconnected = () =>
      stop(bodyStarted ? uncertain() : no("GMAIL_CONNECTION"));
    // Absolute ceiling also covers a slow but constantly responding server.
    const deadline = setTimeout(disconnected, 30000);
    try {
      conn.on("error", disconnected);
      conn.on("end", disconnected);
      conn.connect((err) => {
        if (done) return;
        if (err || conn.secure !== true) return disconnected();
        if (conn.allowsAuth !== true) return stop(no("GMAIL_AUTH"));
        try {
          conn.login(
            { user: conf.address, pass: conf.appPassword, method: "PLAIN" },
            (authErr, ok) => {
              if (done) return;
              if (
                authErr ||
                !ok ||
                conn.authenticated !== true ||
                !replyIs(conn.lastServerResponse, "235")
              )
                return stop(no("GMAIL_AUTH"));
              if (job === null) return finish({ kind: "ready" }); // Auth-only: never MAIL/RCPT/DATA.
              const headers = [
                "From: " + conf.address,
                "To: " + spec.recipient,
                "Subject: " + spec.subject + job.id,
                "Date: " + new Date().toUTCString().replace(/GMT$/, "+0000"),
                "Message-ID: <" +
                  spec.messageId +
                  job.id +
                  "@" +
                  conf.address.split("@")[1] +
                  ">",
                "MIME-Version: 1.0",
                "Content-Type: text/plain; charset=us-ascii",
                "Content-Transfer-Encoding: 7bit",
              ];
              const raw =
                headers.join("\r\n") + "\r\n\r\n" + job.message + "\r\n";
              // Nodemailer reads this stream only after it has completed the envelope + DATA command.
              // Mark before emitting any bytes: lack of a final reply from here is ambiguous.
              source = new Readable({
                read() {
                  if (done) {
                    this.push(null);
                    return;
                  }
                  bodyStarted = true;
                  this.push(Buffer.from(raw, "ascii"));
                  this.push(null);
                },
              });
              try {
                conn.send(
                  { from: conf.address, to: [spec.recipient] },
                  source,
                  (sendErr, info) => {
                    if (done) return;
                    if (sendErr) {
                      if (bodyStarted)
                        return stop(
                          negData(sendErr) ? no("GMAIL_REJECTED") : uncertain(),
                        );
                      return stop(
                        no(
                          sendErr.responseCode &&
                            sendErr.responseCode >= 400 &&
                            sendErr.responseCode <= 599
                            ? "GMAIL_REJECTED"
                            : "GMAIL_CONNECTION",
                        ),
                      );
                    }
                    if (
                      !bodyStarted ||
                      !info ||
                      !replyIs(info.response, "250") ||
                      info.accepted?.length !== 1 ||
                      info.accepted[0] !== spec.recipient ||
                      !Array.isArray(info.rejected) ||
                      info.rejected.length !== 0
                    )
                      return stop(uncertain());
                    stop({ state: "submitted" }); // Gmail accepted this DATA; recipient delivery is unknown.
                  },
                );
              } catch {
                disconnected();
              }
            },
          );
        } catch {
          disconnected();
        }
      });
    } catch {
      disconnected();
    }
  });
}

async function diagnose(
  route: Route,
  getCreds: GetCredentials,
  makeConnection: MakeConnection,
): Promise<DotMailDiagnosis> {
  const r = await exchange(route, getCreds, null, makeConnection),
    stage = routeSpec[route].stage;
  return r.kind === "ready"
    ? { ready: true, code: "READY", stage }
    : { ready: false, code: r.outcome.code ?? "GMAIL_CONNECTION", stage };
}
async function send(
  route: Route,
  job: Job,
  getCreds: GetCredentials,
  makeConnection: MakeConnection,
): Promise<DotMailOutcome> {
  let safe: Job | null;
  try {
    safe = jobSnapshot(job, route);
  } catch {
    safe = null;
  }
  if (!safe)
    return no(
      route === "self"
        ? "GMAIL_SELF_PAYLOAD"
        : route === "notice"
          ? "GMAIL_DOT_NOTICE_PAYLOAD"
          : "GMAIL_PAYLOAD",
    );
  const r = await exchange(route, getCreds, safe, makeConnection);
  return r.kind === "sent" ? r.outcome : no("GMAIL_CONNECTION");
}
export function diagnoseGmailMail(
  getCreds: GetCredentials,
  makeConnection: MakeConnection = makeSMTP,
): Promise<DotMailDiagnosis> {
  return diagnose("dotmail", getCreds, makeConnection);
}
export function sendGmailMail(
  job: Job,
  getCreds: GetCredentials,
  makeConnection: MakeConnection = makeSMTP,
): Promise<DotMailOutcome> {
  return send("dotmail", job, getCreds, makeConnection);
}
// Distinct self-mail route: ordinary Dotmail jobs and arbitrary recipients cannot use it.
export function diagnoseGmailSelfMail(
  getCreds: GetCredentials,
  makeConnection: MakeConnection = makeSMTP,
): Promise<DotMailDiagnosis> {
  return diagnose("self", getCreds, makeConnection);
}
export function sendGmailSelfMail(
  job: Job,
  getCreds: GetCredentials,
  makeConnection: MakeConnection = makeSMTP,
): Promise<DotMailOutcome> {
  return send("self", job, getCreds, makeConnection);
}

// Dedicated wake notification. The trusted caller supplies the same verified
// personal Gmail credentials as self-mail. Nothing from the job can change the
// envelope or select the channel. This is never an automatic fallback.
export function diagnoseGmailDotNotice(
  getCreds: GetCredentials,
  makeConnection: MakeConnection = makeSMTP,
): Promise<DotMailDiagnosis> {
  return diagnose("notice", getCreds, makeConnection);
}
export function sendGmailDotNotice(
  job: Job,
  getCreds: GetCredentials,
  makeConnection: MakeConnection = makeSMTP,
): Promise<DotMailOutcome> {
  return send("notice", job, getCreds, makeConnection);
}
