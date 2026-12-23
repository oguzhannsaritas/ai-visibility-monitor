// Local, single-operator maintenance. Never invoked at application startup or over HTTP.
import { DatabaseSync } from "node:sqlite";
import { lstat, realpath } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ensure,
  regular,
  databaseName,
  parse,
  reportError,
} from "./backup.mjs";

const help = `Kullanım (kayıtlı mutlak dizin; varsayılan yalnız önizleme):
  node deploy/remove-fixture.mjs --data-dir /mutlak/veri
  node deploy/remove-fixture.mjs --data-dir /mutlak/veri --apply

Uygulamayı, test işçilerini ve diğer yazıcıları durdurun. Ayrı bir dizine doğrulanmış
yedek aldıktan sonra önizleme sayılarını inceleyin. --apply aynı seçimi yazma
kilidi altında yeniden hesaplar ve yalnız doğrulanmış yerel test verisini temizler.
Karışık, kaynaksız, özel/canlı hedefler ile gerçek kanıtlar korunur. Bekleyen
veya boş test planları bile yalnız hedeflerin tamamı doğrulanırsa kaldırılır.
Günlük/VACUUM, kalıcı silme ve yedek silme yok; bu işlem güvenli imha değildir.`;

const localAccount = "a.source='fixture' AND a.platform='fixture'";
const schemaText = (db) =>
  JSON.stringify(
    db
      .prepare(
        "SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY type,name,tbl_name",
      )
      .all(),
  );
