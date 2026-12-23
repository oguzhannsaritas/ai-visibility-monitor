import { randomUUID } from "node:crypto";
import { QueueStore } from "./queue-store.ts";
import { iso, sha, str, type Row } from "./config-store.ts";
import { ApiError } from "./types.ts";
import { analyze, EXTRACTOR_VERSION } from "./analysis.ts";
import {
  validateScreenshots,
  validateScreenshotsAsync,
} from "./image-intake.ts";
const providers = new Set(["claude", "chatgpt", "gemini", "custom"]);
function exact(s: unknown, max: number, name: string) {
  if (
    typeof s !== "string" ||
    !s.trim() ||
    s.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s)
  )
    throw new ApiError(400, name + " boş, çok uzun veya geçersiz.");
  return s;
}
function label(s: unknown, max: number, field: string) {
  const out = str(s, max, field);
  if (/[\u0000-\u001f\u007f]/.test(out))
    throw new ApiError(400, field + " geçersiz.");
  return out;
}
function official(platform: string, value: unknown) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.length > 500)
    throw new ApiError(400, "Kaynak bağlantısı geçersiz.");
  const patterns: Record<string, RegExp> = {
    claude: /^https:\/\/claude\.ai\/chat\/[a-zA-Z0-9_-]{6,128}\/?$/,
    chatgpt: /^https:\/\/chatgpt\.com\/c\/[a-zA-Z0-9_-]{6,128}\/?$/,
    gemini: /^https:\/\/gemini\.google\.com\/app\/[a-zA-Z0-9_-]{6,128}\/?$/,
  };
  if (!patterns[platform]?.test(value))
    throw new ApiError(
      400,
      "Yalnız resmi, parametresiz sohbet bağlantısı kabul edilir.",
    );
  return value;
}
function collect(b: Row) {
  if (b.permissionConfirmed !== true)
    throw new ApiError(400, "Yükleme yetkisi ve gizlilik onayı gerekli.");
  if (!providers.has(b.platform))
    throw new ApiError(400, "Sağlayıcı seçimi geçersiz.");
  let platform = b.platform as string;
  if (platform === "custom") {
    const name = label(b.customPlatform, 80, "Sağlayıcı adı");
    if (
      !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(name) ||
      ["fixture", "claude", "chatgpt", "gemini"].includes(name.toLowerCase())
    )
      throw new ApiError(400, "Farklı ve geçerli özel sağlayıcı adı girin.");
    platform = "custom:" + name;
  }
  const accountLabel = label(b.accountLabel, 100, "Hesap etiketi");
  const promptText = exact(b.promptText, 16000, "Tam soru"),
    answerText = exact(b.answerText, 120000, "Tam yanıt");
  const capturedAt = b.capturedAt;
  if (
    typeof capturedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(
      capturedAt,
    ) ||
    !Number.isFinite(Date.parse(capturedAt)) ||
    Date.parse(capturedAt) > Date.now() + 5 * 60000
  )
    throw new ApiError(
      400,
      "Saat dilimi içeren, gelecekte olmayan bir yakalama zamanı girin.",
    );
  const captureTimeBasis = b.captureTimeBasis ?? "operator_reported";
  if (!["operator_reported", "artifact_timestamp"].includes(captureTimeBasis))
    throw new ApiError(400, "Zaman kaynağı geçersiz.");
  const textBasis = b.textBasis ?? "operator_copy";
  if (!["operator_copy", "screenshot_transcription"].includes(textBasis))
    throw new ApiError(400, "Metin kaynağı geçersiz.");
  const observedModel =
    b.observedModel == null || b.observedModel === ""
      ? null
      : label(b.observedModel, 100, "Model adı");
  if (!["ON", "OFF", "UNKNOWN"].includes(b.webSearch))
    throw new ApiError(400, "Arama ayarı geçersiz.");
  return {
    source: "operator_import" as const,
    platform,
    accountLabel,
    promptText,
    answerText,
    capturedAt: new Date(capturedAt).toISOString(),
    captureTimeBasis,
    textBasis,
    observedModel,
    webSearch: b.webSearch as string,
    sourceUrl: official(platform, b.sourceUrl),
  };
}
type ImageRows=ReturnType<typeof validateScreenshots>;
type EvidenceHook=(id:string, images:ImageRows, meta:ReturnType<typeof collect>)=>void;
export class ImportStore extends QueueStore {
  importEvidence(b: Row) {
    const meta = collect(b);
    return this.saveEvidence(meta, validateScreenshots(b.screenshots));
  }
  async importEvidenceAsync(b: Row, signal?: AbortSignal, onSave?:EvidenceHook) {
    const meta = collect(b);
    const images = await validateScreenshotsAsync(b.screenshots, signal);
    if (signal?.aborted) throw new ApiError(408, "İstek iptal edildi.");
    return this.saveEvidence(meta, images,onSave);
  }
  private saveEvidence(
    m: ReturnType<typeof collect>,
    images: ImageRows, onSave?:EvidenceHook,
  ) {
    if (!images.length) throw new ApiError(400, "Ekran görüntüsü zorunlu.");
    const platformKey = m.platform.normalize("NFKC").toLowerCase(),
      accountKey = m.accountLabel.normalize("NFKC").toLowerCase();
    const textSha = sha(m.answerText),
      fingerprint = sha(
        JSON.stringify([
          m.source,
          platformKey,
          accountKey,
          sha(m.promptText),
          textSha,
          [...images.map((s) => s.sha256)].sort(),
        ]),
      );
    return this.tx(() => {
      const prior = this.one(
        "SELECT id FROM operator_imports WHERE fingerprint=?",
        fingerprint,
      );
      if (prior) { onSave?.(String(prior.id),images,m);
        return { id: String(prior.id), source: m.source, duplicate: true }; }
      const id = randomUUID(),
        ts = iso(),
        entities = this.listEntities(),
        snapshot = JSON.stringify(entities);
      const { mentions, rankable } = analyze(m.answerText, entities);
      const cohort = sha(
        JSON.stringify([
          m.source,
          platformKey,
          accountKey,
          sha(m.promptText),
          m.observedModel,
          m.webSearch,
          m.textBasis,
          EXTRACTOR_VERSION,
          sha(snapshot),
        ]),
      );
      this.exec(
        "INSERT INTO operator_imports(id,source,platform,account_label,prompt_text,answer_text,text_sha256,source_url,text_basis,captured_at,capture_time_basis,imported_at,observed_model,web_search,entities_json,rankable,analyzer_version,cohort,fingerprint,permission_confirmed) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)",
        id,
        m.source,
        m.platform,
        m.accountLabel,
        m.promptText,
        m.answerText,
        textSha,
        m.sourceUrl,
        m.textBasis,
        m.capturedAt,
        m.captureTimeBasis,
        ts,
        m.observedModel,
        m.webSearch,
        snapshot,
        Number(rankable),
        EXTRACTOR_VERSION,
        cohort,
        fingerprint,
      );
      for (const [index, image] of images.entries())
        this.exec(
          "INSERT INTO operator_images(id,import_id,label,seq,mime,width,height,sha256,byte_size,bytes) VALUES(?,?,?,?,?,?,?,?,?,?)",
          randomUUID(),
          id,
          "Kaynak görüntüsü " + (index + 1),
          index + 1,
          image.mime,
          image.width,
          image.height,
          image.sha256,
          image.bytes.length,
          image.bytes,
        );
      for (const hit of mentions)
        this.exec(
          "INSERT INTO operator_mentions VALUES(?,?,?,?,?,?,?,?,?,?)",
          hit.id,
          id,
          hit.entityId,
          hit.name,
          hit.alias,
          hit.start,
          hit.end,
          hit.snippet,
          hit.rank,
          hit.category,
        );
      onSave?.(id,images,m);
      return { id, source: m.source, duplicate: false };
    });
  }
}
