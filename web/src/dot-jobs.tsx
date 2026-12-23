import { useEffect, useRef, useState } from "react";
import { api, msg, platform, when } from "./api";
import "./dot-simple.css";

type MailChannel =
  "apple-mail" | "microsoft-graph" | "gmail-smtp" | "gmail-self" | "gmail-dot-notice";
// Identity comes only from this local application's confirmed configuration. These
// checks are additional presentation/consent guards; the server also enforces it.
function configuredAddress(value: unknown, domain: "gmail.com" | "dotmail.com"): string | null {
  if (typeof value !== "string" || value.length > 254 || value.trim() !== value) return null;
  const match = /^([a-z0-9][a-z0-9._-]{0,63})@([a-z0-9.-]+)$/i.exec(value);
  if (domain === "dotmail.com" && value !== value.toLowerCase()) return null;
  if (!match || match[2].toLowerCase() !== domain || match[1].endsWith(".") || match[1].includes("..")) return null;
  if (domain === "gmail.com" && !/^[a-z0-9]+(?:\.[a-z0-9]+)*$/i.test(match[1])) return null;
  return value;
}
const subjectFor = (c: MailChannel | null | undefined) =>
  c === "gmail-dot-notice" ? "AVM GMAIL NOTICE" : c === "gmail-self" ? "AVM GMAIL JOB" : "AVM JOB";
const markerFor = (c: MailChannel | null | undefined) =>
  c === "gmail-dot-notice" ? "AVMN1" : c === "gmail-self" ? "AVMG1" : "AVM1";
type Job = {
  mailTransport?: MailChannel | null;
  mailFrom?: string | null;
  mailTo?: string | null;
  claimedAt?: string | null;
  id: string;
  platform: "claude" | "chatgpt" | "gemini";
  accountLabel: string;
  promptText: string;
  status: string;
  mailStatus?: null | "submitting" | "submitted" | "unsent" | "uncertain";
  mailFailureCode?: string | null;
  resultId: string | null;
  blockedReason: string | null;
  createdAt: string;
  updatedAt: string;
};
type Packet = {
  job: Job;
  message: string;
  chatUrl: string | null;
  mailBody?: string | null;
};
const names: Record<string, string> = {
  pending: "Sohbete gönderilmeyi bekliyor",
  sent_by_user: "Gönderildi olarak işaretlendi",
  completed: "Sonuç kaydedildi",
  blocked: "İş durdu",
};
const label = (s: string) => names[s] || "Durum bilinmiyor";
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const transportLabels = {
  submitting: "Mail’e aktarım başlatıldı",
  submitted: "Mail’e verildi",
  unsent: "Mail’e verilemedi",
  uncertain: "Mail’e verilip verilmediği belirsiz",
} as const;
const channelNames: Record<MailChannel, string> = {
  "apple-mail": "Apple Mail",
  "gmail-dot-notice": "Gmail bildirimi → Dot",
  "gmail-self": "Kişisel Gmail gelen kutusu",
  "gmail-smtp": "Eski Gmail SMTP → Dotmail",
  "microsoft-graph": "Microsoft Graph",
};
const carrierName = (j: Job) =>
  (j.mailTransport && channelNames[j.mailTransport]) || "Kaydedilmemiş";