function assertSchema(db) {
  const version = db.prepare("PRAGMA user_version").get().user_version;
  ensure(
    [2, 3, 4, 5, 6].includes(version),
    "Desteklenmeyen şema sürümü; işlem durdu.",
  );
  const ref = new DatabaseSync(":memory:", { allowExtension: false });
  try {
    ref.exec(
      readFileSync(
        new URL(
          version === 2
            ? "../server/schema-v2.sql"
            : version === 3
              ? "../server/schema-v3.sql"
              : version === 4 ? "../server/schema-v4.sql" : version === 5 ? "../server/schema-v5.sql" : "../server/schema.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    ensure(
      ref.prepare("PRAGMA user_version").get().user_version === version &&
        schemaText(ref) === schemaText(db),
      "Beklenen tablo, indeks ve görünümler tam eşleşmedi. Hiçbir kayıt silinmedi.",
    );
    return version;
  } finally {
    ref.close();
  }
}
function isFixtureUrl(s) {
  if (typeof s !== "string") return 0;
  try {
    const u = new URL(s);
    return Number(
      u.protocol === "http:" &&
        ["127.0.0.1", "[::1]", "localhost"].includes(u.hostname) &&
        u.pathname === "/fixture" &&
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash,
    );
  } catch {
    return 0;
  }
}
const children = ["events", "artifacts", "answers", "attempts", "mentions"];
const baseProtectedTables = [
  "operator_imports",
  "operator_images",
  "operator_mentions",
  "entities",
  "prompts",
  "project",
];
function selectCandidates(db, version) {
  // Snapshot candidates before deleting any references. Mixed or empty target sets never prove a plan's provenance.
  db.exec(`
    CREATE TEMP TABLE c_runs(id TEXT PRIMARY KEY NOT NULL) STRICT;
    INSERT INTO c_runs SELECT r.id FROM main.runs r JOIN main.accounts a ON a.id=r.account_id
      WHERE r.source='fixture' AND r.platform='fixture' AND ${localAccount}
        AND r.adapter_version='fixture-ui-v1' AND (r.observed_model IS NULL OR r.observed_model='fixture-tr-v1')
        AND NOT EXISTS (SELECT 1 FROM main.answers x WHERE x.run_id=r.id AND is_fixture_url(x.url)=0);
    CREATE TEMP TABLE c_schedules(id TEXT PRIMARY KEY NOT NULL) STRICT;
    INSERT INTO c_schedules SELECT s.id FROM main.schedules s
      WHERE EXISTS (SELECT 1 FROM main.targets t WHERE t.schedule_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM main.targets t JOIN main.accounts a ON a.id=t.account_id WHERE t.schedule_id=s.id AND NOT (${localAccount}))
        AND NOT EXISTS (SELECT 1 FROM main.batches b JOIN main.runs r ON r.batch_id=b.id WHERE b.schedule_id=s.id AND NOT EXISTS(SELECT 1 FROM c_runs c WHERE c.id=r.id));
    CREATE TEMP TABLE c_batches(id TEXT PRIMARY KEY NOT NULL) STRICT;
    INSERT INTO c_batches SELECT id FROM main.batches WHERE schedule_id IN (SELECT id FROM c_schedules);
    CREATE TEMP TABLE c_accounts(id TEXT PRIMARY KEY NOT NULL) STRICT;
    INSERT INTO c_accounts SELECT a.id FROM main.accounts a WHERE ${localAccount}
      AND NOT EXISTS (SELECT 1 FROM main.targets t WHERE t.account_id=a.id AND NOT EXISTS(SELECT 1 FROM c_schedules c WHERE c.id=t.schedule_id))
      AND NOT EXISTS (SELECT 1 FROM main.runs r WHERE r.account_id=a.id AND NOT EXISTS(SELECT 1 FROM c_runs c WHERE c.id=r.id))
      AND NOT EXISTS (SELECT 1 FROM main.operator_imports i WHERE i.account_label=a.label COLLATE NOCASE)
      ${version >= 3 ? "AND NOT EXISTS (SELECT 1 FROM main.dot_jobs j WHERE j.account_label=a.label COLLATE NOCASE)" : ""};
  `);
}
const count = (db, table, where = "") =>
  Number(db.prepare(`SELECT count(*) n FROM ${table} ${where}`).get().n);
const filters = [
  ...children.map((k) => [k, "WHERE run_id IN (SELECT id FROM c_runs)"]),
  ["runs", "WHERE id IN (SELECT id FROM c_runs)"],
  [
    "batches",
    "WHERE id IN (SELECT id FROM c_batches) AND NOT EXISTS(SELECT 1 FROM main.runs r WHERE r.batch_id=batches.id AND NOT EXISTS(SELECT 1 FROM c_runs c WHERE c.id=r.id))",
  ],
  ["targets", "WHERE schedule_id IN (SELECT id FROM c_schedules)"],
  ["schedules", "WHERE id IN (SELECT id FROM c_schedules)"],
  ["accounts", "WHERE id IN (SELECT id FROM c_accounts)"],
];
async function realDataFile(dataDir) {
  ensure(
    typeof dataDir === "string" && isAbsolute(dataDir),
    "--data-dir ile mutlak ve mevcut veri dizinini belirtin.",
  );
  ensure(
    (await lstat(dataDir)).isDirectory(),
    "Veri dizini normal dizin olmalı.",
  );
  const filename = join(await realpath(dataDir), databaseName);
  const h = await regular(filename);
  try {
    ensure(
      (await h.stat()).nlink === 1,
      "Veritabanında sabit bağ var; işlem durdu.",
    );
  } finally {
    await h.close();
  }
  // SQLite may open sidecars; reject symlinks/nonregular files and hard links.
  for (const ext of ["-journal", "-wal", "-shm"]) {
    try {
      const s = await lstat(filename + ext);
      ensure(
        s.isFile() && !s.isSymbolicLink() && s.nlink === 1,
        "Güvenilmeyen SQLite yardımcı dosyası.",
      );
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return filename;
}
export async function removeFixture({ dataDir, apply = false }) {
  ensure(typeof apply === "boolean", "--apply değeri geçersiz.");
  const filename = await realDataFile(dataDir);
  const db = new DatabaseSync(filename, {
    readOnly: !apply,
    enableForeignKeyConstraints: true,
    allowExtension: false,
  });
  let inTransaction = false;
  try {
    db.exec(
      "PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA cell_size_check=ON; PRAGMA busy_timeout=2500; PRAGMA temp_store=MEMORY;",
    );
    db.function("is_fixture_url", { deterministic: true }, isFixtureUrl);
    db.exec(apply ? "BEGIN IMMEDIATE" : "BEGIN");
    inTransaction = true;
    const version = assertSchema(db);
    const protectedTables =
      version >= 3
        ? [
            ...baseProtectedTables,
            "dot_jobs",
            ...(version >= 4 ? ["dot_mail_submissions"] : []),
            ...(version >= 5 ? ["gmail_self_claims"] : []),
          ]
        : baseProtectedTables;
    ensure(
      db.prepare("PRAGMA integrity_check(1)").get().integrity_check === "ok" &&
        !db.prepare("PRAGMA foreign_key_check").get(),
      "Veritabanı bütünlük kontrolünden geçmedi.",
    );
    if (apply)
      ensure(
        !db
          .prepare(
            "SELECT 1 FROM runs WHERE lease_until IS NOT NULL AND (julianday(lease_until) IS NULL OR julianday(lease_until)>julianday('now')) LIMIT 1",
          )
          .get(),
        "Etkin veya belirsiz işçi kilidi var; çalışanları güvenli biçimde durdurun, sonra tekrar deneyin.",
      );
    selectCandidates(db, version);
    const selected = Object.fromEntries(
      filters.map(([k, f]) => [k, count(db, "main." + k, f)]),
    );
    const protectedCounts = Object.fromEntries(
      protectedTables.map((k) => [k, count(db, "main." + k)]),
    );
    const keptUnprovenFixtureRuns = count(
      db,
      "main.runs",
      "WHERE (source='fixture' OR platform='fixture') AND NOT EXISTS (SELECT 1 FROM c_runs c WHERE c.id=runs.id)",
    );
    if (apply) {
      for (const [k, f] of filters) {
        const changes = db.prepare(`DELETE FROM main.${k} ${f}`).run().changes;
        ensure(
          Number(changes) === selected[k],
          "Beklenen kayıt sayısı değişti; işlem geri alındı.",
        );
      }
      ensure(
        protectedTables.every(
          (k) => count(db, "main." + k) === protectedCounts[k],
        ) && !db.prepare("PRAGMA foreign_key_check").get(),
        "Korunan kayıt/ilişki doğrulaması başarısız; tüm işlem geri alındı.",
      );
    }
    db.exec(apply ? "COMMIT" : "ROLLBACK");
    inTransaction = false;
    return {
      mode: apply ? "applied" : "dry_run",
      selected,
      untouched: protectedCounts,
      keptUnprovenFixtureRuns,
    };
  } finally {
    try {
      if (inTransaction) db.exec("ROLLBACK");
    } finally {
      db.close();
    }
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const v = parse(process.argv.slice(2), {
      "data-dir": { type: "string" },
      apply: { type: "boolean" },
      help: { type: "boolean" },
    });
    if (v.help) console.log(help);
    else
      console.log(
        JSON.stringify(
          await removeFixture({
            dataDir: v["data-dir"],
            apply: v.apply ?? false,
          }),
          null,
          2,
        ),
      );
  } catch (e) {
    reportError(e);
  }
}
