import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  isFixture,
  msg,
  norm,
  type State,
  type Mutate,
  type Prompt,
} from "./api";
export type Editor = {
  kind: "schedule" | "prompt" | "entity" | "account";
  prompt?: Prompt;
};
export function Modal({
  title,
  children,
  onClose,
  description,
  wide = false,
  allowClose = true,
  surface,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  description?: string;
  wide?: boolean;
  allowClose?: boolean;
  surface?: "simple-detail" | "simple-ask" | "simple-import" | "simple-edit";
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const cb = useRef(onClose);
  cb.current = onClose;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const previous = document.activeElement;
    el.showModal();
    return () => {
      el.close();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={["dialog", wide && "wide", surface].filter(Boolean).join(" ")}
      aria-labelledby="dialog-title"
      aria-describedby={description ? "dialog-desc" : undefined}
      onCancel={(e) => {
        e.preventDefault();
        if (allowClose) cb.current();
      }}
    >
      <header className="dialog-head">
        <div>
          <h2 id="dialog-title">{title}</h2>
          {description && <p id="dialog-desc">{description}</p>}
        </div>
        <button
          className="icon-button"
          type="button"
          aria-label="Pencereyi kapat"
          onClick={onClose}
          disabled={!allowClose}
        >
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function EditForm({
  editor,
  state,
  mutate,
  onClose,
}: {
  editor: Editor;
  state: State;
  mutate: Mutate;
  onClose: () => void;
}) {
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const { kind, prompt } = editor;
  const accounts = state.accounts.filter(
    (a) => isFixture(a.platform) && norm(a.status) === "READY",
  );
  const descriptions = {
    schedule: "Yerel testin sorusunu ve tekrar aralığını seç.",
    prompt: "Düzenlediğin sorunun eski yanıtları değişmez.",
    entity: "Yanıtlarda aramak istediğin markayı ekle.",
    account: "Yalnızca yerel test içindir; oturum veya parola gerekmez.",
  };
  const titles = {
    schedule: "Yeni plan",
    prompt: prompt ? "Soruyu düzenle" : "Yeni soru",
    entity: "Yeni marka",
    account: "Yeni test hesabı",
  };
  async function submit(evt: FormEvent<HTMLFormElement>) {
    evt.preventDefault();
    if (pending) return;
    const data = new FormData(evt.currentTarget);
    const s = (n: string) => String(data.get(n) ?? "").trim();
    let path = "",
      body: object = {},
      method: "POST" | "PATCH" = "POST";
    try {
      if (!s("label")) throw new Error("Bir ad gir.");
      if (kind === "prompt") {
        if (!s("text")) throw new Error("Soru metni boş bırakılamaz.");
        path = prompt
          ? "/api/prompts/" + encodeURIComponent(prompt.id)
          : "/api/prompts";
        body = { label: s("label"), text: s("text") };
        if (prompt) method = "PATCH";
      }
      if (kind === "entity") {
        path = "/api/entities";
        body = {
          name: s("label"),
          aliases: [
            ...new Set(
              s("aliases")
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean),
            ),
          ],
        };
      }
      if (kind === "account") {
        path = "/api/accounts";
        body = {
          label: s("label"),
          platform: "fixture",
          scenario: s("scenario") || "success",
        };
      }
      if (kind === "schedule") {
        const ids = data.getAll("accountId").map(String);
        if (!s("promptId") || !ids.length)
          throw new Error("En az bir soru ve bir hazır test hesabı seç.");
        path = "/api/schedules";
        body = {
          label: s("label"),
          promptId: s("promptId"),
          accountIds: ids,
          intervalHours: Number(s("intervalHours")),
          enabled: data.get("enabled") === "on",
        };
      }
      setPending(true);
      setError("");
      await mutate(path, body, method);
      onClose();
    } catch (e) {
      setError(msg(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <Modal
      title={titles[kind]}
      description={descriptions[kind]}
      surface="simple-edit"
      onClose={onClose}
      allowClose={!pending}
    >
      <form
        onSubmit={submit}
        className="config-form"
        data-testid={"form-" + kind}
      >
        <label>
          {kind === "entity"
            ? "Marka adı"
            : kind === "account"
              ? "Hesap etiketi"
              : kind === "schedule"
                ? "Plan adı"
                : "Soru adı"}
          <input
            autoFocus
            name="label"
            maxLength={kind === "entity" ? 90 : 100}
            required
            defaultValue={prompt?.label ?? ""}
          />
        </label>
        {kind === "prompt" && (
          <label>
            Soru metni
            <textarea
              name="text"
              rows={5}
              required
              maxLength={2500}
              defaultValue={prompt?.text ?? ""}
            />
          </label>
        )}
        {kind === "entity" && (
          <label>
            Alternatif yazımlar <span className="muted">(isteğe bağlı)</span>
            <input
              name="aliases"
              maxLength={400}
              placeholder="Ör. Marka A, Marka-A"
            />
            <small>Birden fazla yazımı virgülle ayır.</small>
          </label>
        )}
        {kind === "account" && (
          <label>
            Test senaryosu
            <select name="scenario" defaultValue="success">
              <option value="success">Tam yanıt</option>
              <option value="partial">Tamamlanmayan yanıt</option>
              <option value="ui_changed">Arayüz değişikliği</option>
              <option value="auth">Oturum gereksinimi</option>
              <option value="captcha">İnsan doğrulaması gereksinimi</option>
            </select>
            <small>
              Seçimin yalnızca yerel sayfanın davranışını değiştirir.
            </small>
          </label>
        )}
        {kind === "schedule" && (
          <>
            <label>
              Soru
              <select name="promptId" required>
                {state.prompts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} · v{p.version}
                  </option>
                ))}
              </select>
            </label>
            <fieldset>
              <legend>Test hesapları</legend>
              {accounts.length ? (
                accounts.map((a, i) => (
                  <label className="check" key={a.id}>
                    <input
                      name="accountId"
                      type="checkbox"
                      value={a.id}
                      defaultChecked={i === 0}
                    />
                    {a.label}
                  </label>
                ))
              ) : (
                <p>Hazır test hesabı yok.</p>
              )}
            </fieldset>
            <label>
              Tekrar aralığı
              <select name="intervalHours" defaultValue="6">
                <option value="1">Saatlik</option>
                <option value="6">6 saatte bir</option>
                <option value="24">Günlük</option>
              </select>
            </label>
            <label className="check">
              <input type="checkbox" name="enabled" />
              Otomatik çalıştırmayı etkinleştir
            </label>
          </>
        )}
        {error && (
          <p className="alert danger" role="alert">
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
            disabled={
              pending ||
              (kind === "schedule" &&
                (!state.prompts.length || !accounts.length))
            }
            data-testid="save-form"
          >
            {pending ? "Kaydediliyor…" : "Kaydet"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
