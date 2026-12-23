#!/usr/bin/env node
// Stages a backup onto a new, empty data directory. Never touches a running DB.
import { constants as C } from "node:fs";
import {
  open,
  mkdir,
  readdir,
  lstat,
  link,
  unlink,
  mkdtemp,
  rmdir,
} from "node:fs/promises";
import { resolve, dirname, basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  databaseName,
  manifestName,
  inventoryName,
  format,
  formatV2,
  formatV3,
  formatV4,
  formatV5,
  formatV6,
  manifestFormat,
  regular,
  fileInfo,
  ensurePortableHeader,
  inspectSnapshot,
  dirResolved,
  ensure,
  Fail,
  cleanFiles,
  syncDir,
  parse,
  reportError,
} from "./backup.mjs";
const SHA = /^[0-9a-f]{64}$/;
function validManifest(m) {
  ensure(
    m &&
      [format, formatV2, formatV3, formatV4, formatV5, formatV6].includes(m.format) &&
      typeof m.createdAt === "string" &&
      !Number.isNaN(Date.parse(m.createdAt)),
    "Yedek bildirimi veya sürümü geçersiz.",
  );
  if (m.format !== format) {
    ensure(
      m.schemaVersion ===
        (m.format === formatV6 ? 6 : m.format === formatV5 ? 5 : m.format === formatV4 ? 4 : m.format === formatV3 ? 3 : 2) &&
        Number.isSafeInteger(m.operatorImportCount) &&
        m.operatorImportCount >= 0,
      "İçe aktarım yedeği sayaçları/sürümü geçersiz.",
    );
  } else {
    ensure(
      m.schemaVersion === undefined && m.operatorImportCount === undefined,
      "Eski bildirim biçiminde beklenmeyen sürüm alanı.",
    );
  }
  ensure(
    [formatV3, formatV4, formatV5, formatV6].includes(m.format)
      ? Number.isSafeInteger(m.dotJobCount) && m.dotJobCount >= 0
      : m.dotJobCount === undefined,
    "Dot görev sayacı veya bildirim biçimi geçersiz.",
  );
  ensure(
    [formatV4, formatV5, formatV6].includes(m.format)
      ? Number.isSafeInteger(m.dotMailSubmissionCount) &&
          m.dotMailSubmissionCount >= 0 &&
          m.dotMailSubmissionCount <= m.dotJobCount
      : m.dotMailSubmissionCount === undefined,
    "Mail işlem sayacı veya bildirim biçimi geçersiz.",
  );
  ensure([formatV5, formatV6].includes(m.format) ? Number.isSafeInteger(m.gmailSelfClaimCount) && m.gmailSelfClaimCount >= 0 && m.gmailSelfClaimCount <= m.dotMailSubmissionCount : m.gmailSelfClaimCount === undefined, "Gmail iş üstlenme sayacı geçersiz.");
  for (const val of [m.database?.sha256, m.schemaSha256, m.inventorySha256])
    ensure(
      typeof val === "string" && SHA.test(val),
      "Bildirim özeti geçersiz.",
    );
  for (const n of [
    m.database?.bytes,
    m.runCount,
    m.answerCount,
    m.artifactCount,
    m.artifactBytes,
  ])
    ensure(Number.isSafeInteger(n) && n >= 0, "Bildirim sayacı geçersiz.");
  ensure(m.database.bytes >= 100, "Veritabanı boyutu geçersiz.");
}
async function readManifest(dir) {
  const h = await regular(join(dir, manifestName));
  try {
    ensure((await h.stat()).size <= 8192, "Bildirim dosyası çok büyük.");
    let m;
    try {
      m = JSON.parse(await h.readFile("utf8"));
    } catch {
      throw new Fail("Bildirim okunamadı.");
    }
    validManifest(m);
    return m;
  } finally {
    await h.close();
  }
}
async function copyVerified(src, dst, expected) {
  const from = await regular(src);
  try {
    ensure(
      (await from.stat()).size === expected.bytes,
      "Veritabanı boyutu beklenenden farklı.",
    );
    const to = await open(
      dst,
      C.O_CREAT | C.O_EXCL | C.O_WRONLY | C.O_NOFOLLOW,
      0o600,
    );
    try {
      let bytes = 0;
      for await (const chunk of from.createReadStream({ autoClose: false })) {
        bytes += chunk.length;
        ensure(bytes <= expected.bytes, "Kopyalanan görüntü değişti.");
        await to.writeFile(chunk);
      }
      ensure(bytes === expected.bytes, "Veritabanı eksik kopyalandı.");
      await to.sync();
    } finally {
      await to.close();
    }
  } finally {
    await from.close();
  }
  const copied = await fileInfo(dst);
  ensure(
    copied.sha256 === expected.sha256 && copied.bytes === expected.bytes,
    "Kopyanın SHA-256 özeti bildirimle eşleşmiyor.",
  );
}
export async function stageRestore({ from, to, offline = false }) {
  ensure(
    offline === true,
    "Bakım penceresinde hedef uygulamayı durdurun ve --offline kullanın.",
  );
  ensure(
    typeof from === "string" &&
      from.trim() &&
      typeof to === "string" &&
      to.trim(),
    "--from ve --to yolları zorunlu.",
  );
  const source = await dirResolved(from),
    parent = await dirResolved(dirname(resolve(to))),
    target = join(parent, basename(resolve(to)));
  ensure(
    target !== source &&
      !target.startsWith(source + "/") &&
      !source.startsWith(target + "/"),
    "Yedek ve hedef dizinler ayrılmalıdır.",
  );
  const expectedFiles = [databaseName, manifestName, inventoryName].sort();
  ensure(
    JSON.stringify((await readdir(source)).sort()) ===
      JSON.stringify(expectedFiles),
    "Yedek yalnızca beklenen üç dosyayı içermelidir.",
  );
  const manifest = await readManifest(source),
    inventory = await fileInfo(join(source, inventoryName));
  ensure(
    inventory.sha256 === manifest.inventorySha256,
    "Görüntü envanterinin SHA-256 özeti eşleşmiyor.",
  );
  let created = false,
    stage = null,
    installed = false,
    installedInode = null;
  const targetDb = join(target, databaseName);
  try {
    try {
      await mkdir(target, { mode: 0o700 });
      created = true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    ensure(
      (await dirResolved(target)) === target,
      "Hedef gerçek özel bir dizin olmalı.",
    );
    ensure(
      (await readdir(target)).length === 0,
      "Hedef boş değil. Mevcut verilere dokunulmadı; yeni veri dizini seçin.",
    );
    stage = await mkdtemp(join(target, ".restore-"));
    const temp = join(stage, databaseName);
    await copyVerified(join(source, databaseName), temp, manifest.database);
    await ensurePortableHeader(temp);
    // The application-supplied schema is the only authority. Archive SQL is never replayed.
    const checked = inspectSnapshot(temp);
    ensure(
      manifestFormat(checked.schemaVersion) === manifest.format,
      "Şema ve yedek biçimi uyuşmuyor.",
    );
    for (const k of Object.keys(checked))
      ensure(
        checked[k] === manifest[k],
        "Kayıtlar veya kanıt envanteri bildirimle uyuşmuyor.",
      );
    const current = await readdir(target);
    ensure(
      current.length === 1 && current[0] === basename(stage),
      "Hedef kullanımda. Yeni bir boş dizin seçin.",
    );
    installedInode = await lstat(temp);
    // link(2) publishes the validated bytes without replacing an existing file.
    await link(temp, targetDb);
    installed = true;
    await unlink(temp);
    await rmdir(stage);
    stage = null;
    await syncDir(target);
    if (created) await syncDir(parent);
    return manifest;
  } catch (e) {
    if (installed) {
      const st = await lstat(targetDb).catch(() => null);
      if (st && st.ino === installedInode.ino && st.dev === installedInode.dev)
        await unlink(targetDb).catch(() => {});
    }
    if (stage)
      await cleanFiles(stage, [
        databaseName,
        databaseName + "-shm",
        databaseName + "-wal",
        databaseName + "-journal",
      ]);
    if (created) await rmdir(target).catch(() => {});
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
      from: { type: "string" },
      to: { type: "string" },
      offline: { type: "boolean" },
      help: { type: "boolean" },
    });
    if (v.help)
      console.log(
        "node deploy/restore.mjs --from YEDEK --to YENI_BOS_VERI_DIZINI --offline",
      );
    else {
      const m = await stageRestore({
        from: v.from,
        to: v.to,
        offline: v.offline,
      });
      console.log(
        "Yeni veri dizini doğrulandı: " +
          m.runCount +
          " otomatik koşu, " +
          (m.operatorImportCount ?? 0) +
          " operatör aktarımı, " +
          (m.dotJobCount ?? 0) +
          " Dot görevi, " +
          (m.dotMailSubmissionCount ?? 0) +
          " Mail işlem kaydı, " +
          m.artifactCount +
          " ekran görüntüsü. Servis başlatılmadı.",
      );
    }
  } catch (e) {
    reportError(e);
  }
}