function statusFor(j: Job) {
  if (!j.mailStatus) return "";
  const name = carrierName(j);
  if (
    j.mailTransport === "gmail-dot-notice" ||
    j.mailTransport === "gmail-self" ||
    j.mailTransport === "gmail-smtp" ||
    j.mailTransport === "microsoft-graph"
  ) {
    switch (j.mailStatus) {
      case "submitted":
        return j.mailTransport === "microsoft-graph"
          ? "Microsoft Graph kabul etti (202)"
          : j.mailTransport === "gmail-dot-notice"
            ? "Gmail bildirimini SMTP kabul etti"
            : j.mailTransport === "gmail-self"
              ? "Kişisel Gmail gönderimini SMTP kabul etti"
              : "Gmail SMTP kabul etti";
      case "submitting":
        return name + " aktarımı başlatıldı";
      case "unsent":
        return name + " ile gönderilmedi";
      case "uncertain":
        return name + " aktarımı belirsiz";
    }
  }
  return transportLabels[j.mailStatus];
}
const mailIssues: Record<string, string> = {
  GMAIL_AUTH_REQUIRED:
    "Gmail bağlantısı gerekli. Otomatik tekrar gönderilmez.",
  GMAIL_AUTH:
    "Gmail kimlik doğrulamasını kabul etmedi. Uygulama şifresini yalnız yerel bağlantı komutuyla güncelleyebilirsin.",
  GMAIL_OWNER_MISMATCH:
    "Seçili Gmail hesabı, doğrulanmış gönderenle eşleşmedi.",
  GMAIL_CONFIG: "Gmail bağlantı ayarları eksik veya geçersiz.",
  GMAIL_UNKNOWN_HANDOFF:
    "Gmail aktarımının sonucu belirsiz. Aynı isteği tekrar gönderme.",
  GRAPH_AUTH_REQUIRED: "Microsoft hesabını tekrar bağla. E-posta gönderilmedi.",
  GRAPH_OWNER_MISMATCH:
    "Bağlanan Microsoft hesabı doğrulanmış Hotmail adresi değil. E-posta gönderilmedi.",
  GRAPH_SCOPE:
    "Microsoft hesabı gerekli Mail.Send ve User.Read yetkilerini vermedi. E-posta gönderilmedi.",
  GRAPH_AUTH_UNAVAILABLE:
    "Microsoft oturumu doğrulanamadı. E-posta gönderilmedi.",
  GRAPH_AUTH: "Hotmail oturumu doğrulanamadı. E-posta gönderilmedi.",
  GRAPH_PAYLOAD: "Bu işe ait posta içeriği geçersiz. E-posta gönderilmedi.",
  GRAPH_PERMISSION:
    "Microsoft gönderme iznini reddetti. Hesabı ve izinleri kontrol et.",
  GRAPH_THROTTLED:
    "Microsoft şu anda isteği kabul etmiyor. Otomatik tekrar yapılmaz.",
  GRAPH_MAILBOX: "Microsoft posta kutusu kullanılamıyor.",
  GRAPH_REQUEST: "Microsoft gönderim isteğini reddetti.",
  GRAPH_UNKNOWN_HANDOFF:
    "Microsoft’un isteği kabul edip etmediği kesin değil. Tekrar gönderme.",

  UNSENT_ACCOUNT:
    "Mail’de yapılandırılan gönderenle eşleşen bir hesap bulunamadı.",
  UNSENT_AUTOMATION_DENIED:
    "macOS, bu uygulamanın Mail’i kullanmasına izin vermedi. Sistem Ayarları → Gizlilik ve Güvenlik → Otomasyon bölümünü kontrol et.",
  UNSENT_SUBJECT:
    "Mail’deki e-posta konusu beklenen iş kimliğiyle eşleşmedi; e-posta gönderilmedi.",
  UNSENT_BODY:
    "Mail’deki e-posta gövdesi beklenen tek satırlık iş kaydıyla eşleşmedi; e-posta gönderilmedi.",
  UNSENT_CONTENT:
    "Mail’deki taslağın konu veya içeriği hazırlanan istekle eşleşmedi; gönderim durduruldu.",
  UNSENT_EXTRA_RECIPIENT:
    "Taslakta başka bir alıcı bulundu. Mail’in otomatik kopya ayarlarını kontrol et.",
  UNSENT_LAUNCH:
    "Mail ile iletişim kurulamadı. Mail’in bu cihazda kullanılabilir olduğunu kontrol et.",
  UNSENT_PREFLIGHT:
    "Gönderim öncesi denetim tamamlanamadı. Bu kayıtta ayrıntılı aşama veya macOS hata numarası yok.",
  UNSENT_ENVIRONMENT: "Bu gönderim yerel macOS ortamı gerektiriyor.",
  UNSENT_DISABLED: "Mail aktarımı etkin değil.",
  UNSENT_CONFIG: "Mail ayarı geçersiz.",
  UNSENT_JOB: "Gönderim için hazırlanan iş geçersiz.",
  UNKNOWN_HANDOFF: "Mail’e aktarımın sonucu doğrulanamadı.",
  INTERRUPTED: "İşlem kesintiye uğradı; önce Mail’deki durumu kontrol et.",
  MAIL_TRANSPORT: "Mail işlemi tamamlanamadı. Durumu Mail’de kontrol et.",
  AUTOMATION_DENIED:
    "macOS, bu denemede Mail erişimine izin vermedi. Otomasyon iznini kontrol edebilirsin.",
  DIAGNOSTIC_PROCESS: "Yerel hazırlık denetimi çalıştırılamadı.",
  DIAGNOSTIC_PROTOCOL: "Yerel hazırlık denetimi geçerli bir sonuç döndürmedi.",
  SDEF_UNSUPPORTED:
    "Bu Mail sürümünün gerekli otomasyon desteği doğrulanamadı.",
};
const mailStages: Record<string, string> = {
  PREPARE: "Yerel ayarların hazırlanması",
  SDEF: "Mail otomasyon desteği",
  PAYLOAD: "İstek içeriğinin hazırlanması",
  PROCESS: "Yerel Mail denetimi",
  RECIPIENT_CHECK: "Alıcı denetimi",
  SENDER_CHECK: "Gönderen denetimi",
  CONTENT_CHECK: "İçerik denetimi",
  SUBJECT_CHECK: "E-posta konusu denetimi",
  BODY_CHECK: "E-posta gövdesi denetimi",
  LAUNCH: "Mail’i başlatma",
  START: "Başlatma",
  GRAPH_ACCOUNT: "Microsoft hesabı ve gönderim yetkisi",
  GMAIL_ACCOUNT: "Gmail hesabı",
  SMTP_AUTH: "Gmail SMTP doğrulaması",
  SMTP_CONNECT: "Gmail SMTP bağlantısı",
  CONFIG: "Yapılandırma",
  PREFLIGHT: "Gönderim öncesi denetim",
  AUTOMATION: "Mail erişim izni",
  PERMISSION: "Mail erişim izni",
  SETTINGS: "Mail ayarları",
  PREFERENCES: "Mail tercihleri",
  ACCOUNT: "Gönderen hesabı",
  ACCOUNTS: "Gönderen hesabı",
  SENDER: "Gönderen doğrulaması",
  RECIPIENT: "Alıcı doğrulaması",
  RECIPIENTS: "Alıcı doğrulaması",
  GUARD: "Güvenlik denetimi",
  CONTENT: "İçerik doğrulaması",
  DRAFT: "Taslak hazırlama",
  READY: "Hesap ve izin denetimi",
};
const known = (map: Record<string, string>, v: unknown) =>
  typeof v === "string" && Object.hasOwn(map, v) ? map[v] : null;
