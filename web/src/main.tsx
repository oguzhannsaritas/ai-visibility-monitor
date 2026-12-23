import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import {
  api,
  when,
  pretty,
  pct,
  msg,
  ok,
  active,
  isFixture,
  sourceName,
  norm,
  platform,
  label,
  type State,
  type Run,
  type Mutate,
} from "./api";
import { EditForm, type Editor } from "./forms";
import { RunDetail } from "./detail";
import { ImportForm, homepages, type AskDraft } from "./import";
import { AskForm } from "./ask";
import { DotJobs } from "./dot-jobs";
import "./styles.css";
type Tab = "overview" | "dot" | "schedules" | "history" | "settings";
type Workspace = State & {
  cohorts?: { key: string; label: string }[];
  selectedCohort?: string | null;
  metrics: State["metrics"] & {
    cohortLabel?: string;
    trend?: {
      day: string;
      valid: number;
      present: number;
      visibility: number | null;
    }[];
  };
};
const tabs: { key: Tab; label: string; icon: string }[] = [
  { key: "dot", label: "Soru sor", icon: "plus" },
  { key: "schedules", label: "Ölçüm planları", icon: "clock" },
  { key: "history", label: "Geçmiş", icon: "history" },
  { key: "overview", label: "Analiz", icon: "overview" },
  { key: "settings", label: "Ayarlar", icon: "settings" },
];
const pages: Record<Tab, { title: string; sub: string }> = {
  overview: {
    title: "Analiz",
    sub: "Markalarının gerçek yanıtlarda nasıl göründüğünü incele.",
  },
  dot: {
    title: "Soru sor",
    sub: "Platformunu seç, sorunu gönder, gerçek yanıtı ve ekran görüntülerini takip et.",
  },
  schedules: {
    title: "Ölçüm planları",
    sub: "Soruları, hesapları ve çalışma aralıklarını bir araya getir.",
  },
  history: {
    title: "Geçmiş",
    sub: "Kaydedilen gerçek yanıtlar ve ekran görüntüleri.",
  },
  settings: {
    title: "Ayarlar",
    sub: "Kayıtlı sorular, izlenen markalar ve hesaplar.",
  },
};
const glyphs: Record<string, ReactNode> = {
  overview: (
    <>
      <rect x="3" y="3" width="7" height="8" rx="1" />
      <rect x="14" y="3" width="7" height="5" rx="1" />
      <rect x="14" y="12" width="7" height="9" rx="1" />
      <rect x="3" y="15" width="7" height="6" rx="1" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  history: (
    <>
      <path d="M3.5 10a8.5 8.5 0 1 1 1.5 7M3.5 4v6h6M12 7v5l3 2" />
    </>
  ),
  settings: (
    <>
      <path d="M3 6h6m4 0h8M3 12h12m4 0h2M3 18h3m4 0h11" />
      <circle cx="11" cy="6" r="2" />
      <circle cx="17" cy="12" r="2" />
      <circle cx="8" cy="18" r="2" />
    </>
  ),
  arrow: <path d="M6 18 18 6M7 6h11v11" />,
  play: <path d="m7 4 13 8-13 8Z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  layers: (
    <>
      <path d="m3 8 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5M3 17l9 5 9-5" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10" width="14" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </>
  ),
  mark: (
    <>
      <path d="M4 18 9 8l4 7 5-12" />
      <path d="m15 3 4-1 1.5 4" />
    </>
  ),
};
function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {glyphs[name]}
    </svg>
  );
}
function Status({ s }: { s: string }) {
  return (
    <span
      className={"status " + (ok(s) ? "good" : active(s) ? "waiting" : "other")}
    >
      <i />
      {label(s)}
    </span>
  );
}
function Block({
  title,
  action,
  children,
  hint,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <section className="block">
      <div className="block-head">
        <div>
          <h2>{title}</h2>
          {hint && <p>{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
function Empty({ children }: { children: ReactNode }) {
  return <div className="empty-inline">{children}</div>;
}
function Action({
  icon,
  children,
  onClick,
  disabled = false,
  primary = false,
  id,
}: {
  icon?: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  id?: string;
}) {
  return (
    <button
      className={"button" + (primary ? " primary" : "")}
      onClick={onClick}
      disabled={disabled}
      data-testid={id}
    >
      {icon && <Icon name={icon} size={15} />}
      <span>{children}</span>
    </button>
  );
}
function RunList({ runs, open }: { runs: Run[]; open: (id: string) => void }) {
  return runs.length ? (
    <div className="run-list">
      {runs.map((r) => (
        <button
          type="button"
          key={r.id}
          className="run-row"
          onClick={() => open(r.id)}
          data-testid="open-run"
        >
          <span className="run-left">
            <strong>{r.promptText}</strong>
            <small>
              <span className="source-chip" data-source={r.source}>
                {sourceName(r.source)}
              </span>{" "}
              {r.accountLabel} · {r.customPlatform || platform(r.platform)} ·{" "}
              {when(r.capturedAt || r.scheduledAt)}
            </small>
          </span>
          <Status s={r.status} />
          <span className="row-arrow" aria-hidden="true">
            ›
          </span>
        </button>
      ))}
    </div>
  ) : (
    <Empty>Henüz gösterilecek çalıştırma yok.</Empty>
  );
}
function App() {
  const currentTab = (): Tab | null =>
    tabs.some((t) => "#" + t.key === location.hash)
      ? (location.hash.slice(1) as Tab)
      : null;
  const [routeTab, setTab] = useState<Tab | null>(currentTab),
    [state, setState] = useState<Workspace | null>(null),
    [problem, setProblem] = useState(""),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [editor, setEditor] = useState<Editor | null>(null),
    [importOpen, setImportOpen] = useState(false),
    [askOpen, setAskOpen] = useState(false),
    [askAlias, setAskAlias] = useState<{
      platform: string;
      accountLabel: string;
    } | null>(null),
    [draft, setDraft] = useState<AskDraft | null>(null),
    [sourceFilter, setSourceFilter] = useState(""),
    [runId, setRunId] = useState<string | null>(null),
    [q, setQ] = useState(""),
    [status, setStatus] = useState(""),
    [cohort, setCohort] = useState(""),
    [accountFilter, setAccountFilter] = useState(""),
    [settingsTab, setSettingsTab] = useState<
      "prompts" | "entities" | "accounts"
    >("prompts");
  const qa = state?.runtime?.uiMode === "qa",
    tab: Tab =
      (!qa && routeTab === "schedules") || (qa && routeTab === "dot")
        ? "overview"
        : routeTab ?? (qa ? "overview" : "dot");
  const visibleRuns = (state?.runs ?? []).filter(
    (r) => qa || r.source === "operator_import",
  );
  const mixed =
      !qa && (state?.runs ?? []).some((r) => r.source !== "operator_import"),
    safeCohorts = mixed ? [] : (state?.cohorts ?? []);
  const sequence = useRef(0),
    busyRef = useRef(false);
  const refresh = useCallback(async () => {
    const seq = ++sequence.current;
    try {
      const next = await api<Workspace>(
        "/api/state" + (cohort ? "?cohort=" + encodeURIComponent(cohort) : ""),
      );
      if (sequence.current === seq) {
        setState(next);
        setProblem("");
      }
    } catch (e) {
      if (sequence.current === seq) setProblem(msg(e));
    }
  }, [cohort]);
  useEffect(() => {
    refresh();
    if (!qa)
      return () => {
        sequence.current++;
      };
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 3000);
    const vis = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      clearInterval(timer);
      sequence.current++;
      document.removeEventListener("visibilitychange", vis);
    };
  }, [refresh, qa, tab]);
  useEffect(() => {
    const f = () => setTab(currentTab());
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  useEffect(() => {
    document.title = pages[tab].title + " · AI Visibility Monitor";
    setNotice("");
    setError("");
  }, [tab]);
  const nav = (t: Tab) => {
    if (location.hash !== "#" + t) location.hash = t;
    setTab(t);
  };
  const mutate: Mutate = async (path, body, method = "POST") => {
    if (busyRef.current)
      throw new Error("Diğer işlem sonuçlanana kadar bekle.");
    busyRef.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(path, body, method);
      setNotice(
        path.endsWith("/run")
          ? "Çalıştırma isteği kaydedildi. Sonucu Geçmiş’ten izleyebilirsin."
          : "Değişiklik kaydedildi.",
      );
      await refresh();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const change = (
    path: string,
    body: object = {},
    method?: "POST" | "PATCH",
  ) => {
    mutate(path, body, method).catch((e) => setError(msg(e)));
  };
  const runNow = (id: string) =>
    change("/api/schedules/" + encodeURIComponent(id) + "/run");
  const firstPlan = state?.schedules.find(
    (s) =>
      s.accountIds.length &&
      s.accountIds.every((id) =>
        state.accounts.some(
          (a) =>
            a.id === id && isFixture(a.platform) && norm(a.status) === "READY",
        ),
      ),
  );
  const selected: Workspace["metrics"] | undefined = mixed
      ? {
          valid: 0,
          total: 0,
          first: 0,
          rankable: 0,
          totalSuccessRate: null,
          entities: [],
        }
      : state?.metrics,
    guide = pages[tab];
  const filtered = visibleRuns.filter(
    (r) =>
      (!q ||
        [r.promptText, r.accountLabel, r.observedModel, r.platform]
          .join(" ")
          .toLocaleLowerCase("tr")
          .includes(q.trim().toLocaleLowerCase("tr"))) &&
      (!sourceFilter || r.source === sourceFilter) &&
      (!status || norm(r.status) === norm(status)) &&
      (!accountFilter || r.accountLabel === accountFilter),
  );
  return (
    <div className={"app" + (qa ? " qa-app" : " simple-app")} data-page={tab}>
      <a className="skip" href="#content" onClick={e=>{e.preventDefault();document.getElementById("content")?.focus();}}>
        İçeriğe geç
      </a>
      <aside className="rail">
        <div className="brand">
          <span className="brand-mark">
            <Icon name="mark" size={27} />
          </span>
          <span>
            AI Visibility
            <br />
            <b>Monitor</b>
          </span>
        </div>
        <nav aria-label="Ana menü">
          {tabs
            .filter((t) => (qa ? t.key !== "dot" : t.key !== "schedules"))
            .map((t) => (
              <a
                key={t.key}
                href={"#" + t.key}
                className={tab === t.key ? "selected" : ""}
                aria-current={tab === t.key ? "page" : undefined}
                data-testid={"nav-" + t.key}
              >
                <Icon name={t.icon} />
                <span>{qa && t.key==="overview"?"Genel bakış":qa&&t.key==="settings"?"Tanımlar":t.label}</span>
              </a>
            ))}
        </nav>
        <div className="rail-foot">
          <span className="rail-dot" />
          {state?.runtime?.mode === "cloud"
            ? "Özel sunucu"
            : "Yerel çalışma alanı"}
        </div>
      </aside>
      <main id="content" tabIndex={-1}>
        <div className="context" hidden={!qa}>
          <span>
            <Icon name="layers" size={15} />{" "}
            {!qa && state?.project.name === "Görünürlük Laboratuvarı"
              ? "Marka görünürlüğü"
              : (state?.project.name ?? "Çalışma alanı")}
          </span>
          <span className="environment">
            {state?.runtime?.mode === "cloud"
              ? "Özel sunucu"
              : "Yerel çalışma alanı"}
          </span>
        </div>
        <header className="page-head">
          <div>
            <h1>{guide.title}</h1>
            <p>{guide.sub}</p>
          </div>
          <div className="head-actions">
            {state && !qa && (tab === "overview" || tab === "history") && (
              <Action
                primary
                icon="arrow"
                id="open-dot"
                onClick={() => nav("dot")}
              >
                Soru sor
              </Action>
            )}
            {state && (tab === "overview" || tab === "history" || tab === "dot") && (qa ? (
                <>
                  <Action primary icon="arrow" id="open-ask" disabled={busy} onClick={()=>{setAskAlias(null);setAskOpen(true);}}>Soru sor</Action>
                  <Action icon="plus" id="open-import" disabled={busy} onClick={()=>{setDraft(null);setImportOpen(true);}}>Gerçek sonuç ekle</Action>
                </>
            ) : (
              <details className="more-actions" data-testid="more-actions" key={tab}>
                <summary>Diğer işlemler</summary>
                <div className="more-actions-menu">
                  <Action icon="arrow" id="open-ask" disabled={busy} onClick={()=>{setAskAlias(null);setAskOpen(true);}}>Soruyu kendim sorayım</Action>
                  <Action icon="plus" id="open-import" disabled={busy} onClick={()=>{setDraft(null);setImportOpen(true);}}>Sonuç ekle</Action>
                </div>
              </details>
            ))}
            {qa &&
              state &&
              tab === "overview" &&
              (firstPlan ? (
                <Action
                  id="run-now"
                  icon="play"
                  disabled={busy}
                  onClick={() => runNow(firstPlan.id)}
                >
                  {busy ? "İşleniyor…" : "Test çalıştır"}
                </Action>
              ) : (
                <Action
                  primary
                  icon="plus"
                  onClick={() => setEditor({ kind: "schedule" })}
                >
                  Plan oluştur
                </Action>
              ))}
            {qa && state && tab === "schedules" && (
              <Action
                icon="plus"
                primary
                onClick={() => setEditor({ kind: "schedule" })}
              >
                Yeni plan
              </Action>
            )}
          </div>
        </header>
        {problem && (
          <div className="alert danger" role="alert">
            <span>
              {state
                ? "Güncel veriler alınamadı; son yüklenen kayıtlar gösteriliyor."
                : "Çalışma alanı yüklenemedi."}{" "}
              {problem}
            </span>{" "}
            <button onClick={refresh} className="link-button">
              Tekrar dene
            </button>
          </div>
        )}
        {error && (
          <div className="alert danger" role="alert">
            {error}
          </div>
        )}
        {notice && (
          <div className="alert success" role="status">
            {notice}
          </div>
        )}
        {!state && !problem && <p role="status">Çalışma alanı yükleniyor…</p>}
        {state && (
          <>
            {tab === "overview" && selected && (
              <>
                <div className="lab-note analysis-note">
                  <span className="lab-tag">
                    {qa ? "Pilot" : "Tek seferlik"}
                  </span>
                  <span>
                    {qa
                      ? "Otomatik ölçümler yerel test sayfasında çalışır. Elle eklenen yanıtlar ayrı gruptadır."
                      : "Analiz, kaydedilen gerçek sohbet yanıtlarına dayanır; yalnız seçilen ölçüm grubunu gösterir."}
                  </span>
                </div>
                <section
                  className="summary-band"
                  aria-label="Ölçüm göstergeleri"
                >
                  {[
                    [
                      "Geçerli yanıt",
                      pretty(selected.valid),
                      "Tam metin ve kanıt",
                    ],
                    [
                      "Açık liste",
                      pretty(selected.rankable),
                      "Sırası okunabilen yanıt",
                    ],
                    qa
                      ? [
                          "Başarı oranı",
                          pct(selected.totalSuccessRate),
                          pretty(selected.total) + " çalıştırma içinde",
                        ]
                      : [
                          "İlk sırada",
                          pretty(selected.first),
                          "İlk izlenen marka · " +
                            pretty(selected.rankable) +
                            " sıralı yanıtta",
                        ],
                  ].map(([k, v, s]) => (
                    <div key={k}>
                      <span>{k}</span>
                      <strong>{v}</strong>
                      <small>{s}</small>
                    </div>
                  ))}
                </section>
                <Block
                  title="Marka görünürlüğü"
                  hint="Geçerli yanıtlarda her marka en fazla bir kez sayılır."
                  action={
                    safeCohorts.length > 1 ? (
                      <label className="compact-filter">
                        Ölçüm grubu
                        <select
                          value={cohort || state.selectedCohort || ""}
                          onChange={(e) => setCohort(e.target.value)}
                        >
                          {safeCohorts.map((c) => (
                            <option key={c.key} value={c.key}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : undefined
                  }
                >
                  {selected.cohortLabel && (
                    <p className="cohort-line">{selected.cohortLabel}</p>
                  )}
                  {selected.valid && selected.entities.length ? (
                    <div className="brand-chart">
                      {selected.entities.map((m) => (
                        <div className="bar-row" key={m.name}>
                          <div className="bar-label">
                            <strong>{m.name}</strong>
                            <small>
                              {m.present}/{selected.valid} yanıt · Ort. konum:{" "}
                              {m.meanRank == null
                                ? "—"
                                : "#" + pretty(m.meanRank)}
                              <br />
                              İlk sıra: {m.first} · Görünürlük payı:{" "}
                              {pct(m.share)}
                            </small>
                          </div>
                          <progress
                            max={100}
                            value={m.visibility ?? 0}
                            aria-label={m.name + " görünürlüğü"}
                          />
                          <b>{pct(m.visibility)}</b>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <Empty>
                      İlk başarılı ölçümden sonra markaların görünürlük oranı
                      burada karşılaştırılır.
                    </Empty>
                  )}
                </Block>
                {(selected.trend?.length ?? 0) > 0 && (
                  <Block
                    title="Günlük görünürlük"
                    hint={
                      "Seçili ölçüm grubu · " +
                      (selected.entities[0]?.name || "İlk izlenen marka")
                    }
                  >
                    <div className="trend-ledger">
                      {selected.trend!.slice(-7).map((day) => (
                        <div key={day.day}>
                          <time>{day.day}</time>
                          <b>{pct(day.visibility)}</b>
                          <small>
                            {day.present}/{day.valid} yanıt
                          </small>
                        </div>
                      ))}
                    </div>
                  </Block>
                )}
                <Block
                  title={qa?"Son çalıştırmalar":"Son yanıtlar"}
                  action={
                    <button
                      className="link-button"
                      onClick={() => nav("history")}
                    >
                      Tüm geçmiş <span aria-hidden="true">→</span>
                    </button>
                  }
                >
                  <RunList runs={visibleRuns.slice(0, 5)} open={setRunId} />
                </Block>
              </>
            )}
            {qa && tab === "schedules" && (
              <Block
                title="Tanımlı planlar"
                hint="Saatler Türkiye saatine göre gösterilir. Manuel test, otomatik periyodu değiştirmez."
              >
                {state.schedules.length ? (
                  <ul className="rows plans">
                    {state.schedules.map((s) => {
                      const p = state.prompts.find((x) => x.id === s.promptId),
                        acs = state.accounts.filter((a) =>
                          s.accountIds.includes(a.id),
                        ),
                        ready = acs.some(
                          (a) =>
                            isFixture(a.platform) && norm(a.status) === "READY",
                        );
                      return (
                        <li key={s.id}>
                          <div>
                            <div className="name-row">
                              <strong>{s.label}</strong>
                              <span className="pill">
                                {s.enabled ? "Etkin" : "Duraklatıldı"}
                              </span>
                            </div>
                            <p>
                              {p?.label ?? "Soru bulunamadı"} ·{" "}
                              {p ? "v" + p.version + " · " : ""}
                              {s.intervalHours} saatte bir
                            </p>
                            <small>
                              {acs.map((a) => a.label).join(", ") ||
                                "Hesap seçilmedi"}{" "}
                              · Sonraki: {s.enabled ? when(s.nextAt) : "—"}
                            </small>
                          </div>
                          <div className="plan-actions">
                            <Action
                              disabled={busy}
                              onClick={() =>
                                change(
                                  "/api/schedules/" + encodeURIComponent(s.id),
                                  { enabled: !s.enabled },
                                  "PATCH",
                                )
                              }
                            >
                              {s.enabled ? "Duraklat" : "Etkinleştir"}
                            </Action>
                            <Action
                              id="run-now"
                              icon="play"
                              disabled={busy || !ready}
                              onClick={() => runNow(s.id)}
                            >
                              Şimdi çalıştır
                            </Action>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <Empty>
                    Henüz plan yok. Bir soru ve test hesabı seçerek ilk planı
                    oluştur.
                  </Empty>
                )}
              </Block>
            )}
            {tab === "history" && (
              <Block
                title={qa?"Çalıştırmalar":"Yanıtlar"}
                hint={filtered.length + " kayıt · Türkiye saati"}
              >
                <div className="filters">
                  <label>
                    Arama
                    <input
                      type="search"
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      placeholder="Soru, platform veya model"
                    />
                  </label>
                  <label>
                    Hesap
                    <select
                      value={accountFilter}
                      onChange={(e) => setAccountFilter(e.target.value)}
                    >
                      <option value="">Tüm hesaplar</option>
                      {[...new Set(visibleRuns.map((r) => r.accountLabel))].map(
                        (a) => (
                          <option key={a}>{a}</option>
                        ),
                      )}
                    </select>
                  </label>
                  <label>
                    Kaynak
                    <select
                      value={sourceFilter}
                      onChange={(e) => setSourceFilter(e.target.value)}
                    >
                      <option value="">Tüm kaynaklar</option>
                      {qa && <option value="fixture">Yerel test</option>}
                      <option value="operator_import">Operatör aktarımı</option>
                    </select>
                  </label>
                  <label>
                    Durum
                    <select
                      value={status}
                      onChange={(e) => setStatus(e.target.value)}
                    >
                      <option value="">Tüm durumlar</option>
                      {[...new Set(visibleRuns.map((r) => r.status))].map(
                        (s) => (
                          <option value={s} key={s}>
                            {label(s)}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                </div>
                <RunList runs={filtered} open={setRunId} />
              </Block>
            )}
            {tab === "settings" && (
              <>
                <div className="switcher" role="group" aria-label="Tanım türü">
                  {(["prompts", "entities", "accounts"] as const).map(
                    (t, i) => (
                      <button
                        key={t}
                        aria-pressed={t === settingsTab}
                        onClick={() => setSettingsTab(t)}
                      >
                        {["Sorular", "Markalar", "Hesaplar"][i]}
                      </button>
                    ),
                  )}
                </div>
                {settingsTab === "prompts" && (
                  <Block
                    title="Sorular"
                    hint="Yalnızca sonraki ölçümler yeni soru sürümünü kullanır."
                    action={
                      <Action
                        icon="plus"
                        onClick={() => setEditor({ kind: "prompt" })}
                      >
                        Yeni soru
                      </Action>
                    }
                  >
                    {state.prompts.length ? (
                      <ul className="rows">
                        {state.prompts.map((p) => (
                          <li key={p.id}>
                            <div>
                              <strong>
                                {p.label}{" "}
                                <span className="version">v{p.version}</span>
                              </strong>
                              <p className="prompt-text">{p.text}</p>
                            </div>
                            <button
                              className="link-button"
                              onClick={() =>
                                setEditor({ kind: "prompt", prompt: p })
                              }
                            >
                              Düzenle
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <Empty>Henüz soru eklenmedi.</Empty>
                    )}
                  </Block>
                )}
                {settingsTab === "entities" && (
                  <Block
                    title="İzlenen markalar"
                    hint="Marka adı ve alternatif yazımları tam yanıt metninde aranır."
                    action={
                      <Action
                        icon="plus"
                        onClick={() => setEditor({ kind: "entity" })}
                      >
                        Yeni marka
                      </Action>
                    }
                  >
                    {state.entities.length ? (
                      <ul className="rows">
                        {state.entities.map((e) => (
                          <li key={e.id}>
                            <div>
                              <strong>{e.name}</strong>
                              <small>
                                {e.aliases.length
                                  ? e.aliases.join(" · ")
                                  : "Alternatif yazım yok"}
                              </small>
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <Empty>Henüz izlenen marka yok.</Empty>
                    )}
                  </Block>
                )}
                {settingsTab === "accounts" && !qa && (
                  <Block
                    title="Hesap takma adları"
                    hint="Takma adlar otomatik oturum açmaz. Bir sonraki soruda aynı adı seçebilir veya başka bir hesap için yeni ad yazabilirsin."
                  >
                    {(state.importAccounts ?? []).length ? (
                      <ul className="rows">
                        {(state.importAccounts ?? []).map((a) => (
                          <li key={a.platform + "|" + a.accountLabel}>
                            <div>
                              <strong>{a.accountLabel}</strong>
                              <small>{platform(a.platform)}</small>
                            </div>
                            <Action
                              icon="arrow"
                              onClick={() => {
                                setAskAlias(a);
                                setAskOpen(true);
                              }}
                            >
                              Bu hesapla soru sor
                            </Action>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <Empty>
                        İlk gerçek sonucu kaydettiğinde kullandığın takma ad
                        burada görünür.
                      </Empty>
                    )}
                    <p className="guard">
                      Oturumunu sağlayıcının kendi sitesinde yönet.
                    </p>
                    <div className="ask-route">
                      {Object.entries(homepages).map(([k, url]) => (
                        <a
                          className="link-button"
                          href={url}
                          key={k}
                          target="_blank"
                          rel="noopener noreferrer"
                          referrerPolicy="no-referrer"
                        >
                          {platform(k)} ↗
                        </a>
                      ))}
                    </div>
                  </Block>
                )}
                {settingsTab === "accounts" && qa && (
                  <Block
                    title="Test hesapları"
                    hint="Her test hesabının durumu ayrı izlenir. Dış sağlayıcı oturumları bu sürümde kapalıdır."
                    action={
                      <Action
                        icon="plus"
                        onClick={() => setEditor({ kind: "account" })}
                      >
                        Test hesabı ekle
                      </Action>
                    }
                  >
                    <ul className="rows">
                      {state.accounts.map((a) => (
                        <li key={a.id}>
                          <div>
                            <strong>{a.label}</strong>
                            <small>
                              {platform(a.platform)} ·{" "}
                              {isFixture(a.platform)
                                ? "Yerel test hesabı"
                                : "Canlı bağlantı kapalı"}
                            </small>
                          </div>
                          <div className="plan-actions">
                            <Status s={a.status} />
                            {isFixture(a.platform) &&
                              ["AUTH_REQUIRED", "CAPTCHA_REQUIRED"].includes(
                                norm(a.status),
                              ) && (
                                <Action
                                  disabled={busy}
                                  onClick={() =>
                                    change(
                                      "/api/accounts/" +
                                        encodeURIComponent(a.id) +
                                        "/resume",
                                    )
                                  }
                                >
                                  Test hesabını sıfırla
                                </Action>
                              )}
                          </div>
                        </li>
                      ))}
                    </ul>
                    <p className="guard">
                      <Icon name="lock" size={16} />
                      Gerçek platform hesabı veya parolası istenmez.
                    </p>
                    {state.providers && (
                      <details className="small-details">
                        <summary>
                          Canlı sağlayıcı hazırlığı ({state.providers.length})
                        </summary>
                        <ul className="rows">
                          {state.providers.map((x) => (
                            <li key={x.platform}>
                              <div>
                                <strong>{x.label}</strong>
                                <small>
                                  {x.review === "EXPIRED"
                                    ? "İzin kaydının süresi doldu"
                                    : x.review === "RECORDED_NOT_ACTIVATED"
                                      ? "İnceleme kaydı var; etkinleştirme değil"
                                      : "Hesap planı ve iş akışı izni belgelenmedi"}{" "}
                                  · canlı adaptör kurulu değil.
                                </small>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </Block>
                )}
              </>
            )}
            {!qa && tab === "dot" && (
              <DotJobs
                aliases={state.importAccounts ?? []}
                onResult={(id) => {
                  setRunId(id);
                  void refresh();
                }}
              />
            )}
            {askOpen && (
              <AskForm
                initial={askAlias}
                aliases={state.importAccounts ?? []}
                onClose={() => setAskOpen(false)}
                onNext={(d) => {
                  setDraft(d);
                  setAskOpen(false);
                  setImportOpen(true);
                }}
              />
            )}
            {importOpen && (
              <ImportForm
                importAccounts={state.importAccounts ?? []}
                draft={draft}
                onClose={() => setImportOpen(false)}
                onImported={(id) => {
                  setImportOpen(false);
                  setCohort("");
                  setSourceFilter("");
                  setQ("");
                  setStatus("");
                  setAccountFilter("");
                  nav("history");
                  setRunId(id);
                  void refresh();
                }}
              />
            )}
            {editor && (
              <EditForm
                editor={editor}
                state={state}
                mutate={mutate}
                onClose={() => setEditor(null)}
              />
            )}
            {runId && (
              <RunDetail
                key={runId}
                id={runId}
                onClose={() => setRunId(null)}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
