import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import jpeg from "jpeg-js";
import pngjs from "pngjs";
import { ApiError } from "./types.ts";

type Mime = "image/png" | "image/jpeg";
type Wire = { mime: Mime; dataBase64: string };
type Size = { width: number; height: number };
export type ValidatedShot = Size & {
  bytes: Buffer;
  mime: Mime;
  sha256: string;
};
const MiB = 1024 ** 2,
  FILE = 3 * MiB,
  BATCH = 6 * MiB,
  PIXELS = 20_000_000,
  SIDE = 16384;
const PNG_SIG = Buffer.from("89504e470d0a1a0a", "hex");
// Exact, deterministic 456-byte sRGB ICC profile emitted by a local Chrome screenshot
// of a blank test page. No arbitrary profiles, identifying tags, or profile fragments.
const SAFE_ICC = new Set([
  "12afb4d9953adee0607d347daee5b78b18d6b3cab2d572b88970703f5edb37bc",
]);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const format = () =>
  new ApiError(
    400,
    "PNG/JPEG eksik, bozuk veya desteklenmeyen bir kodlamada. Üstverisiz, 8 bit sRGB PNG ya da standart (baseline) JPEG olarak dışa aktarın.",
  );
const metadata = () =>
  new ApiError(
    400,
    "Ek üstveri, animasyon veya bilinmeyen renk profili kabul edilmez. Özel bilgileri kapatıp üstverisiz sRGB PNG/JPEG olarak dışa aktarın.",
  );