function safeNumber(v: unknown): number | null {
  return typeof v === "number" &&
    Number.isInteger(v) &&
    Math.abs(v) <= 2147483647
    ? v
    : null;
}
function failureInfo(code: unknown) {
  const parsed =
    typeof code === "string" &&
    /^PREFLIGHT_([A-Z][A-Z0-9_]{0,35})_([NP])(\d{1,10})$/.exec(code);
  if (!parsed)
    return {
      message:
        known(mailIssues, code) ?? "Bu işlem için ek teknik açıklama yok.",
      stage: null,
      number: null,
    };
  const n = safeNumber(Number(parsed[3]) * (parsed[2] === "N" ? -1 : 1));
  return {
    message:
      n === -1743 || n === -1744
        ? mailIssues.UNSENT_AUTOMATION_DENIED
        : "Gönderim öncesi denetim bu aşamada durdu.",
    stage: known(mailStages, parsed[1]) ?? "Aşama tanımlanamadı",
    number: n,
  };
}
type Diagnostic = {
  ready: boolean;
  stage: string | null;
  number: number | null;
  message: string | null;
  at: string;
};
// Never poll a draft, a failed/ambiguous handoff, or a terminal result.
function tracksResult(j: Job | null | undefined): boolean {
  if (!j || j.status === "completed" || j.status === "blocked") return false;
  if (j.claimedAt) return true;
  if (j.mailStatus === "uncertain" || j.mailStatus === "unsent") return false;
  return (
    j.status === "sent_by_user" ||
    (j.status === "pending" &&
      (j.mailStatus === "submitting" || j.mailStatus === "submitted"))
  );
}
function jobLabel(job: Job) {
  if (job.claimedAt && job.status !== "completed" && job.status !== "blocked")
    return "İşleniyor";
  if (job.status === "pending" && job.mailStatus === "unsent")
    return "Gönderilmedi";
  if (job.status === "pending" && job.mailStatus === "uncertain")
    return "Gönderim belirsiz";
  if (job.status === "pending" && job.mailStatus) return "Sonuç bekleniyor";
  return label(job.status);
}
function mailNote(status: Job["mailStatus"]) {
  switch (status) {
    case "submitting":
      return "Aktarımın sonucu henüz kayıtlı değil. Yeniden gönderme; son durumu Yenile ile kontrol et.";
    case "submitted":
      return "Bu, e-postanın teslim edildiğini, okunduğunu veya ölçümün tamamlandığını doğrulamaz.";
    case "unsent":
      return "Bu e-posta gönderilmedi. Önceki iş kaydı değişmez. Otomatik yeniden deneme yapılmaz.";
    case "uncertain":
      return "Teslim durumu bilinmiyor. Çift gönderimi önlemek için bu isteği sohbetten veya e-postayla tekrar göndermeyin.";
    default:
      return "";
  }
}
function mailBodyFor(packet: Packet): string | null {
  // Only display the job-bound, single-line envelope. Never fall back to the chat handoff.
  const raw = packet.mailBody;
  const prefix = markerFor(packet.job.mailTransport);
  const head = prefix + " JOB=" + packet.job.id + " CHECK=";
  return uuid(packet.job.id) &&
    typeof raw === "string" &&
    raw.length === head.length + 64 &&
    raw.startsWith(head) &&
    /^[a-fA-F0-9]{64}$/.test(raw.slice(head.length))
    ? raw
    : null;
}
const mailKeyStorage = "avm:mail-request:v1";
// Keep only the opaque retry key and a digest of the form, never the user's text or address.
async function mailKey(sig: string) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sig)),
  );
  const fingerprint = Array.from(bytes, (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  try {
    const item = JSON.parse(sessionStorage.getItem(mailKeyStorage) || "null");
    if (item?.fingerprint === fingerprint && uuid(item.key))
      return item.key as string;
  } catch {}
  const key = crypto.randomUUID();
  try {
    sessionStorage.setItem(
      mailKeyStorage,
      JSON.stringify({ key, fingerprint }),
    );
  } catch {}
  return key;
}
function forgetMailKey() {
  try {
    sessionStorage.removeItem(mailKeyStorage);
  } catch {}
}
export function safeDotLink(value: unknown) {
  if (
    typeof value !== "string" ||
    !value.startsWith("https://chatgpt.com/dots?") ||
    value.length > 850 ||
    /[#\\\s]/.test(value)
  )
    return null;
  try {
    const u = new URL(value);
    if (
      u.origin !== "https://chatgpt.com" ||
      u.pathname !== "/dots" ||
      u.username ||
      u.password ||
      u.port ||
      u.hash
    )
      return null;
    const q = u.searchParams;
    if (
      q.getAll("id").length !== 1 ||
      !/^[\w~-]{1,380}$/.test(q.get("id") || "") ||
      q.getAll("message_id").length > 1 ||
      (q.has("message_id") &&
        !/^[\w-]{1,180}$/.test(q.get("message_id") || "")) ||
      Array.from(q.keys()).some((k) => k !== "id" && k !== "message_id") ||
      Array.from(q.values()).some((v) => /[\u0000-\u001f\u007f]/.test(v))
    )
      return null;
    return u.href;
  } catch {
    return null;
  }
}
function checked(packet: Packet) {
  if (
    !uuid(packet?.job?.id) ||
    typeof packet?.message !== "string" ||
    !packet.message.trim()
  )
    throw new Error(
      "İş bilgisi alınamadı. Son istekleri yenileyip yeniden aç.",
    );
  return packet;
}
export function DotJobs({
  aliases,
  onResult,
}: {
  aliases: { platform: string; accountLabel: string }[];
  onResult: (id: string) => void;
}) {
  const [jobs, setJobs] = useState<Job[]>([]),
    [configured, setConfigured] = useState<boolean | null>(null),
    [mail, setMail] = useState<{
      configured: boolean;
      available: boolean;
      recipient: string | null;
      gmailOwner: string | null;
      identityConfigured: boolean;
      apple: boolean;
      graph: boolean;
      self: boolean;
      notice: boolean;
    } | null>(null),
    [via, setVia] = useState<MailChannel | null>(null),
    [account, setAccount] = useState(""),
    [question, setQuestion] = useState(""),
    [diagnostic, setDiagnostic] = useState<Diagnostic | null>(null),
    [statusReadFailed, setStatusReadFailed] = useState(false),
    [receipt, setReceipt] = useState<Packet | null>(null),
    [provider, setProvider] = useState<Job["platform"]>("claude"),
    [err, setErr] = useState(""),
    [info, setInfo] = useState(""),
    [busy, setBusy] = useState(false);
  const explicitChannel = useRef(false),
    lock = useRef(false),
    alive = useRef(false),
    body = useRef<HTMLTextAreaElement>(null),
    track = useRef<{ sig: string; key: string } | null>(null),
    version = useRef(0),
    pollController = useRef<AbortController | null>(null),
    form = useRef<HTMLFormElement>(null),
    receiptHeading = useRef<HTMLHeadingElement>(null),
    advanced = useRef<HTMLDetailsElement>(null);
  async function load(signal?: AbortSignal) {
    const seq = ++version.current;
    const x = await api<{
      jobs: Job[];
      configured: boolean;
      mailConfigured?: boolean;
      mailAvailable?: boolean;
      mailRecipient?: string | null;
      gmailOwner?: string | null;
      identityConfigured?: boolean;
      mailChannels?: Record<MailChannel, boolean>;
    }>("/api/dot-jobs", undefined, "POST", signal);
    if (!Array.isArray(x?.jobs) || typeof x.configured !== "boolean")
      throw new Error("Son istekler okunamadı.");
    if (alive.current && !signal?.aborted && seq === version.current) {
      setJobs(x.jobs);
      // Only update mutable job fields; keep the selected handoff, chat link and mail envelope.
      setReceipt((prev) => {
        if (!prev) return prev;
        const updated = x.jobs.find((j) => j.id === prev.job.id);
        return updated ? { ...prev, job: updated } : prev;
      });
      const dot = configuredAddress(x.mailRecipient, "dotmail.com");
      const candidateOwner = configuredAddress(x.gmailOwner, "gmail.com");
      const identityConfigured = x.identityConfigured === true && !!dot && !!candidateOwner;
      const owner = identityConfigured ? candidateOwner : null;
      // Never redirect an explicit selection or fail over after a send attempt.
      const noticeIsReady = identityConfigured && !!owner && x.mailChannels?.["gmail-dot-notice"] === true;
      const selfIsReady = identityConfigured && !!owner && x.mailChannels?.["gmail-self"] === true;
      setVia((prev) =>
        explicitChannel.current
          ? prev
          : noticeIsReady
            ? "gmail-dot-notice"
            : selfIsReady
              ? "gmail-self"
              : "apple-mail",
      );
      setStatusReadFailed(false);
      setConfigured(x.configured);
      setMail({
        apple: identityConfigured && x.mailChannels?.["apple-mail"] === true,
        graph: identityConfigured && x.mailChannels?.["microsoft-graph"] === true,
        self: selfIsReady,
        notice: noticeIsReady,
        configured: x.mailConfigured === true,
        available: x.mailAvailable === true,
        identityConfigured,
        gmailOwner: owner,
        recipient: identityConfigured ? dot : null,
      });
    }
    return x.jobs;
  }
  useEffect(() => {
    alive.current = true;
    const ctl = new AbortController();
    load(ctl.signal).catch((e) => {
      if (!ctl.signal.aborted) setErr(msg(e));
    });
    return () => {
      alive.current = false;
      ctl.abort();
    };
  }, []);
  const selectedActiveId = tracksResult(receipt?.job) ? receipt!.job.id : null;
  const shouldTrack = Boolean(selectedActiveId) || jobs.some(tracksResult);
  useEffect(() => {
    if (!shouldTrack) return;
    let done = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      current: AbortController | null = null,
      lastWake = -Infinity;
    function clear() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    }
    function stop() {
      clear();
      if (current) {
        current.abort();
        if (pollController.current === current) pollController.current = null;
        current = null;
      }
    }
    function schedule() {
      clear();
      if (!done && !document.hidden) timer = setTimeout(tick, 2800);
    }
    async function tick() {
      clear();
      if (done || document.hidden || current) return;
      if (lock.current) {
        schedule();
        return;
      }
      const ctl = new AbortController();
      current = ctl;
      pollController.current = ctl;
      const timeout = setTimeout(() => ctl.abort(), 10000);
      try {
        const rows = await load(ctl.signal);
        // Older selected records can fall beyond the latest-100 list.
        if (
          selectedActiveId &&
          !rows.some((j) => j.id === selectedActiveId) &&
          !ctl.signal.aborted &&
          !lock.current
        ) {
          const next = checked(
            await api<Packet>(
              "/api/dot-jobs/" + encodeURIComponent(selectedActiveId),
              undefined,
              "POST",
              ctl.signal,
            ),
          );
          if (
            !done &&
            !ctl.signal.aborted &&
            !lock.current &&
            alive.current &&
            next.job.id === selectedActiveId
          )
            setReceipt((prev) =>
              prev?.job.id === selectedActiveId
                ? { ...prev, job: next.job }
                : prev,
            );
        }
      } catch {
        if (!done && !ctl.signal.aborted && alive.current)
          setStatusReadFailed(true);
      } finally {
        clearTimeout(timeout);
        if (pollController.current === ctl) pollController.current = null;
        if (current === ctl) {
          current = null;
          schedule();
        }
      }
    }
    function wake() {
      if (document.hidden) {
        stop();
        lastWake = -Infinity;
        return;
      }
      if (done || current || performance.now() - lastWake < 250) return;
      lastWake = performance.now();
      void tick();
    }
    schedule();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      done = true;
      stop();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [shouldTrack, selectedActiveId]);
  useEffect(() => {
    if (receipt) receiptHeading.current?.focus();
  }, [receipt?.job.id]);
  async function action(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    ++version.current;
    pollController.current?.abort();
    setBusy(true);
    setErr("");
    setInfo("");
    try {
      await fn();
    } catch (e) {
      if (alive.current) setErr(msg(e));
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const isSelf = via === "gmail-self",
    isNotice = via === "gmail-dot-notice",
    recipient = isSelf ? mail?.gmailOwner : mail?.recipient;
  const canMail =
    !!mail &&
    mail.identityConfigured &&
    !!recipient &&
    (isSelf
      ? mail.self
      : isNotice
        ? mail.notice && !!mail.gmailOwner
        : mail.configured &&
          mail.available &&
          (via === "microsoft-graph"
            ? mail.graph
            : via === "apple-mail" && mail.apple));
  function create(channel: "chat" | "mail") {
    if (channel === "mail" ? !canMail : configured !== true || !mail?.identityConfigured) return;
    if (!form.current?.reportValidity()) return;
    const accountLabel = account.trim(),
      promptText = question;
    if (!accountLabel || !promptText.trim()) {
      setErr("Hesap takma adı ve soru gereklidir.");
      return;
    }
    // Pin the chosen carrier through timeouts; don't hand the same intent to a different transport.
    if (channel === "mail") explicitChannel.current = true;
    void action(async () => {
      // Intentionally exclude transport. An ambiguous retry after selecting a different
      // channel must keep its original key; the backend rejects cross-channel replay.
      const sig = JSON.stringify([channel, provider, accountLabel, promptText]);
      if (track.current?.sig !== sig)
        track.current = {
          sig,
          key: channel === "mail" ? await mailKey(sig) : crypto.randomUUID(),
        };
      let x: Packet;
      try {
        x = checked(
          await api<Packet>(
            channel === "mail" ? "/api/dot-jobs/mail" : "/api/dot-jobs",
            {
              platform: provider,
              accountLabel,
              promptText,
              requestKey: track.current.key,
              ...(channel === "mail"
                ? { confirmSend: true, transport: via }
                : {}),
            },
          ),
        );
      } catch (e) {
        if (channel === "mail")
          throw new Error(
            "E-posta işlemine ilişkin kesin bir kayıt alınamadı. Önce Yenile ile son istekleri kontrol et. Otomatik yeniden gönderim yapılmadı. " +
              msg(e),
          );
        throw e;
      }
      if (!alive.current) return;
      if (
        channel === "mail" &&
        (!x.job.mailStatus || !Object.hasOwn(transportLabels, x.job.mailStatus))
      )
        throw new Error(
          "E-posta durumu henüz doğrulanmadı. Yenile ile kontrol et; yeniden gönderme.",
        );
      setReceipt(x);
      setJobs((prev) => [x.job, ...prev.filter((j) => j.id !== x.job.id)]);
    });
  }
  const path = (id: string) => "/api/dot-jobs/" + encodeURIComponent(id);
  async function show(id: string) {
    if (!uuid(id)) throw new Error("İstek kimliği geçersiz.");
    const x = checked(await api<Packet>(path(id)));
    if (alive.current) setReceipt(x);
  }
  async function markSent() {
    if (!receipt || receipt.job.status !== "pending" || receipt.job.mailStatus)
      return;
    const { id } = receipt.job;
    await api(path(id) + "/sent", {});
    await show(id);
    await load();
    if (alive.current)
      setInfo(
        "Gönderdiğini belirttin. Bu işaret, mesajın teslim edildiğini veya işlemin tamamlandığını doğrulamaz.",
      );
  }
  async function refresh() {
    await load();
    if (receipt) await show(receipt.job.id);
    if (alive.current) setInfo("İş durumları yenilendi.");
  }
  async function checkOnly() {
    if (!canMail) return;
    setDiagnostic(null);
    const x = await api<{
      ready?: unknown;
      code?: unknown;
      stage?: unknown;
      number?: unknown;
    }>("/api/dot-jobs/mail-check", { confirmCheck: true, transport: via });
    if (typeof x.ready !== "boolean")
      throw new Error(
        "Hazırlık denetiminin sonucu doğrulanamadı. E-posta gönderilmedi.",
      );
    if (alive.current)
      setDiagnostic({
        ready: x.ready,
        stage: known(mailStages, x.stage) ?? "Aşama bildirilmedi",
        number: safeNumber(x.number),
        message: x.ready ? null : known(mailIssues, x.code),
        at: new Date().toISOString(),
      });
  }
  function carryUnsent() {
    if (busy || !receipt || receipt.job.mailStatus !== "unsent") return;
    const prev = receipt.job;
    track.current = null;
    forgetMailKey();
    setProvider(prev.platform);
    setAccount(prev.accountLabel);
    setQuestion(prev.promptText);
    setReceipt(null);
    setErr("");
    setInfo(
      "Önceki soru yeni forma taşındı; henüz iş oluşturulmadı veya e-posta gönderilmedi. Bilgileri kontrol edip göndermeyi kendin seç.",
    );
  }
  async function copy() {
    if (!receipt) return;
    try {
      await navigator.clipboard.writeText(receipt.message);
      setInfo("Mesaj kopyalandı. Dot sohbetine yapıştırıp kendin gönder.");
    } catch {
      body.current?.focus();
      body.current?.select();
      setInfo(
        "Mesaj seçildi. Kopyalama kısayolunu kullanıp Dot sohbetine yapıştır.",
      );
    }
  }
  const receiptChannel = receipt?.job.mailTransport;
  const recordedRecipient = configuredAddress(receipt?.job.mailTo, receiptChannel === "gmail-self" ? "gmail.com" : "dotmail.com");
  const recordedOwner = configuredAddress(receipt?.job.mailFrom, "gmail.com");
  const receiptRecipient = recordedRecipient ?? (receiptChannel === "gmail-self" ? mail?.gmailOwner : mail?.recipient) ?? null;
  const receiptOwner = recordedOwner ?? mail?.gmailOwner ?? null;
  const url = safeDotLink(receipt?.chatUrl),
    diagnosticForJob = failureInfo(receipt?.job.mailFailureCode);
  const unavailable = mail === null
    ? "E-posta ayarı doğrulanana kadar gönderim kapalı."
    : !mail.identityConfigured
      ? "Dot kimliği yapılandırılmamış. Gönderim kapalı. Önce Terminal’de npm run configure komutunu çalıştır."
      : isNotice && !mail.notice
      ? "Gmail bildirim kanalı hazır değil. Bu kanaldan gönderim kapalı."
      : isSelf && !mail.self
        ? "Kişisel Gmail yolu henüz bağlı değil. Bu kanaldan gönderim kapalı."
        : via === "microsoft-graph" && !mail.graph
        ? "Microsoft Graph bağlı değil. Bu kanaldan gönderim kapalı."
        : !mail.configured
          ? "Doğrulanmış gönderen hesabı yapılandırılmamış. E-posta gönderimi kapalı."
          : !mail.recipient
            ? "Dot alıcısı doğrulanamadı. E-posta gönderimi kapalı."
            : "Bu ortamda Mail kullanılamıyor. E-posta gönderimi kapalı.";
  const readyText = mail === null ? "Kontrol ediliyor" : canMail ? "Hazır" : "Bağlantı gerekli";
  const routeName = via ? channelNames[via] : "E-posta";
  function openAdvanced() {
    if (!advanced.current) return;
    advanced.current.open = true;
    advanced.current.querySelector("summary")?.focus();
  }
  function tone(j: Job) {
    return j.status === "completed" ? "success" :
      j.status === "blocked" || j.mailStatus === "unsent" ? "error" :
        j.mailStatus === "uncertain" ? "warning" : tracksResult(j) ? "active" : "neutral";
  }
  return (
    <div className="dot-space dot-simple" aria-busy={busy}>
      {err && <div role="alert" className="alert danger">{err}</div>}
      {info && <div role="status" className="notice">{info}</div>}

      {receipt ? (
        <section className="block dot-receipt-panel" data-testid="dot-receipt">
          <div className="block-head">
            <div>
              <h2 ref={receiptHeading} tabIndex={-1}>İstek ayrıntısı</h2>
              <p>{platform(receipt.job.platform)} · {receipt.job.accountLabel}</p>
            </div>
            <span className="dot-status-pill" data-tone={tone(receipt.job)} data-testid="dot-status">
              {jobLabel(receipt.job)}
            </span>
          </div>

          <div className="dot-question-record">
            <span className="dot-field-label">Soru</span>
            <p>{receipt.job.promptText}</p>
          </div>

          {receipt.job.mailStatus && (
            <div className="dot-delivery-note" data-tone={tone(receipt.job)} data-testid="dot-mail-state">
              <strong>{statusFor(receipt.job)}</strong>
              <small>
                {carrierName(receipt.job)} · {recordedRecipient ? "Alıcı" : "Yapılandırılmış alıcı"}:{" "}
                <span data-testid="dot-receipt-recipient">{receiptRecipient ?? "Kayıtlı adres yok"}</span>
              </small>
              <p>
                {receipt.job.status === "completed"
                  ? "Yanıt ve ekran görüntüleri kaydedildi."
                  : receipt.job.status === "blocked"
                    ? "İş durdu. Ölçüm tamamlanmadı."
                    : receipt.job.claimedAt
                      ? "İstek alındı. Sonuç hazır olduğunda burada görünür."
                      : mailNote(receipt.job.mailStatus)}
              </p>
              {receipt.job.mailFailureCode && (
                <small>
                  {diagnosticForJob.message}{" "}
                  {diagnosticForJob.stage && <span>Aşama: {diagnosticForJob.stage}. </span>}
                  {diagnosticForJob.number !== null && <span>Hata numarası: {diagnosticForJob.number}.</span>}
                </small>
              )}
            </div>
          )}
          {receipt.job.status === "blocked" && (
            <p className="alert danger">{receipt.job.blockedReason || "İş durdu. Sonuç kaydedilmedi."}</p>
          )}

          {receipt.job.status === "completed" && uuid(receipt.job.resultId) && (
            <div className="dot-receipt-actions">
              <button className="button primary" onClick={() => onResult(receipt.job.resultId!)} data-testid="dot-result">
                Sonucu aç <span aria-hidden="true">↗</span>
              </button>
              <span>Yanıt ve ekran görüntüleri</span>
            </div>
          )}
          {receipt.job.mailStatus ? (
            <details className="small-details dot-receipt-envelope">
              <summary>E-posta isteğinin içeriği</summary>
              {receipt.job.mailTransport === "gmail-self" && (
                <p>{recordedOwner && recordedRecipient ? "Gönderen ve alıcı" : "Yapılandırılmış Gmail"}: {receiptRecipient ?? "Kayıtlı adres yok"}. Bu bildirim bir Dotmail mesajı veya sahiplik doğrulaması değildir.</p>
              )}
              {receipt.job.mailTransport === "gmail-dot-notice" && (
                <p>{recordedOwner ? "Gönderen" : "Yapılandırılmış Gmail"}: {receiptOwner ?? "Kayıtlı adres yok"}. {recordedRecipient ? "Alıcı" : "Yapılandırılmış alıcı"}: {receiptRecipient ?? "Kayıtlı adres yok"}. Bu e-posta yalnızca bildirimdir; gönderenin Dotmail hesabının sahibi olduğunu doğrulamaz. Bildirim, Gmail Gönderilmiş ve yerel iş kaydı bağımsız olarak eşleşirse değerlendirilir.</p>
              )}
              <p>Konu: {subjectFor(receipt.job.mailTransport)} {receipt.job.id}</p>
              <pre className="answer" data-testid="dot-mail-body">
                {mailBodyFor(receipt) ?? "İş kimliği ve doğrulama kodu (tek satır kaydı gösterilemiyor)."}
              </pre>
            </details>
          ) : ["pending", "sent_by_user"].includes(receipt.job.status) ? (
            <>
              <p className="guard">
                {receipt.job.status === "pending"
                  ? "Mesajı kontrol et, kopyala ve Dot sohbetinde kendin gönder."
                  : "Gönderim beyanın kaydedildi. Yeniden göndermen gerekmez."}
              </p>
              <label className="dot-message">
                Hazırlanan mesaj
                <textarea readOnly rows={7} ref={body} value={receipt.message} data-testid="dot-message" />
              </label>
              <div className="ask-route">
                <button className="button" type="button" data-testid="dot-copy" onClick={copy}>Mesajı kopyala</button>
                {url ? (
                  <a href={url} className="button" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" data-testid="dot-chat">
                    Dot sohbetini aç ↗
                  </a>
                ) : <small>Güvenilir bağlantı yok. Dot sohbetini ChatGPT’den kendin aç.</small>}
              </div>
              {receipt.job.status === "pending" && (
                <div className="dot-confirm">
                  <p>Gerçekten gönderdiysen işaretle. İşaretlemek mesaj göndermez.</p>
                  <button type="button" className="button primary" disabled={busy} data-testid="dot-sent" onClick={() => void action(markSent)}>Gönderdim</button>
                </div>
              )}
            </>
          ) : null}
          {receipt.job.mailStatus === "unsent" && !receipt.job.claimedAt && (
            <div className="dot-confirm">
              <p>Önceki iş değişmez. Soru yeni forma taşınır; e-posta gönderilmez.</p>
              <button type="button" className="button" disabled={busy} data-testid="dot-mail-carry" onClick={carryUnsent}>Soruyu yeni isteğe taşı</button>
            </div>
          )}
          <div className="dot-receipt-footer">
            <button disabled={busy} className="link-button" onClick={() => {
              setReceipt(null);
              if (receipt.job.mailStatus === "unsent" || receipt.job.status === "completed") forgetMailKey();
              setAccount("");
              setQuestion("");
              track.current = null;
              setInfo("");
              setErr("");
            }}>Yeni istek hazırla</button>
          </div>
        </section>
      ) : (
        <section className="block dot-request-panel" aria-label="Yeni soru">
          <form className="config-form" data-testid="dot-form" onSubmit={(e) => e.preventDefault()} ref={form}>
            <div className="import-grid">
              <label>
                Platform
                <select name="platform" data-testid="dot-platform" value={provider} onChange={(e) => {
                  setProvider(e.target.value as Job["platform"]);
                  setAccount("");
                }}>
                  {(["claude", "chatgpt", "gemini"] as const).map((p) => <option key={p} value={p}>{platform(p)}</option>)}
                </select>
              </label>
              <label>
                Hesap
                <input name="accountLabel" data-testid="dot-account" value={account} onChange={(e) => setAccount(e.target.value)}
                  maxLength={100} required autoComplete="off" list="dot-aliases" placeholder="Ör. Şirket hesabı" aria-describedby="dot-account-hint" />
                <small id="dot-account-hint">Sadece hesap takma adı; parola veya kod yazma.</small>
              </label>
              <datalist id="dot-aliases">
                {[...new Set(aliases.filter((a) => a.platform === provider).map((a) => a.accountLabel))].map((n) => <option key={n} value={n} />)}
              </datalist>
            </div>
            <label>
              Soru
              <textarea rows={4} name="promptText" data-testid="dot-prompt" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={16000} required placeholder="Neyi öğrenmek istiyorsun?" />
            </label>
            <div className="dot-send">
              <div className="dot-route-line">
                <div>
                  <span className="dot-field-label">{routeName}</span>
                  <div className="dot-recipient">{recipient && <><span>Alıcı: </span><span data-testid="dot-mail-recipient">{recipient}</span></>}</div>
                  {(isNotice || isSelf) && mail?.gmailOwner && <div className="dot-recipient">Gönderen: <span data-testid="dot-mail-sender">{mail.gmailOwner}</span></div>}
                </div>
                <span className="dot-status-pill" data-tone={canMail ? "success" : mail === null ? "neutral" : "warning"} role="status">{readyText}</span>
              </div>
              <p className="dot-send-note">
                {isNotice
                  ? "Düğmeye bastığında Gmail üzerinden Dot’a bildirim gider. Soru panelde kalır; yalnızca iş kimliği ve kontrol kodu gönderilir."
                  : "Yalnız düğmeye bastığında iş başlatılır. Soru panelde kalır; e-postada yalnızca iş kimliği ve kontrol kodu gönderilir."}
              </p>
              {!canMail && (
                <div className="dot-unavailable">
                  <p data-testid="dot-mail-unavailable">{unavailable}</p>
                  <button type="button" className="link-button" onClick={openAdvanced}>Bağlantıyı ayarla</button>
                </div>
              )}
              <button type="button" className="button primary dot-send-button" disabled={busy || !canMail} data-testid="dot-mail-send" onClick={() => create("mail")}>
                {busy ? "İşleniyor…" : "Soruyu gönder"}
              </button>
            </div>
          </form>
        </section>
      )}

      <details ref={advanced} className="block dot-advanced" data-testid="dot-advanced">
        <summary>
          <span>Bağlantı ve gelişmiş ayarlar</span>
          <small>{readyText}</small>
        </summary>
        <div className="dot-advanced-body">
          {mail && !mail.identityConfigured && (
            <div className="notice" data-testid="dot-identity-setup">
              <strong>Önce kendi Dot kimliğini tanımla.</strong>
              <p>Terminal’de proje klasöründe <code>npm run configure</code> komutunu çalıştır. Kendi Gmail adresini ve Dotmail alıcını gir. Sonra sayfayı yenile.</p>
            </div>
          )}
          <div className="dot-connection-controls">
            <label>
              Gönderim kanalı
              <select data-testid="dot-transport" disabled={busy || !mail?.identityConfigured} value={via ?? "apple-mail"} onChange={(e) => {
                const selected = e.target.value as MailChannel;
                if (!mail || !(selected === "apple-mail" ? mail.apple : selected === "gmail-self" ? mail.self : selected === "gmail-dot-notice" ? mail.notice : selected === "microsoft-graph" && mail.graph)) return;
                explicitChannel.current = true;
                setVia(selected);
                setDiagnostic(null);
              }}>
                <option value="gmail-dot-notice" disabled={!mail?.notice}>Gmail bildirimi → Dot {mail?.notice ? "(hazır)" : "(hazır değil)"}</option>
                <option value="gmail-self" disabled={!mail?.self}>Kişisel Gmail gelen kutusu {mail?.self ? "(bağlı)" : "(bağlı değil)"}</option>
                <option value="gmail-smtp" disabled>Gmail SMTP → Dotmail (eski; yalnız geçmiş kayıtlar)</option>
                <option value="apple-mail" disabled={!mail?.apple}>Apple Mail {mail?.apple ? "(yerel)" : "(hazır değil)"}</option>
                <option value="microsoft-graph" disabled={!mail?.graph}>Microsoft Graph {mail?.graph ? "(bağlı; isteğe bağlı)" : "(etkin değil)"}</option>
              </select>
            </label>
            <button type="button" className="button" data-testid="dot-mail-check" disabled={busy || !canMail} onClick={() => void action(checkOnly)}>Göndermeden kontrol et</button>
          </div>
          <small>
            {isNotice
              ? "Gmail adresinden sabit Dot alıcısına bildirim gönderilir. Gönderen Dotmail sahibi olarak doğrulanmış sayılmaz; Gmail Gönderilmiş ve yerel iş kaydı bağımsız eşleştirilir."
              : isSelf
                ? "Mesaj kendi Gmail adresinden aynı gelen kutusuna gider. Dotmail kullanılmaz; bu bir hesap sahipliği doğrulaması değildir."
                : via === "microsoft-graph"
                ? "Microsoft Graph yalnız açık seçiminle doğrulanmış kişisel Microsoft hesabını kullanır."
                : "Gönderim Mac’teki yapılandırılmış Apple Mail hesabından yapılır."}{" "}
            Hata olursa başka kanaldan gönderilmez.
          </small>
          <small>Hazırlık kontrolü hesap/erişim durumuna bakar; taslak, iş veya e-posta oluşturmaz.</small>
          {diagnostic && (
            <div className="notice" role="status" data-testid="dot-mail-check-result">
              <b>{diagnostic.ready ? "Hesap ve erişim izni hazır." : "Mail hazırlık kontrolü tamamlanamadı."}</b>
              <p>E-posta gönderilmedi. Bu kontrol teslimatı garanti etmez.</p>
              {diagnostic.message && <p>{diagnostic.message}</p>}
              <small>Kontrol: {when(diagnostic.at)} TSİ · Aşama: {diagnostic.stage}{diagnostic.number !== null ? " · Hata numarası: " + diagnostic.number : ""}</small>
            </div>
          )}
          {!mail?.self && !mail?.notice && (
            <details className="small-details" data-testid="dot-gmail-setup">
              <summary>Gmail bağlantısını kur</summary>
              <p>İki Gmail yolu da aynı yerel bağlantıyı kullanır. Kimlik kurulumunu tamamladıktan sonra proje klasöründe kendi Gmail adresinle şu komutu çalıştır:</p>
              <code>npm run gmail-self:connect -- {mail?.gmailOwner ?? "‹kendi Gmail adresin›"}</code>
              <p>Uygulama şifresini yalnız Mac’indeki Terminal’in gizli istemine gir; panele veya sohbete yazma. Sonra Yenile’ye bas.</p>
            </details>
          )}
          <details className="small-details">
            <summary>E-postanın konusunu ve tam içeriğini gör</summary>
            <p>Konu: {subjectFor(via)} &lt;iş kimliği&gt;</p>
            <small>
              {isNotice
                ? "Bu bildirim tek başına yetki vermez; Gmail Gönderilmiş ve yerel iş kaydı, iş kimliği ve CHECK koduyla bağımsız eşleştirilir."
                : isSelf
                  ? "Göndereni ve alıcısı eşleşen Gmail bildirimi, geçerli CHECK koduyla birlikte paneldeki işe bağlanır."
                  : "Kişisel Dot, göndereni doğruladıktan sonra paneldeki işe ulaşır."}{" "}
              İş kimliği ve kod kayıt sırasında belirlenir.
            </small>
            <pre className="answer" data-testid="dot-mail-preview">
              {markerFor(via) + " JOB=<iş kimliği> CHECK=<64 haneli onaltılık kontrol kodu>"}
            </pre>
          </details>
          {!receipt && (
            <div className="dot-manual-route">
              {configured === true && mail?.identityConfigured ? (
                <>
                  <small>Alternatif olarak tam soruyu ve hesap takma adını içeren bir sohbet taslağı hazırlayabilirsin. Panel mesajı kendiliğinden göndermez.</small>
                  <button type="button" className="link-button" disabled={busy} data-testid="dot-create" onClick={() => create("chat")}>Mesajı hazırla</button>
                </>
              ) : configured === false ? <small>İsteğe bağlı kişisel sohbet bağlantısı yapılandırılmamış.</small> : null}
            </div>
          )}
        </div>
      </details>

      <section className="block dot-history">
        <div className="block-head">
          <div>
            <h2>Son istekler</h2>
            {shouldTrack && <p>Durumlar bu sekme açıkken güncellenir.</p>}
            {statusReadFailed && <p role="status">Güncel durum alınamadı. Son kayıt gösteriliyor.</p>}
          </div>
          <button className="button" disabled={busy} onClick={() => void action(refresh)} data-testid="dot-refresh">Yenile</button>
        </div>
        {jobs.length ? (
          <ul className="dot-history-list">
            {jobs.map((j) => (
              <li key={j.id} className={receipt?.job.id === j.id ? "dot-history-selected" : undefined}>
                <div className="dot-history-text">
                  <strong className="dot-row-question">{j.promptText}</strong>
                  <small>{platform(j.platform)} · {j.accountLabel} · {when(j.updatedAt || j.createdAt)} TSİ</small>
                </div>
                <span className="dot-status-pill" data-tone={tone(j)}>{jobLabel(j)}</span>
                <button className="link-button" disabled={busy} onClick={() => void action(() => show(j.id))} data-testid="dot-open-job">İncele</button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty-inline">
            {configured === null ? err ? "İstek listesi alınamadı." : "İstekler yükleniyor…" : "Henüz istek yok."}
          </div>
        )}
      </section>
    </div>
  );
}
