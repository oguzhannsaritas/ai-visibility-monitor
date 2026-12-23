import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";

type Env = Record<string, string | undefined>;
export type CloudAccess =
  | {
      mode: "cloud";
      bindHost: "127.0.0.1" | "0.0.0.0";
      operator: string;
      expectedDigest: Buffer;
    }
  | { mode: "local"; bindHost: "127.0.0.1" };
const hash = (s: string) => createHash("sha256").update(s).digest();
export function deploymentConfig(env: Env): CloudAccess {
  const mode =
    env.AVM_MODE ?? (env.NODE_ENV === "production" ? "cloud" : "local");
  const bind = env.AVM_BIND_HOST ?? "127.0.0.1";
  if (mode !== "cloud" && mode !== "local")
    throw Error("AVM_MODE local/cloud olmalı.");
  if (bind !== "127.0.0.1" && bind !== "0.0.0.0")
    throw Error("AVM_BIND_HOST desteklenmiyor.");
  if (mode === "local") {
    if (bind !== "127.0.0.1" || env.NODE_ENV === "production")
      throw Error("Yerel mod yalnız loopback geliştirme içindir.");
    return { mode: "local", bindHost: "127.0.0.1" };
  }
  const operator = env.AVM_CLOUD_USER ?? "operator",
    path = env.AVM_PASSWORD_FILE;
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(operator) || !path || !isAbsolute(path))
    throw Error(
      "Bulut modu için operatör ve mutlak AVM_PASSWORD_FILE zorunlu.",
    );
  let content: string;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > 1024) throw Error();
    content = readFileSync(path, "utf8").replace(/\r?\n$/, "");
  } catch {
    throw Error("Operatör parola dosyası okunamadı.");
  }
  if (!/^[\x21-\x7e]{32,256}$/.test(content) || new Set(content).size < 10)
    throw Error(
      "Güçlü, rastgele üretilmiş en az 32 karakterlik operatör parolası gerekli.",
    );
  return {
    mode: "cloud",
    bindHost: bind,
    operator,
    expectedDigest: hash(operator + ":" + content),
  };
}
export function authenticated(header: string | undefined, access: CloudAccess) {
  if (access.mode === "local") return true;
  if (
    !header ||
    header.length > 1024 ||
    !/^Basic [A-Za-z0-9+/]+={0,2}$/i.test(header)
  )
    return false;
  const candidate = Buffer.from(header.slice(6), "base64").toString("utf8");
  return timingSafeEqual(hash(candidate), access.expectedDigest);
}
export const isLoopback = (address: string | undefined) =>
  address === "127.0.0.1" ||
  address === "::1" ||
  address === "::ffff:127.0.0.1";

const platformNames = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  gemini: "Gemini",
};
type Platform = keyof typeof platformNames;
type Review = {
  platform: Platform;
  plan: string;
  approvalReference: string;
  workflow: string;
  expiresOn: string;
};
export function readReviews(file: string | undefined): Review[] {
  if (!file) return [];
  if (!isAbsolute(file))
    throw Error("AVM_PROVIDER_REVIEW_FILE mutlak dosya yolu olmalı.");
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 16384) throw Error();
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(raw) || raw.length > 3) throw Error();
    const seen = new Set();
    return raw.map((rec: Record<string, unknown>) => {
      if (
        !rec ||
        typeof rec !== "object" ||
        typeof rec.platform !== "string" ||
        !Object.hasOwn(platformNames, rec.platform) ||
        seen.has(rec.platform)
      )
        throw Error();
      seen.add(rec.platform);
      if (
        Object.keys(rec).some(
          (k) =>
            ![
              "platform",
              "plan",
              "approvalReference",
              "workflow",
              "expiresOn",
            ].includes(k),
        )
      )
        throw Error();
      const clean = (s: unknown, max: number) => {
        if (
          typeof s !== "string" ||
          !s.trim() ||
          s.length > max ||
          /[\x00-\x1f]/.test(s)
        )
          throw Error();
        return s.trim();
      };
      const exp = clean(rec.expiresOn, 10);
      if (
        !/^\d{4}-\d\d-\d\d$/.test(exp) ||
        new Date(exp + "T00:00:00Z").toISOString().slice(0, 10) !== exp
      )
        throw Error();
      return {
        platform: rec.platform as Platform,
        plan: clean(rec.plan, 80),
        approvalReference: clean(rec.approvalReference, 120),
        workflow: clean(rec.workflow, 200),
        expiresOn: exp,
      };
    });
  } catch {
    throw Error(
      "Sağlayıcı inceleme dosyası okunamadı veya geçersiz. Anahtar/parola girmeyin.",
    );
  }
}
export function readiness(reviews: Review[], now = Date.now()) {
  return (Object.keys(platformNames) as Platform[]).map((k) => {
    const rev = reviews.find((r) => r.platform === k);
    return {
      platform: k,
      label: platformNames[k],
      providerEnabled: false,
      adapter: "NOT_INSTALLED",
      review: !rev
        ? "NOT_RECORDED"
        : Date.parse(rev.expiresOn + "T23:59:59.999Z") < now
          ? "EXPIRED"
          : "RECORDED_NOT_ACTIVATED",
      plan: rev?.plan ?? null,
      expiresOn: rev?.expiresOn ?? null,
    };
  });
}
