import { useRef, useState, type FormEvent } from "react";
import { api, msg, officialChatUrl } from "./api";
import { Modal } from "./forms";

const MIB = 1024 * 1024;
export const platforms = [
  ["claude", "Claude"],
  ["chatgpt", "ChatGPT"],
  ["gemini", "Gemini"],
  ["custom", "Diğer"],
];
export const homepages: Record<string, string> = {
  claude: "https://claude.ai/",
  chatgpt: "https://chatgpt.com/",
  gemini: "https://gemini.google.com/",
};
function optionalChatLink(provider: string, raw: string) {
  const value = raw.trim();
  if (!value || provider === "custom") return null;
  const url = officialChatUrl(provider, value);
  if (!url)
    throw new Error(
      "Yalnızca seçtiğin platformun normal sohbet bağlantısını gir; sorgu parametresi veya # ekleme.",
    );
  return url;
}
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const localNow = () => {
  const d = new Date(),
    two = (x: number) => String(x).padStart(2, "0");
  return (
    d.getFullYear() +
    "-" +
    two(d.getMonth() + 1) +
    "-" +
    two(d.getDate()) +
    "T" +
    two(d.getHours()) +
    ":" +
    two(d.getMinutes())
  );
};
function validateFiles(files: File[]) {
  if (files.length < 1 || files.length > 4)
    throw new Error("Bir ile dört arasında ekran görüntüsü seç.");
  if (
    files.some(
      (f) => !["image/png", "image/jpeg"].includes(f.type) || f.size === 0,
    )
  )
    throw new Error(
      "Yalnızca boş olmayan PNG veya JPEG görüntüleri kabul edilir.",
    );
  if (files.some((f) => f.size > 3 * MIB))
    throw new Error("Her görüntü en fazla 3 MiB olabilir.");
  if (files.reduce((n, f) => n + f.size, 0) > 6 * MIB)
    throw new Error("Görüntülerin toplamı 6 MiB sınırını aşıyor.");
}
function convert(file: File): Promise<{ mime: string; dataBase64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(new Error("Görüntü okunamadı; dosyayı yeniden seç."));
    reader.onabort = reader.onerror;
    reader.onload = () => {
      const value = typeof reader.result === "string" ? reader.result : "",
        head = "data:" + file.type + ";base64,";
      if (!value.startsWith(head) || value.length === head.length) {
        reject(new Error("Görüntü okunamadı."));
        return;
      }
      resolve({ mime: file.type, dataBase64: value.slice(head.length) });
    };
    reader.readAsDataURL(file);
  });
}
export type AskDraft = {
  platform: string;
  customPlatform: string;
  accountLabel: string;
  promptText: string;
};
export function ImportForm({
  onClose,
  onImported,
  importAccounts = [],
  draft,
}: {
  onClose: () => void;
  onImported: (id: string) => void;
  draft?: AskDraft | null;
  importAccounts?: { platform: string; accountLabel: string }[];
}) {
  const [platform, setPlatform] = useState(draft?.platform ?? "claude"),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [selection, setSelection] = useState("");
  const inFlight = useRef(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (inFlight.current) return;
    const f = e.currentTarget,
      data = new FormData(f),
      val = (name: string) => String(data.get(name) ?? "");
    const files = Array.from(
      (f.elements.namedItem("screenshots") as HTMLInputElement).files ?? [],
    );
    try {
      validateFiles(files);
      if (
        !val("accountLabel").trim() ||
        !val("promptText").trim() ||
        !val("answerText").trim() ||
        (platform === "custom" && !val("customPlatform").trim())
      )
        throw new Error("Zorunlu alanlar boş bırakılamaz.");
      if (data.get("permission") !== "on")
        throw new Error(
          "Paylaşım yetkisini ve kişisel veri kontrolünü onayla.",
        );
      const wall = val("captured"),
        t = Date.parse(wall);
      if (!Number.isFinite(t) || t > Date.now() + 5 * 60000)
        throw new Error("Geçerli, gelecekte olmayan bir yakalama zamanı gir.");
      const sourceUrl = optionalChatLink(platform, val("sourceUrl"));
      inFlight.current = true;
      setPending(true);
      setError("");
      const screenshots = await Promise.all(files.map(convert));
      const r = await api<{ id: string; source: string }>("/api/imports", {
        platform,
        ...(platform === "custom"
          ? { customPlatform: val("customPlatform").trim() }
          : {}),
        accountLabel: val("accountLabel").trim(),
        promptText: val("promptText"),
        answerText: val("answerText"),
        textBasis: val("textBasis") || "operator_copy",
        capturedAt: new Date(t).toISOString(),
        captureTimeBasis: val("captureTimeBasis") || "operator_reported",
        ...(sourceUrl ? { sourceUrl } : {}),
        observedModel: val("observedModel").trim() || null,
        webSearch: val("webSearch"),
        permissionConfirmed: true,
        screenshots,
      });
      if (typeof r?.id !== "string" || !r.id || r.source !== "operator_import")
        throw new Error(
          "Sunucudan kayıt kimliği doğrulanamadı. Tekrar göndermeden önce Geçmiş’i kontrol et.",
        );
      onImported(r.id);
    } catch (ex) {
      setError(msg(ex));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return (
    <Modal
      wide
      title="Gerçek sonuç ekle"
      description="Normal sohbetten aldığın gerçek yanıtı ve ekran görüntülerini kaydet."
      surface="simple-import"
      onClose={onClose}
      allowClose={!pending}
    >
      <form data-testid="form-import" className="config-form" onSubmit={submit}>
        <fieldset disabled={pending} className="import-fields">
          <legend>1. Kaynak</legend>
          <div className="import-grid">
            <label>
              Platform
              <select
                name="platform"
                data-testid="import-platform"
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
              >
                {platforms.map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {platform === "custom" && (
              <label>
                Platform adı
                <input
                  name="customPlatform"
                  defaultValue={draft?.customPlatform ?? ""}
                  data-testid="import-custom-platform"
                  maxLength={80}
                  required
                />
              </label>
            )}
            <label>
              Hesap takma adı
              <input
                name="accountLabel"
                defaultValue={draft?.accountLabel ?? ""}
                list="import-aliases"
                data-testid="import-account"
                maxLength={100}
                placeholder="Ör. Araştırma hesabı A"
                autoComplete="off"
                required
              />
              <datalist id="import-aliases">
                {[
                  ...new Set(
                    importAccounts
                      .filter((a) => a.platform === platform)
                      .map((a) => a.accountLabel),
                  ),
                ].map((a) => (
                  <option key={a} value={a} />
                ))}
              </datalist>
              <small>E-posta yerine bir takma ad kullan.</small>
            </label>
            <label>
              Yakalama zamanı
              <input
                type="datetime-local"
                name="captured"
                data-testid="import-captured"
                defaultValue={localNow()}
                required
              />
              <small>Cihaz saat dilimi: {zone}</small>
            </label>
            <label>
              Saatin kaynağı
              <select
                name="captureTimeBasis"
                data-testid="import-time-basis"
                defaultValue="operator_reported"
              >
                <option value="operator_reported">
                  Operatörün not ettiği saat
                </option>
                <option value="artifact_timestamp">
                  Görüntü, dosya veya teslim kaydındaki saat
                </option>
              </select>
            </label>
            <label>
              Görünen model <span className="muted">(isteğe bağlı)</span>
              <input
                name="observedModel"
                data-testid="import-model"
                maxLength={100}
                placeholder="Ekranda yazmıyorsa boş bırak"
              />
            </label>
            <label>
              Web araması
              <select
                name="webSearch"
                data-testid="import-search"
                defaultValue="UNKNOWN"
              >
                <option value="UNKNOWN">Bilinmiyor</option>
                <option value="ON">Açık</option>
                <option value="OFF">Kapalı</option>
              </select>
            </label>
          </div>
          <p className="source-help">
            Hesabı sağlayıcının sitesinden seç.{" "}
            {homepages[platform] && (
              <a
                data-testid="provider-home"
                href={homepages[platform]}
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                target="_blank"
              >
                Resmî siteyi yeni sekmede aç ↗
              </a>
            )}
          </p>
          {platform !== "custom" && (
            <label key={platform}>
              Sohbet bağlantısı <span className="muted">(isteğe bağlı)</span>
              <input
                type="url"
                name="sourceUrl"
                data-testid="import-source-url"
                autoComplete="off"
                maxLength={500}
              />
              <small>
                Normal sohbetin adresi; uygulama bağlantıyı ziyaret etmez.
              </small>
            </label>
          )}
        </fieldset>
        <div className="simple-section-title">
          <h3>2. Soru ve yanıt</h3>
        </div>
        <label>
          Tam soru
          <textarea
            name="promptText"
            defaultValue={draft?.promptText ?? ""}
            data-testid="import-prompt"
            rows={3}
            required
            maxLength={16000}
            spellCheck={false}
          />
        </label>
        <label>
          Tam yanıt
          <textarea
            name="answerText"
            data-testid="import-answer"
            rows={6}
            required
            maxLength={120000}
            spellCheck={false}
          />
          <small>Özetleme; tam yanıtı olduğu gibi ekle.</small>
        </label>
        <label>
          Yanıt metninin kaynağı
          <select
            name="textBasis"
            data-testid="import-text-basis"
            defaultValue="operator_copy"
          >
            <option value="operator_copy">Sohbetten kopyalandı</option>
            <option value="screenshot_transcription">
              Ekran görüntülerinden aktarıldı
            </option>
          </select>
        </label>
        <div className="simple-section-title">
          <h3>3. Ekran görüntüleri</h3>
        </div>
        <label className="simple-upload">
          Dosyaları seç
          <input
            name="screenshots"
            data-testid="import-files"
            type="file"
            accept="image/png,image/jpeg"
            multiple
            required
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              setSelection(
                files.length
                  ? files.length +
                      " görüntü · " +
                      (
                        files.reduce((sum, f) => sum + f.size, 0) / MIB
                      ).toLocaleString("tr-TR", { maximumFractionDigits: 2 }) +
                      " MiB"
                  : "",
              );
              try {
                validateFiles(files);
                setError("");
              } catch (ex) {
                setError(msg(ex));
              }
            }}
          />
          <small>
            1–4 PNG/JPEG · Dosya başına 3 MiB, toplam 6 MiB. Dosya adları
            gönderilmez.
          </small>
          {selection && <small aria-live="polite">{selection}</small>}
        </label>
        <p className="simple-hint">
          Metin, model ve çekim zamanı senin bildirdiğin şekilde kaydedilir;
          panel bunları bağımsız doğrulamaz.
        </p>
        <label className="check import-consent">
          <input
            type="checkbox"
            required
            name="permission"
            data-testid="import-permission"
          />
          <span>
            Bu içeriği kopyalama yetkim var. Kişisel bilgi, özel sohbet başlığı,
            parola, doğrulama kodu veya erişim anahtarı bulunmadığını kontrol
            ettim.
          </span>
        </label>
        {error && (
          <p role="alert" className="alert danger">
            {error}
          </p>
        )}
        <footer className="actions">
          <button
            type="button"
            className="button"
            disabled={pending}
            onClick={onClose}
          >
            Vazgeç
          </button>
          <button
            className="button primary"
            data-testid="submit-import"
            disabled={pending}
          >
            {pending ? "Kaydediliyor…" : "Sonucu kaydet"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
