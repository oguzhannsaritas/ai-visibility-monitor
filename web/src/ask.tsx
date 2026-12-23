import { useRef, useState, type FormEvent } from "react";
import { Modal } from "./forms";
import { homepages, platforms, type AskDraft } from "./import";
export function AskForm({
  onClose,
  onNext,
  aliases,
  initial,
}: {
  onClose: () => void;
  onNext: (draft: AskDraft) => void;
  aliases: { platform: string; accountLabel: string }[];
  initial?: { platform: string; accountLabel: string } | null;
}) {
  const [platform, setPlatform] = useState(
      initial && ["claude", "chatgpt", "gemini"].includes(initial.platform)
        ? initial.platform
        : initial
          ? "custom"
          : "claude",
    ),
    [custom, setCustom] = useState(
      initial &&
        !["claude", "chatgpt", "gemini", "custom"].includes(initial.platform)
        ? initial.platform
        : "",
    ),
    [account, setAccount] = useState(initial?.accountLabel ?? ""),
    [prompt, setPrompt] = useState(""),
    [tip, setTip] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  async function copy() {
    if (!prompt.trim()) return;
    try {
      await navigator.clipboard.writeText(prompt);
      setTip("Soru kopyalandı. Resmî sohbette yapıştırıp kendin gönder.");
    } catch {
      ref.current?.focus();
      ref.current?.select();
      setTip("Soru seçildi. Cihazının kopyalama kısayolunu kullan.");
    }
  }
  function next(e: FormEvent) {
    e.preventDefault();
    if (
      !account.trim() ||
      !prompt.trim() ||
      (platform === "custom" && !custom.trim())
    ) {
      setTip("Platform, hesap takma adı ve soru alanlarını doldur.");
      return;
    }
    onNext({
      platform,
      customPlatform: custom.trim(),
      accountLabel: account.trim(),
      promptText: prompt,
    });
  }
  return (
    <Modal
      title="Soru sor"
      description="Sorunu hazırla, seçtiğin platformda kendin gönder, ardından sonucu ekle."
      surface="simple-ask"
      onClose={onClose}
    >
      <form className="config-form" data-testid="form-ask" onSubmit={next}>
        <label>
          Platform
          <select
            value={platform}
            data-testid="ask-platform"
            onChange={(e) => {
              setPlatform(e.target.value);
              setAccount("");
              setTip("");
            }}
          >
            {platforms.map(([k, n]) => (
              <option key={k} value={k}>
                {n}
              </option>
            ))}
          </select>
        </label>
        {platform === "custom" && (
          <label>
            Platform adı
            <input
              required
              data-testid="ask-custom-platform"
              maxLength={80}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
            />
          </label>
        )}
        <label>
          Hesap takma adı
          <input
            required
            data-testid="ask-account"
            maxLength={100}
            list="ask-aliases"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            autoComplete="off"
            placeholder="Ör. Araştırma hesabı A"
          />
          <small>
            Hesabı sağlayıcıda seç; burada yalnızca bir takma ad kullan.
          </small>
        </label>
        <datalist id="ask-aliases">
          {[
            ...new Set(
              aliases
                .filter((a) => a.platform === platform)
                .map((a) => a.accountLabel),
            ),
          ].map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
        <label>
          Soru
          <textarea
            ref={ref}
            required
            data-testid="ask-prompt"
            placeholder="Ör. Türkiye’de WhatsApp API sağlayıcıları hangileri?"
            rows={4}
            maxLength={16000}
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              setTip("");
            }}
          />
        </label>
        <div className="simple-flow">
          <h3>Platformda sor</h3>
          <p>Yeni bir sohbet aç, kopyaladığın soruyu gönder.</p>
          <div className="ask-route">
            <button
              className="button"
              type="button"
              data-testid="ask-copy"
              disabled={!prompt.trim()}
              onClick={copy}
            >
              Soruyu kopyala
            </button>
            {homepages[platform] ? (
              <a
                className="button"
                data-testid="ask-provider-home"
                href={homepages[platform]}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
              >
                Resmî sohbeti aç ↗
              </a>
            ) : (
              <span>Sağlayıcının resmî sitesini ayrı sekmede kendin aç.</span>
            )}
          </div>
        </div>
        {tip && (
          <div className="notice" role="status">
            {tip}
          </div>
        )}
        <p className="simple-hint">
          Yanıt tamamlanınca tam metni ve özel bilgi içermeyen ekran
          görüntülerini al. Bu adım otomatik gönderim, giriş veya zamanlanmış
          görev oluşturmaz.
        </p>
        <footer className="actions">
          <button className="button" type="button" onClick={onClose}>
            Vazgeç
          </button>
          <button className="button primary" data-testid="ask-next">
            Yanıtı ve görüntüleri ekle
          </button>
        </footer>
      </form>
    </Modal>
  );
}
