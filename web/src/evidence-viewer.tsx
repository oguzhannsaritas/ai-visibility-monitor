import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./evidence-viewer.css";
export type EvidencePhoto = {
  url: string;
  label: string;
  mime?: string;
  ordinal: number;
};
export function EvidenceViewer({
  photos,
  initial,
  opener,
  onClose,
}: {
  photos: EvidencePhoto[];
  initial: number;
  opener: HTMLButtonElement;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(initial),
    [zoom, setZoom] = useState(false);
  const [pixels, setPixels] = useState<{
    src: string;
    w: number;
    h: number;
  } | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  const dlg = useRef<HTMLDialogElement>(null),
    close = useRef<HTMLButtonElement>(null),
    stage = useRef<HTMLDivElement>(null),
    downOutside = useRef(false);
  const titleId = useId(),
    descId = useId(),
    photo = photos[index];
  useEffect(() => {
    const el = dlg.current;
    if (!el) return;
    el.showModal();
    close.current?.focus({ preventScroll: true });
    return () => {
      el.close();
      if (opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);
  function go(target: number) {
    if (target < 0 || target >= photos.length || target === index) return;
    // A previous/next or zoom button may become disabled after the slide change.
    // Keep focus inside the active top-layer dialog so arrow keys remain available.
    stage.current?.focus({ preventScroll: true });
    setZoom(false);
    setBad(null);
    setIndex(target);
    stage.current?.scrollTo(0, 0);
  }
  function outside(x: number, y: number) {
    const r = dlg.current?.getBoundingClientRect();
    return !!r && (x < r.left || y < r.top || x > r.right || y > r.bottom);
  }
  const currentPixels = pixels?.src === photo.url ? pixels : null;
  return createPortal(
    <dialog
      ref={dlg}
      data-testid="evidence-viewer"
      className="ev-viewer"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          go(index + (e.key === "ArrowRight" ? 1 : -1));
        }
      }}
      onPointerDown={(e) => {
        downOutside.current =
          e.target === e.currentTarget && outside(e.clientX, e.clientY);
      }}
      onPointerUp={(e) => {
        const off =
          downOutside.current &&
          e.target === e.currentTarget &&
          outside(e.clientX, e.clientY);
        downOutside.current = false;
        if (off) {
          e.stopPropagation();
          onClose();
        }
      }}
      onPointerCancel={() => {
        downOutside.current = false;
      }}
    >
      <header className="ev-head">
        <div>
          <p className="ev-kicker">KANIT GÖRÜNTÜLEYİCİ</p>
          <h2 id={titleId}>{photo.label || "Ekran görüntüsü"}</h2>
        </div>
        <button
          type="button"
          ref={close}
          className="button"
          data-testid="evidence-close"
          onClick={onClose}
          aria-label="Görüntüleyiciyi kapat"
        >
          Kapat <span aria-hidden="true">×</span>
        </button>
      </header>
      <div
        className={"ev-stage" + (zoom ? " ev-natural" : "")}
        ref={stage}
        data-testid="evidence-stage"
        role="region"
        aria-label="Orijinal ekran görüntüsü"
        tabIndex={zoom ? 0 : -1}
      >
        {bad === photo.url ? (
          <p role="alert">Bu görüntü yüklenemedi.</p>
        ) : (
          <img
            key={photo.url}
            src={photo.url}
            alt={photo.ordinal + ". ekran görüntüsü: " + photo.label}
            data-testid="evidence-original"
            draggable={false}
            onError={() => setBad(photo.url)}
            onLoad={(e) => {
              const el = e.currentTarget;
              setPixels({
                src: photo.url,
                w: el.naturalWidth,
                h: el.naturalHeight,
              });
            }}
          />
        )}
      </div>
      <footer className="ev-controls">
        <div>
          <strong
            id={descId}
            aria-live="polite"
            aria-atomic="true"
            data-testid="evidence-position"
          >
            Görüntü {index + 1} / {photos.length}
          </strong>
          <small>
            {currentPixels
              ? currentPixels.w + " × " + currentPixels.h + " piksel"
              : "Orijinal dosya"}
            {photo.mime === "image/png"
              ? " · PNG"
              : photo.mime === "image/jpeg"
                ? " · JPEG"
                : ""}
          </small>
        </div>
        <div className="ev-actions">
          <button
            type="button"
            className="button"
            data-testid="evidence-zoom"
            aria-pressed={zoom}
            disabled={!currentPixels || bad === photo.url}
            onClick={() => {
              setZoom((z) => !z);
              stage.current?.scrollTo(0, 0);
            }}
          >
            {zoom ? "Ekrana sığdır" : "Gerçek boyut (%100)"}
          </button>
          <div
            className="ev-nav"
            role="group"
            aria-label="Görüntüler arasında gezin"
          >
            <button
              type="button"
              className="button"
              data-testid="evidence-prev"
              aria-label="Önceki görüntü"
              disabled={index === 0}
              onClick={() => go(index - 1)}
            >
              ←
            </button>
            <button
              type="button"
              className="button"
              data-testid="evidence-next"
              aria-label="Sonraki görüntü"
              disabled={index === photos.length - 1}
              onClick={() => go(index + 1)}
            >
              →
            </button>
          </div>
        </div>
      </footer>
    </dialog>,
    document.body,
  );
}
