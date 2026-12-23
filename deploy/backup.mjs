#!/usr/bin/env node
// SQLite online backup + portable, read-only verified evidence manifest. No remote transfers.
import { backup as sqliteBackup, DatabaseSync } from "node:sqlite";
import {
  constants as C,
  closeSync,
  openSync,
  readFileSync,
  writeFileSync,
  fsyncSync,
} from "node:fs";
import {
  open,
  mkdir,
  lstat,
  readdir,
  rmdir,
  realpath,
  unlink,
  chmod,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const databaseName = "monitor.sqlite",
  manifestName = "manifest.json",
  inventoryName = "artifacts.ndjson";
export const format = "ai-visibility-monitor-sqlite-v1"; // historical manifest; do not rewrite
export const formatV2 = "ai-visibility-monitor-sqlite-v2";
export const formatV3 = "ai-visibility-monitor-sqlite-v3";
export const formatV4 = "ai-visibility-monitor-sqlite-v4";
export const formatV5 = "ai-visibility-monitor-sqlite-v5";
export const formatV6 = "ai-visibility-monitor-sqlite-v6";
export const manifestFormat = (version) =>
  version === 6
    ? formatV6
    : version === 5
    ? formatV5
    : version === 4
    ? formatV4
    : version === 3
      ? formatV3
      : version === 2
        ? formatV2
        : format;
const defaultData = fileURLToPath(new URL("../.data", import.meta.url));
const schemaFiles = new Map([
  [1, "../server/schema-v1.sql"],
  [2, "../server/schema-v2.sql"],
  [3, "../server/schema-v3.sql"],
  [4, "../server/schema-v4.sql"],
  [5, "../server/schema-v5.sql"],
  [6, "../server/schema.sql"],
]);
const MAX_BLOB = 64 * 1024 * 1024,
  MAX_ANSWER = 8 * 1024 * 1024;
export class Fail extends Error {}
export const ensure = (x, message) => {
  if (!x) throw new Fail(message);
};
const hash = (x) => createHash("sha256").update(x).digest("hex");
const safeDB = (file) =>
  new DatabaseSync(file, { readOnly: true, allowExtension: false });
export function parse(argv, options) {
  try {
    const { values } = parseArgs({
      args: argv,
      options,
      allowPositionals: false,
      strict: true,
    });
    return values;
  } catch {
    throw new Fail("Geçersiz seçenek. --help ile kullanımı gösterin.");
  }
}
export function reportError(e) {
  console.error(
    e instanceof Fail
      ? e.message
      : "İşlem başarısız. Dizin erişimi, boş alan ve SQLite sürümünü kontrol edin.",
  );
  process.exitCode = 1;
}
export async function dirResolved(dir) {
  const st = await lstat(dir);
  ensure(
    st.isDirectory() && !st.isSymbolicLink(),
    "Gerçek bir dizin seçin; sembolik bağ kabul edilmez.",
  );
  return realpath(dir);
}
export async function regular(path) {
  const h = await open(path, C.O_RDONLY | C.O_NOFOLLOW);
  try {
    ensure((await h.stat()).isFile(), "Beklenen öğe normal dosya değil.");
    return h;
  } catch (e) {
    await h.close();
    throw e;
  }
}
export async function fileInfo(path) {
  const h = await regular(path);
  try {
    const sum = createHash("sha256");
    let size = 0;
    for await (const b of h.createReadStream({ autoClose: false })) {
      sum.update(b);
      size += b.length;
    }
    return { sha256: sum.digest("hex"), bytes: size };
  } finally {
    await h.close();
  }
}
function schema(d) {
  return d
    .prepare(
      "SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY type,name,tbl_name",
    )
    .all();
}
function expectedSchema(version) {
  const file = schemaFiles.get(version);
  ensure(file, "Desteklenmeyen veritabanı sürümü.");
  const schemaSQL = readFileSync(new URL(file, import.meta.url), "utf8");
  const m = new DatabaseSync(":memory:", { allowExtension: false });
  try {
    m.exec(schemaSQL);
    ensure(
      m.prepare("PRAGMA user_version").get().user_version === version,
      "Paketin güvenilen şema tanımı eksik veya sürümü farklı.",
    );
    return JSON.stringify(schema(m));
  } finally {
    m.close();
  }
}

function checkSchema(db) {
  db.exec(
    "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; PRAGMA cell_size_check=ON",
  );
  const version = db.prepare("PRAGMA user_version").get().user_version;
  const referenceSchema = expectedSchema(version);
  ensure(
    JSON.stringify(schema(db)) === referenceSchema,
    "Şema bu uygulama sürümüyle eşleşmiyor; geri yükleme durduruldu.",
  );
  return { version, referenceSchema };
}
// Only exact known table/index definitions are accepted; no application SQL is read from the archive.
export function inspectSnapshot(path, onInventory = () => {}) {
  const db = safeDB(path);
  try {
    const { version, referenceSchema } = checkSchema(db);
    const integrity = db.prepare("PRAGMA integrity_check(1)").get();
    ensure(
      integrity?.integrity_check === "ok",
      "SQLite bütünlüğü doğrulanamadı.",
    );
    ensure(
      !db.prepare("PRAGMA foreign_key_check").get(),
      "Geçersiz kayıt ilişkisi bulundu.",
    );
    ensure(
      !db
        .prepare(
          "SELECT 1 AS x FROM artifacts WHERE typeof(bytes)!='blob' OR length(bytes)!=byte_size OR byte_size NOT BETWEEN 1 AND ? LIMIT 1",
        )
        .get(MAX_BLOB),
      "Görüntü boyutu veya veri türü geçersiz.",
    );
    ensure(
      !db
        .prepare(
          "SELECT 1 AS x FROM answers WHERE typeof(text)!='text' OR length(cast(text AS blob))>? LIMIT 1",
        )
        .get(MAX_ANSWER),
      "Yanıt boyutu veya veri türü geçersiz.",
    );
    if (version >= 2) {
      ensure(
        !db
          .prepare(
            "SELECT 1 FROM operator_images WHERE typeof(bytes)!='blob' OR length(bytes)!=byte_size OR byte_size NOT BETWEEN 1 AND 3145728 OR mime NOT IN ('image/png','image/jpeg') OR width<1 OR height<1 LIMIT 1",
          )
          .get(),
        "Operatör görüntüsünün türü, boyutu veya içeriği geçersiz.",
      );
      ensure(
        !db
          .prepare(
            "SELECT 1 FROM operator_imports i LEFT JOIN operator_images a ON a.import_id=i.id GROUP BY i.id HAVING count(a.id) NOT BETWEEN 1 AND 4 OR sum(a.byte_size)>6291456 LIMIT 1",
          )
          .get(),
        "Operatör kaydının kanıt sayısı veya toplam boyutu geçersiz.",
      );
      ensure(
        !db
          .prepare(
            "SELECT 1 FROM operator_imports WHERE source!='operator_import' OR typeof(answer_text)!='text' OR length(cast(answer_text AS blob))>? LIMIT 1",
          )
          .get(MAX_ANSWER),
        "Operatör kaydının kaynağı veya yanıt türü geçersiz.",
      );
    }
    let artifactCount = 0,
      artifactBytes = 0,
      answerCount = 0;
    const inventory = createHash("sha256");
    for (const a of db
      .prepare(
        version >= 2
          ? "SELECT a.id,a.run_id,a.seq,a.bytes,a.byte_size,a.sha256,a.mime,r.source FROM artifacts a JOIN runs r ON r.id=a.run_id UNION ALL SELECT a.id,a.import_id AS run_id,a.seq,a.bytes,a.byte_size,a.sha256,a.mime,'operator_import' AS source FROM operator_images a ORDER BY source,id"
          : "SELECT a.id,a.run_id,a.seq,a.bytes,a.byte_size,a.sha256,a.mime,r.source FROM artifacts a JOIN runs r ON r.id=a.run_id ORDER BY a.id",
      )
      .iterate()) {
      ensure(
        hash(a.bytes) === a.sha256,
        "Görüntünün içerik özeti kaydıyla eşleşmiyor.",
      );
      ensure(
        typeof a.id === "string" &&
          typeof a.run_id === "string" &&
          Number.isSafeInteger(a.seq) &&
          a.seq >= 0,
        "Görüntü envanteri geçersiz.",
      );
      // Do not change byte ordering/field set for v1: existing archives rely on its exact digest.
      if (version >= 2) {
        ensure(
          ["fixture", "live", "operator_import"].includes(a.source),
          "Kanıt kaynağı geçersiz.",
        );
        const mimes =
          a.source === "operator_import"
            ? ["image/png", "image/jpeg"]
            : ["image/png"];
        ensure(mimes.includes(a.mime), "Kanıt görüntü türü geçersiz.");
        const bytes = Buffer.from(a.bytes);
        ensure(
          a.mime === "image/png"
            ? bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
            : bytes.subarray(0, 2).toString("hex") === "ffd8" &&
                bytes.subarray(-2).toString("hex") === "ffd9",
          "Görüntü türü ve içerik eşleşmiyor.",
        );
      }
      const line =
        JSON.stringify({
          artifactRef: hash(version >= 2 ? a.source + "\0" + a.id : a.id),
          runRef: hash(version >= 2 ? a.source + "\0" + a.run_id : a.run_id),
          sequence: a.seq,
          bytes: a.byte_size,
          sha256: a.sha256,
          ...(version >= 2 ? { source: a.source, mime: a.mime } : {}),
        }) + "\n";
      inventory.update(line);
      onInventory(line);
      artifactCount++;
      artifactBytes += a.byte_size;
    }
    const answersSQL =
      version >= 2
        ? "SELECT text,sha256 FROM answers UNION ALL SELECT answer_text AS text,text_sha256 AS sha256 FROM operator_imports"
        : "SELECT text,sha256 FROM answers";
    for (const a of db.prepare(answersSQL).iterate()) {
      ensure(
        hash(a.text) === a.sha256,
        "Yanıt metninin içerik özeti eşleşmiyor.",
      );
      answerCount++;
    }
    return {
      ...(version >= 2
        ? {
            schemaVersion: version,
            operatorImportCount: db
              .prepare("SELECT count(*) n FROM operator_imports")
              .get().n,
          }
        : {}),
      ...(version >= 3
        ? { dotJobCount: db.prepare("SELECT count(*) n FROM dot_jobs").get().n }
        : {}),
      ...(version >= 4
        ? {
            dotMailSubmissionCount: db
              .prepare("SELECT count(*) n FROM dot_mail_submissions")
              .get().n,
          }
        : {}),
      ...(version >= 5 ? { gmailSelfClaimCount: db.prepare("SELECT count(*) n FROM gmail_self_claims").get().n } : {}),
      schemaSha256: hash(referenceSchema),
      runCount: db.prepare("SELECT count(*) n FROM runs").get().n,
      answerCount,
      artifactCount,
      artifactBytes,
      inventorySha256: inventory.digest("hex"),
    };
  } finally {
    db.close();
  }
}
async function ensurePortableHeader(path) {
  const h = await regular(path);
  try {
    const b = Buffer.alloc(100);
    const res = await h.read(b, 0, b.length, 0);
    ensure(
      res.bytesRead === 100 &&
        b.toString("utf8", 0, 16) === "SQLite format 3\0" &&
        b[18] === 1 &&
        b[19] === 1,
      "Tek dosyalı temiz bir SQLite görüntüsü bekleniyordu.",
    );
  } finally {
    await h.close();
  }
}
export { ensurePortableHeader };
export async function syncFile(path) {
  const h = await open(path, C.O_RDONLY | C.O_NOFOLLOW);
  try {
    await h.sync();
  } finally {
    await h.close();
  }
}
export async function syncDir(path) {
  const h = await open(path, C.O_RDONLY | C.O_DIRECTORY);
  try {
    await h.sync();
  } finally {
    await h.close();
  }
}
export async function cleanFiles(dir, names) {
  for (const name of names) {
    await unlink(join(dir, name)).catch(() => {});
  }
  await rmdir(dir).catch(() => {});
}
export async function makeBackup({
  dataDir = process.env.AVM_DATA_DIR || defaultData,
  output,
}) {
  ensure(
    typeof output === "string" && output.trim(),
    "Yeni yedek klasörünün yolunu --output ile belirtin.",
  );
  const srcDir = await dirResolved(dataDir),
    parent = await dirResolved(dirname(resolve(output))),
    out = join(parent, basename(resolve(output)));
  ensure(
    out !== srcDir && !out.startsWith(srcDir + "/"),
    "Yedekleri canlı veri dizininin dışında saklayın.",
  );
  const src = join(srcDir, databaseName),
    dest = join(out, databaseName);
  const sh = await regular(src);
  await sh.close();
  // Exclusive atomic creation: a previous/partial backup is never replaced.
  try {
    await mkdir(out, { mode: 0o700 });
  } catch (e) {
    if (e.code === "EEXIST")
      throw new Fail("Yedek hedefi zaten var; yeni bir dizin adı kullanın.");
    throw e;
  }
  try {
    const db = safeDB(src);
    try {
      db.exec(
        "PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON",
      );
      await sqliteBackup(db, dest, { rate: 256 });
    } finally {
      db.close();
    }
    await chmod(dest, 0o600);
    const ro = safeDB(dest);
    try {
      checkSchema(ro);
    } finally {
      ro.close();
    }
    const portable = new DatabaseSync(dest, { allowExtension: false });
    try {
      portable.exec("PRAGMA trusted_schema=OFF");
      ensure(
        portable.prepare("PRAGMA journal_mode=DELETE").get()?.journal_mode ===
          "delete",
        "Bağımsız görüntü oluşturulamadı.",
      );
      portable.exec("PRAGMA secure_delete=ON; VACUUM");
    } finally {
      portable.close();
    }
    await ensurePortableHeader(dest);
    await syncFile(dest);
    const fd = openSync(join(out, inventoryName), "wx", 0o600);
    let stats;
    try {
      stats = inspectSnapshot(dest, (line) => writeFileSync(fd, line));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const manifest = {
      format: manifestFormat(stats.schemaVersion),
      createdAt: new Date().toISOString(),
      database: await fileInfo(dest),
      ...stats,
    };
    const mh = await open(join(out, manifestName), "wx", 0o600);
    try {
      await mh.writeFile(JSON.stringify(manifest, null, 2) + "\n");
      await mh.sync();
    } finally {
      await mh.close();
    }
    ensure(
      (await readdir(out)).length === 3,
      "Yedekte beklenmeyen ek dosya bulundu.",
    );
    await syncDir(out);
    await syncDir(parent);
    return manifest;
  } catch (e) {
    await cleanFiles(out, [
      manifestName,
      inventoryName,
      databaseName,
      databaseName + "-shm",
      databaseName + "-wal",
      databaseName + "-journal",
    ]);
    throw e;
  }
}
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  process.umask(0o077);
  try {
    const v = parse(process.argv.slice(2), {
      "data-dir": { type: "string" },
      output: { type: "string" },
      help: { type: "boolean" },
    });
    if (v.help)
      console.log(
        "node deploy/backup.mjs [--data-dir VERI_DIZINI] --output YENI_YEDEK_DIZINI",
      );
    else {
      const m = await makeBackup({ dataDir: v["data-dir"], output: v.output });
      console.log(
        "Yedek doğrulandı: " +
          m.runCount +
          " otomatik koşu, " +
          (m.operatorImportCount ?? 0) +
          " operatör aktarımı, " +
          (m.dotJobCount ?? 0) +
          " Dot görevi, " +
          (m.dotMailSubmissionCount ?? 0) +
          " Mail işlem kaydı, " +
          m.answerCount +
          " yanıt, " +
          m.artifactCount +
          " ekran görüntüsü. SHA-256: " +
          m.database.sha256,
      );
    }
  } catch (e) {
    reportError(e);
  }
}
