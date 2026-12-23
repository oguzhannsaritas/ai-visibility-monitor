import "./detail-simple.css";
import { useEffect, useState } from "react";
import {
  api,
  label,
  msg,
  when,
  platform,
  isFixture,
  isImport,
  sourceName,
  officialChatUrl,
  localAsset,
  active,
  type Detail,
} from "./api";
import { Modal } from "./forms";
import { EvidenceViewer, type EvidencePhoto } from "./evidence-viewer";
export function RunDetail({
  id,
  onClose,
}: {
  id: string;
  onClose: () => void;
}) {
  const [d, setData] = useState<Detail | null>(null),
    [error, setError] = useState(""),
    [retry, setRetry] = useState(0),
    [broken, setBroken] = useState<string[]>([]),
    [viewer, setViewer] = useState<{
      photos: EvidencePhoto[];
      initial: number;
      opener: HTMLButtonElement;
    } | null>(null);
  useEffect(() => {
    let dead = false;
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await api<Detail>(
          "/api/runs/" + encodeURIComponent(id),
          undefined,
          "POST",
          ctl.signal,
        );
        if (dead) return;
        setData(next);
        setError("");
        if (active(next.run.status)) timer = setTimeout(load, 1500);
      } catch (e) {
        if (!dead) setError(msg(e));
      }
    }
    load();
    return () => {
      dead = true;
      ctl.abort();
      clearTimeout(timer);
    };
  }, [id, retry]);
  const chatUrl =
    d && isImport(d.run.source)
      ? officialChatUrl(d.run.platform, d.answer?.url)
      : null;
  return (
    <Modal
      title="Ölçüm kaydı"
      surface="simple-detail"
      description={
        d
          ? (d.run.customPlatform || platform(d.run.platform)) +
            " · " +
            d.run.accountLabel
          : undefined
      }
      onClose={onClose}
      wide
    >
      <div className="detail-content" data-testid="run-detail">
        {error && (
          <div className="alert danger" role="alert">
            {error}{" "}
            <button
              className="link-button"
              onClick={() => setRetry((x) => x + 1)}
            >
              Tekrar dene
            </button>
          </div>
        )}
        {!error && !d && <p role="status">Kayıt yükleniyor…</p>}
        {d && (
          <>
            <div className="details-meta">
              <span
                className="source-chip"
                data-source={d.run.source}
                data-testid="detail-source"
              >
                {sourceName(d.run.source)}
              </span>
              <span className="pill">{label(d.run.status)}</span>
              <span>
                {isImport(d.run.source) ? "Kaynak zamanı: " : ""}
                {when(
                  d.answer?.capturedAt || d.run.capturedAt || d.run.scheduledAt,
                )}{" "}
                · TSİ
              </span>
            </div>
            {isImport(d.run.source) && (
              <p className="notice">
                Soru, yanıt ve görüntüler elle eklendi; gerçekliği, hesap ve
                kaynak zamanı bağımsız doğrulanmadı.
              </p>
            )}
            {isFixture(d.run.source) && (
              <p className="notice">
                Yerel test kaydıdır; canlı sağlayıcı yanıtı değildir.
              </p>
            )}
            <div className="detail-box">
              <h3>Sorulan soru</h3>
              <p className="prompt-text">{d.run.promptText}</p>
              <div className="detail-line">
                <span>
                  {isImport(d.run.source)
                    ? "Bildirilen model"
                    : "Gözlenen model"}
                  : {d.run.observedModel || "Bilgi yok"}
                </span>
                <span>Web araması: {label(d.run.webSearch)}</span>
              </div>
            </div>
            {chatUrl && (
              <p className="source-help">
                <a
                  href={chatUrl}
                  data-testid="detail-source-link"
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                >
                  Orijinal sohbet ↗
                </a>{" "}
                <small>Oturum açman gerekebilir.</small>
              </p>
            )}
            {d.run.errorCode && (
              <p className="alert danger">
                Çalıştırma tamamlanamadı: {label(d.run.errorCode)}
              </p>
            )}
            <section className="simple-findings">
              <h3>
                Marka eşleşmeleri{" "}
                <span className="count">{d.mentions.length}</span>
              </h3>
              {d.mentions.length ? (
                <ul className="rows">
                  {d.mentions.map((m, i) => (
                    <li key={i}>
                      <div>
                        <b>{m.name}</b>
                        <small>
                          {m.alias}
                          {m.category ? " · " + m.category : ""}
                        </small>
                        <q>{m.snippet}</q>
                      </div>
                      <strong className="rank">
                        {m.rank != null ? "#" + m.rank : "Sırasız"}
                      </strong>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="empty-inline">
                  {d.answer
                    ? "İzlenen markalarla eşleşme yok."
                    : "Geçerli yanıt olmadan analiz üretilmez."}
                </p>
              )}
            </section>
            <section className="simple-answer">
              <h3>Yanıt metni</h3>
              {d.answer ? (
                <>
                  {isImport(d.run.source) &&
                    (d.answer.textBasis ?? d.run.textBasis) ===
                      "screenshot_transcription" && (
                      <p className="notice" data-testid="detail-transcription">
                        Metin ekran görüntülerinden aktarıldı; satır düzeni
                        farklı olabilir.
                      </p>
                    )}
                  <pre className="answer">{d.answer.text}</pre>
                </>
              ) : (
                <p className="empty-inline">
                  Bu kayıtta yanıt metni bulunmuyor.
                </p>
              )}
            </section>
            <section className="simple-gallery">
              <h3>
                Ekran görüntüleri{" "}
                <span className="count">{d.artifacts.length}</span>
              </h3>
              <div data-testid="result-evidence" className="evidence">
                {d.artifacts.length ? (
                  d.artifacts.map((a, i) => {
                    const url = localAsset(a.url);
                    return (
                      <figure key={a.sha256 + "-" + i}>
                        {url && !broken.includes(url) ? (
                          <button
                            type="button"
                            className="ev-launch"
                            data-testid="open-evidence"
                            aria-haspopup="dialog"
                            aria-label={
                              i +
                              1 +
                              ". ekran görüntüsünü büyüt: " +
                              (a.label || "Kanıt")
                            }
                            onClick={(e) => {
                              const photos = d.artifacts.flatMap((image, n) => {
                                const src = localAsset(image.url);
                                return src && !broken.includes(src)
                                  ? [
                                      {
                                        url: src,
                                        label: image.label || "Ekran görüntüsü",
                                        mime: image.mime,
                                        ordinal: n + 1,
                                      },
                                    ]
                                  : [];
                              });
                              const initial = photos.findIndex(
                                (p) => p.ordinal === i + 1,
                              );
                              if (initial !== -1)
                                setViewer({
                                  photos,
                                  initial,
                                  opener: e.currentTarget,
                                });
                            }}
                          >
                            <img
                              src={url}
                              loading="lazy"
                              alt={
                                i +
                                1 +
                                ". kanıt: " +
                                (a.label || "yanıt görüntüsü")
                              }
                              onError={() =>
                                setBroken((prev) =>
                                  prev.includes(url) ? prev : [...prev, url],
                                )
                              }
                            />
                            <span aria-hidden="true">Büyüt ↗</span>
                          </button>
                        ) : (
                          <p className="empty-inline">Görüntü yüklenemedi.</p>
                        )}
                        <figcaption>
                          {i + 1}. {a.label || "Ekran görüntüsü"}
                          {a.mime
                            ? " · " +
                              (a.mime === "image/jpeg"
                                ? "JPEG"
                                : a.mime === "image/png"
                                  ? "PNG"
                                  : a.mime)
                            : ""}
                        </figcaption>
                      </figure>
                    );
                  })
                ) : (
                  <p className="empty-inline">Bu kayıtta görüntü bulunmuyor.</p>
                )}
              </div>
            </section>
            <details className="small-details simple-details">
              <summary>Ayrıntılar</summary>
              <div className="simple-details-body">
                {isImport(d.run.source) && (
                  <div className="detail-line">
                    <span>
                      Saatin kaynağı:{" "}
                      {d.run.captureTimeBasis === "artifact_timestamp"
                        ? "Görüntünün, dosyanın veya teslim kaydının zamanı; kesin çekim anı değil."
                        : "Operatör beyanı"}
                    </span>
                    <span>
                      Kayıt zamanı: {when(d.run.importedAt || d.run.finishedAt)}{" "}
                      · TSİ
                    </span>
                  </div>
                )}
                {d.answer && (
                  <div>
                    <h4>Yanıt parmak izi</h4>
                    <code>{d.answer.sha256}</code>
                  </div>
                )}
                {!!d.artifacts.length && (
                  <div>
                    <h4>Görüntü parmak izleri</h4>
                    <ol className="simple-hash-list">
                      {d.artifacts.map((a, i) => (
                        <li key={i}>
                          <span>{a.label || i + 1 + ". ekran görüntüsü"}</span>
                          <code>{a.sha256}</code>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                {!!d.mentions.length && (
                  <div>
                    <h4>Metin konumları</h4>
                    <ul className="simple-hash-list">
                      {d.mentions.map((m, i) => (
                        <li key={i}>
                          {m.name} · {m.alias} · karakter {m.start}–{m.end}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div>
                  <h4>İşlem geçmişi ({d.events.length})</h4>
                  <ol className="log">
                    {d.events.map((e, i) => (
                      <li key={i}>
                        <time>{when(e.at)}</time>
                        <span>{e.message || label(e.type)}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
            </details>
          </>
        )}
      </div>
      {viewer && <EvidenceViewer {...viewer} onClose={() => setViewer(null)} />}
    </Modal>
  );
}