function must(x: unknown): asserts x {
  if (!x) throw format();
}
function dims(width: number, height: number): Size {
  must(width > 0 && height > 0);
  if (width > SIDE || height > SIDE || width * height > PIXELS)
    throw new ApiError(
      413,
      "Görsel en fazla 16.384 piksel kenar ve 20 megapiksel olabilir.",
    );
  return { width, height };
}
function wires(v: unknown): Wire[] {
  if (!Array.isArray(v) || !v.length)
    throw new ApiError(400, "En az bir ekran görüntüsü seçin.");
  if (v.length > 4)
    throw new ApiError(413, "En fazla dört ekran görüntüsü kabul edilir.");
  let total = 0;
  return v.map((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      (item.mime !== "image/png" && item.mime !== "image/jpeg")
    )
      throw new ApiError(400, "Yalnız image/png ile image/jpeg kabul edilir.");
    const s = item.dataBase64;
    if (typeof s !== "string" || !s || s.length % 4 !== 0)
      throw new ApiError(400, "Standart base64 görüntü verisi gerekli.");
    const n =
      (s.length / 4) * 3 - (s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0);
    if (n > FILE || (total += n) > BATCH)
      throw new ApiError(
        413,
        "Görsel başına 3 MiB, toplamda 6 MiB sınırı vardır.",
      );
    return { mime: item.mime, dataBase64: s };
  });
}
function exactInflate(b: Buffer, limit: number): Buffer {
  // info=true exposes consumed compressed bytes; inflateSync alone ignores a trailer.
  const inflated = inflateSync(b, {
    maxOutputLength: limit,
    info: true,
  }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
  must(inflated.engine.bytesWritten === b.length);
  return inflated.buffer;
}
function checkPng(b: Buffer, budget: number): Size {
  must(b.length >= 45 && b.subarray(0, 8).equals(PNG_SIG));
  const width = b.readUInt32BE(16),
    height = b.readUInt32BE(20),
    size = dims(width, height);
  if (width * height > budget)
    throw new ApiError(
      413,
      "Görsellerin toplamı en fazla 20 megapiksel olabilir.",
    );
  const ct = b[25],
    depth = b[24],
    channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[ct];
  must(depth === 8 && !!channels && b[26] === 0 && b[27] === 0 && b[28] === 0);
  const seen = new Set<string>(),
    chunks: Buffer[] = [];
  let at = 8,
    count = 0,
    entries = 0,
    ended = false;
  while (at < b.length) {
    must(++count <= 4096 && at + 12 <= b.length);
    const len = b.readUInt32BE(at),
      end = at + len + 12;
    must(end <= b.length);
    const kind = b.toString("latin1", at + 4, at + 8),
      d = b.subarray(at + 8, end - 4);
    must(crc32(b.subarray(at + 4, end - 4)) === b.readUInt32BE(end - 4));
    if (at === 8) must(kind === "IHDR" && len === 13);
    if (kind !== "IDAT") must(!seen.has(kind));
    if (seen.has("IDAT")) must(kind === "IDAT" || kind === "IEND");
    switch (kind) {
      case "IHDR":
        must(at === 8);
        break;
      case "PLTE":
        must(
          [2, 3, 6].includes(ct) &&
            len > 0 &&
            len <= 768 &&
            len % 3 === 0 &&
            !seen.has("tRNS"),
        );
        entries = len / 3;
        break;
      case "tRNS":
        must(
          ct === 3
            ? entries > 0 && len > 0 && len <= entries
            : ct === 0
              ? len === 2 && d.readUInt16BE(0) < 256
              : ct === 2 &&
                len === 6 &&
                [0, 2, 4].every((i) => d.readUInt16BE(i) < 256),
        );
        break;
      case "sRGB":
        must(!seen.has("iCCP") && !entries && len === 1 && d[0] <= 3);
        break;
      case "gAMA":
        must(!entries && len === 4 && d.readUInt32BE(0) > 0);
        break;
      case "cHRM":
        must(!entries && len === 32);
        break;
      case "pHYs":
        must(len === 9 && d[8] <= 1);
        break;
      case "sBIT":
        must(
          !entries &&
            len === (ct === 3 ? 3 : channels) &&
            d.every((x) => x >= 1 && x <= 8),
        );
        break;
      case "bKGD":
        must(
          ct === 3
            ? entries > 0 && len === 1 && d[0] < entries
            : len === ([0, 4].includes(ct) ? 2 : 6),
        );
        break;
      case "iCCP": {
        const n = d.indexOf(0);
        if (
          seen.has("sRGB") ||
          entries ||
          n < 1 ||
          n > 32 ||
          d[n + 1] !== 0 ||
          len > 4096 ||
          !["icc", "ICC Profile", "sRGB", "sRGB IEC61966-2.1"].includes(
            d.toString("latin1", 0, n),
          )
        )
          throw metadata();
        if (!SAFE_ICC.has(sha(exactInflate(d.subarray(n + 2), 4096))))
          throw metadata();
        break;
      }
      case "IDAT":
        must(ct !== 3 || entries > 0);
        chunks.push(d);
        break;
      case "IEND":
        must(seen.has("IDAT") && len === 0 && end === b.length);
        ended = true;
        break;
      default:
        throw metadata();
    }
    seen.add(kind);
    at = end;
  }
  must(ended && chunks.length > 0);
  const row = 1 + width * channels,
    raw = exactInflate(Buffer.concat(chunks), height * row);
  must(raw.length === height * row);
  for (let i = 0; i < raw.length; i += row) must(raw[i] <= 4);
  // Real decoder unfilters every scanline and resolves palette/transparent pixels.
  const pixels = pngjs.PNG.sync.read(b, { checkCRC: true });
  must(
    pixels.width === width &&
      pixels.height === height &&
      pixels.data.length === width * height * 4,
  );
  return size;
}

type Huff = {
  first: number[];
  count: number[];
  index: number[];
  values: Buffer;
};
type JComp = {
  id: number;
  h: number;
  v: number;
  q: number;
  dc?: Huff;
  ac?: Huff;
};
// Validate exactly the encoded blocks in one baseline sequential scan. jpeg-js can
// accept extraneous bytes before EOI, so full pixel decoding is necessary but not sufficient.
function exactScan(
  b: Buffer,
  start: number,
  size: Size,
  comps: JComp[],
  interval: number,
) {
  const maxH = Math.max(...comps.map((c) => c.h)),
    maxV = Math.max(...comps.map((c) => c.v));
  const mcus =
    Math.ceil(size.width / (8 * maxH)) * Math.ceil(size.height / (8 * maxV));
  let p = start,
    left = 0,
    data = 0,
    seq = 0;
  function bit() {
    if (!left) {
      must(p < b.length - 2);
      data = b[p++];
      if (data === 255) must(b[p++] === 0);
      left = 8;
    }
    return (data >> --left) & 1;
  }
  function symbol(h: Huff) {
    let val = 0;
    for (let n = 1; n <= 16; n++) {
      val = (val << 1) | bit();
      const d = val - h.first[n];
      if (d >= 0 && d < h.count[n]) return h.values[h.index[n] + d];
    }
    throw format();
  }
  function padding() {
    must(!left || (data & ((1 << left) - 1)) === (1 << left) - 1);
    left = 0;
  }
  for (let m = 0; m < mcus; m++) {
    if (interval && m && m % interval === 0) {
      padding();
      must(b[p++] === 255 && b[p++] === 0xd0 + (seq++ % 8));
    }
    for (const c of comps)
      for (let block = 0; block < c.h * c.v; block++) {
        const cat = symbol(c.dc!);
        for (let j = 0; j < cat; j++) bit();
        for (let k = 1; k < 64;) {
          const code = symbol(c.ac!);
          if (code === 0) break;
          if (code === 0xf0) {
            k += 16;
            must(k <= 64);
            continue;
          }
          k += code >> 4;
          must(k < 64);
          for (let j = 0; j < (code & 15); j++) bit();
          k++;
        }
      }
  }
  padding();
  must(p === b.length - 2 && b[p] === 255 && b[p + 1] === 0xd9);
}
function checkJpeg(b: Buffer, budget: number): Size {
  must(
    b.length > 10 &&
      b[0] === 255 &&
      b[1] === 0xd8 &&
      b[b.length - 2] === 255 &&
      b[b.length - 1] === 0xd9,
  );
  let at = 2,
    n = 0,
    size: Size | undefined,
    interval = 0,
    haveDRI = false,
    hadICC = false,
    hadJFIF = false;
  const qs = new Set<number>(),
    hs = new Map<number, Huff>(),
    comps: JComp[] = [];
  while (at < b.length - 2) {
    must(++n <= 64 && b[at++] === 255 && at + 3 <= b.length);
    const marker = b[at++],
      len = b.readUInt16BE(at),
      end = at + len;
    must(len >= 2 && end <= b.length - 2);
    const d = b.subarray(at + 2, end);
    at = end;
    if (marker === 0xe0) {
      if (
        hadJFIF ||
        d.length !== 14 ||
        d.toString("latin1", 0, 5) !== "JFIF\0" ||
        d[5] !== 1 ||
        d[6] > 2 ||
        d[7] > 2 ||
        d[12] ||
        d[13]
      )
        throw metadata();
      hadJFIF = true;
    } else if (marker === 0xe2) {
      if (
        hadICC ||
        d.length !== 470 ||
        d.toString("latin1", 0, 12) !== "ICC_PROFILE\0" ||
        d[12] !== 1 ||
        d[13] !== 1 ||
        !SAFE_ICC.has(sha(d.subarray(14)))
      )
        throw metadata();
      hadICC = true;
    } else if (marker === 0xdb) {
      must(d.length > 0 && d.length % 65 === 0);
      for (let i = 0; i < d.length; i += 65) {
        const id = d[i];
        must(
          id <= 3 &&
            !qs.has(id) &&
            d.subarray(i + 1, i + 65).every((x) => x !== 0),
        );
        qs.add(id);
      }
    } else if (marker === 0xc0) {
      must(
        !size &&
          d.length >= 9 &&
          d[0] === 8 &&
          (d[5] === 1 || d[5] === 3) &&
          d.length === 6 + d[5] * 3,
      );
      size = dims(d.readUInt16BE(3), d.readUInt16BE(1));
      if (size.width * size.height > budget)
        throw new ApiError(
          413,
          "Görsellerin toplamı en fazla 20 megapiksel olabilir.",
        );
      for (let i = 6; i < d.length; i += 3) {
        const id = d[i],
          h = d[i + 1] >> 4,
          v = d[i + 1] & 15,
          q = d[i + 2];
        must(
          !comps.some((c) => c.id === id) &&
            h >= 1 &&
            h <= 4 &&
            v >= 1 &&
            v <= 4 &&
            q <= 3,
        );
        comps.push({ id, h, v, q });
      }
      must(comps.reduce((s, c) => s + c.h * c.v, 0) <= 10);
      if (comps.length === 1) must(comps[0].h === 1 && comps[0].v === 1);
    } else if (marker === 0xc4) {
      must(d.length >= 18);
      for (let i = 0; i < d.length;) {
        const id = d[i++];
        must(
          id >> 4 <= 1 && (id & 15) <= 3 && !hs.has(id) && i + 16 <= d.length,
        );
        const count = [0, ...d.subarray(i, i + 16)],
          first = [0],
          index = [0];
        i += 16;
        let symbols = 0,
          code = 0;
        for (let bits = 1; bits <= 16; bits++) {
          first[bits] = code;
          index[bits] = symbols;
          symbols += count[bits];
          must(code + count[bits] < 1 << bits);
          code = (code + count[bits]) * 2;
        }
        must(symbols >= 1 && symbols <= 256 && i + symbols <= d.length);
        const values = d.subarray(i, i + symbols);
        i += symbols;
        must(
          new Set(values).size === symbols &&
            values.every((v) =>
              id < 16
                ? v <= 11
                : v === 0 || v === 0xf0 || ((v & 15) > 0 && (v & 15) <= 10),
            ),
        );
        hs.set(id, { first, index, count, values });
      }
    } else if (marker === 0xdd) {
      must(!haveDRI && d.length === 2);
      haveDRI = true;
      interval = d.readUInt16BE(0);
    } else if (marker === 0xda) {
      must(
        size &&
          d.length === 4 + comps.length * 2 &&
          d[0] === comps.length &&
          d[d.length - 3] === 0 &&
          d[d.length - 2] === 63 &&
          d[d.length - 1] === 0,
      );
      const order: JComp[] = [];
      for (let i = 1; i < d.length - 3; i += 2) {
        const c = comps.find((c) => c.id === d[i]),
          sel = d[i + 1];
        must(
          c &&
            !order.includes(c) &&
            qs.has(c.q) &&
            sel >> 4 <= 3 &&
            (sel & 15) <= 3,
        );
        c.dc = hs.get(sel >> 4);
        c.ac = hs.get(16 + (sel & 15));
        must(c.dc && c.ac);
        order.push(c);
      }
      exactScan(b, at, size, order, interval);
      const decoded = jpeg.decode(b, {
        useTArray: true,
        formatAsRGBA: false,
        tolerantDecoding: false,
        maxResolutionInMP: 20,
        maxMemoryUsageInMB: 320,
      });
      must(
        decoded.width === size.width &&
          decoded.height === size.height &&
          decoded.data.length === size.width * size.height * 3,
      );
      return size;
    } else if (marker === 0xfe || (marker >= 0xe1 && marker <= 0xef)) {
      throw metadata();
    } else {
      throw format();
    }
  }
  throw format();
}

export function validateScreenshots(value: unknown): ValidatedShot[] {
  const rows = wires(value),
    result: ValidatedShot[] = [],
    hashes = new Set<string>();
  let remaining = PIXELS;
  try {
    for (const { mime, dataBase64: s } of rows) {
      // Canonical roundtrip rejects whitespace, URL-safe variants, padding errors and ignored bytes.
      const bytes = Buffer.from(s, "base64");
      if (!bytes.length || bytes.toString("base64") !== s)
        throw new ApiError(
          400,
          "Görsel standart ve eksiksiz base64 olmalıdır.",
        );
      const hash = sha(bytes);
      if (hashes.has(hash))
        throw new ApiError(400, "Aynı görsel iki kez eklenemez.");
      hashes.add(hash);
      const size =
        mime === "image/png"
          ? checkPng(bytes, remaining)
          : checkJpeg(bytes, remaining);
      remaining -= size.width * size.height;
      result.push({ bytes, mime, ...size, sha256: hash });
    }
    return result;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw format();
  }
}

const workerTag = "avm-local-image-validation-v1";
if (!isMainThread && workerData?.tag === workerTag && parentPort) {
  try {
    parentPort.postMessage({
      ok: true,
      rows: validateScreenshots(workerData.rows),
    });
  } catch (e) {
    const err = e instanceof ApiError ? e : format();
    parentPort.postMessage({
      ok: false,
      status: err.status,
      message: err.message,
    });
  }
}
let busy = false;
/** Authenticated HTTP route: one bounded decoder at a time; never block the queue timer. */
export async function validateScreenshotsAsync(
  value: unknown,
  signal?: AbortSignal,
): Promise<ValidatedShot[]> {
  if (signal?.aborted) throw new ApiError(400, "Aktarım iptal edildi.");
  if (busy)
    throw new ApiError(
      429,
      "Başka görseller doğrulanıyor; biraz sonra yeniden deneyin.",
    );
  const rows = wires(value);
  busy = true;
  let w: Worker | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    abort: (() => void) | undefined;
  try {
    w = new Worker(new URL(import.meta.url), {
      workerData: { tag: workerTag, rows },
      execArgv: [],
      resourceLimits: {
        maxOldGenerationSizeMb: 256,
        maxYoungGenerationSizeMb: 32,
        stackSizeMb: 4,
      },
    });
    return await new Promise<ValidatedShot[]>((resolve, reject) => {
      abort = () => reject(new ApiError(400, "Aktarım iptal edildi."));
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      timer = setTimeout(
        () =>
          reject(
            new ApiError(
              413,
              "Görseller doğrulama süresi sınırını aştı. Daha küçük görüntüler seçin.",
            ),
          ),
        15000,
      );
      w!.once("message", (m) =>
        m.ok
          ? resolve(
              (m.rows as ValidatedShot[]).map((s) => ({
                ...s,
                bytes: Buffer.from(s.bytes),
              })),
            )
          : reject(new ApiError(m.status, m.message)),
      );
      w!.once("error", () =>
        reject(
          new ApiError(
            413,
            "Görsel doğrulama kaynağı yetersiz. Daha küçük görüntüler seçin.",
          ),
        ),
      );
      w!.once("exit", (code) =>
        reject(
          new ApiError(
            400,
            code
              ? "Görsel doğrulama durduruldu."
              : "Görsel doğrulama tamamlanamadı.",
          ),
        ),
      );
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
    if (w) await w.terminate().catch(() => {});
    busy = false;
  }
}
