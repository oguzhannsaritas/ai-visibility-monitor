export type Prompt = {
  id: string;
  label: string;
  text: string;
  version: number;
};
export type Entity = { id: string; name: string; aliases: string[] };
export type Account = {
  id: string;
  label: string;
  platform: string;
  status: string;
  source: string;
};
export type Schedule = {
  id: string;
  label: string;
  promptId: string;
  accountIds: string[];
  intervalHours: number;
  enabled: boolean;
  nextAt: string | null;
};
export type Run = {
  id: string;
  promptText: string;
  accountLabel: string;
  platform: string;
  source: string;
  status: string;
  capturedAt?: string | null;
  customPlatform?: string | null;
  importedAt?: string | null;
  captureTimeBasis?: string | null;
  textBasis?: "operator_copy" | "screenshot_transcription" | null;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  observedModel: string | null;
  webSearch: string | null;
  errorCode: string | null;
};
export type Metric = {
  name: string;
  present: number;
  visibility: number | null;
  first: number;
  meanRank: number | null;
  share: number | null;
};
export type State = {
  runtime?: { mode: "local" | "cloud"; source: string; uiMode?: string };
  importAccounts?: { platform: string; accountLabel: string }[];
  providers?: Array<{
    platform: string;
    label: string;
    review: string;
    adapter: string;
    providerEnabled: boolean;
    plan: string | null;
    expiresOn: string | null;
  }>;
  project: { id: string; name: string };
  prompts: Prompt[];
  entities: Entity[];
  accounts: Account[];
  schedules: Schedule[];
  runs: Run[];
  metrics: {
    valid: number;
    total: number;
    rankable: number;
    first: number;
    totalSuccessRate: number | null;
    entities: Metric[];
  };
};
export type Detail = {
  run: Run;
  answer: {
    text: string;
    sha256: string;
    url: string | null;
    capturedAt?: string | null;
    textBasis?: "operator_copy" | "screenshot_transcription" | null;
  } | null;
  artifacts: { label: string; url: string; sha256: string; mime?: string }[];
  mentions: {
    name: string;
    alias: string;
    start: number;
    end: number;
    snippet: string;
    rank: number | null;
    category: string | null;
  }[];
  events: { type: string; at: string; message: string }[];
};
export type Mutate = (
  path: string,
  body: object,
  method?: "POST" | "PATCH",
) => Promise<void>;
const formatter = new Intl.DateTimeFormat("tr-TR", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Istanbul",
});
export const when = (iso: string | null) =>
  iso && !Number.isNaN(Date.parse(iso)) ? formatter.format(new Date(iso)) : "—";
export const pretty = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n)
    ? n.toLocaleString("tr-TR", { maximumFractionDigits: 1 })
    : "—";
export const pct = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? "%" + pretty(n) : "—";
export const norm = (s: string | null | undefined) =>
  String(s ?? "")
    .toUpperCase()
    .replaceAll("-", "_");
const messages: Record<string, string> = {
  IMPORTED: "İçe aktarıldı",
  QUEUED: "Sırada",
  PENDING: "Bekliyor",
  RUNNING: "Çalışıyor",
  WAITING: "Bekliyor",
  WAITING_RESPONSE: "Yanıt bekleniyor",
  CAPTURING: "Görüntü alınıyor",
  ANALYZING: "Analiz ediliyor",
  SUCCEEDED: "Tamamlandı",
  SUCCESS: "Tamamlandı",
  COMPLETE: "Tamamlandı",
  COMPLETED: "Tamamlandı",
  FAILED: "Başarısız",
  ERROR: "Hata",
  CANCELLED: "İptal edildi",
  TIMED_OUT: "Süre doldu",
  TIMEOUT: "Süre doldu",
  BLOCKED: "Engellendi",
  CAPTCHA_REQUIRED: "Doğrulama gerekli",
  AUTH_REQUIRED: "Oturum gerekli",
  RATE_LIMITED: "Kullanım sınırı",
  UI_CHANGED: "Arayüz değişti",
  READY: "Hazır",
  ACTIVE: "Etkin",
  AVAILABLE: "Kullanılabilir",
  PAUSED: "Duraklatıldı",
  LOCKED: "Kilitli",
  DISABLED: "Devre dışı",
  OFF: "Kapalı",
  ON: "Açık",
  UNKNOWN: "Bilinmiyor",
};
export const label = (s: string | null | undefined) =>
  messages[norm(s)] ?? (s || "—");
export const ok = (s: string) =>
  [
    "IMPORTED",
    "SUCCEEDED",
    "SUCCESS",
    "COMPLETE",
    "COMPLETED",
    "READY",
    "ACTIVE",
    "AVAILABLE",
  ].includes(norm(s));
export const active = (s: string) =>
  [
    "QUEUED",
    "RUNNING",
    "PENDING",
    "WAITING",
    "WAITING_RESPONSE",
    "CAPTURING",
    "ANALYZING",
  ].includes(norm(s));
export const isFixture = (s: string) => s.toLowerCase().includes("fixture");
export const isImport = (s: string) => s === "operator_import";
export const sourceName = (s: string) =>
  isImport(s)
    ? "Operatör aktarımı"
    : isFixture(s)
      ? "Yerel test"
      : "Diğer kaynak";
export const platform = (s: string) =>
  isFixture(s)
    ? "Yerel test"
    : ((
        {
          claude: "Claude",
          chatgpt: "ChatGPT",
          gemini: "Gemini",
          custom: "Diğer",
        } as Record<string, string>
      )[s] ?? s);
export async function api<T>(
  path: string,
  body?: object,
  method: "POST" | "PATCH" = "POST",
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : method,
    signal,
    credentials: "same-origin",
    cache: "no-store",
    headers:
      body === undefined
        ? { Accept: "application/json" }
        : {
            "Content-Type": "application/json",
            "X-AVM-Request": "local",
            Accept: "application/json",
          },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(
      String(
        payload?.message ??
          payload?.error ??
          "İstek tamamlanamadı (" + response.status + ").",
      ),
    );
  if (!payload) throw new Error("Sunucudan geçerli bir yanıt alınamadı.");
  return payload as T;
}
export const msg = (err: unknown) =>
  err instanceof Error ? err.message : "İşlem tamamlanamadı.";
export function localAsset(path: string) {
  try {
    const u = new URL(path, window.location.origin);
    return u.origin === window.location.origin && u.pathname.startsWith("/api/")
      ? u.pathname + u.search
      : null;
  } catch {
    return null;
  }
}

// Links are displayed only after an explicit click, and are never fetched by the app.
export function officialChatUrl(
  provider: string,
  value: unknown,
): string | null {
  if (typeof value !== "string" || value.length > 500 || /[\s\\?#]/.test(value))
    return null;
  const prefixes: Record<string, string> = {
    claude: "https://claude.ai/chat/",
    chatgpt: "https://chatgpt.com/c/",
    gemini: "https://gemini.google.com/app/",
  };
  if (!Object.hasOwn(prefixes, provider)) return null;
  const prefix = prefixes[provider];
  if (!value.startsWith(prefix)) return null;
  return /^[A-Za-z0-9_-]{6,128}\/?$/.test(value.slice(prefix.length))
    ? value
    : null;
}
