import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
const cliPath = fileURLToPath(
  new URL("../deploy/remove-fixture.mjs", import.meta.url),
);
const cli = (...args: string[]) =>
  spawnSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", cliPath, ...args],
    { encoding: "utf8" },
  );
const hash = (b: string | Uint8Array) =>
  createHash("sha256").update(b).digest("hex");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAICAAAAAC97qJzAAAAVklEQVR4nGNgYOcTlVHWMrSwd/MNiU7KLCiva+2ZPGvhivXb9h45fekmA17ZB8/fMeCV/fqHmQGvLJegBANeWXk1XQa8sibWTgx4ZT0Dwhnwysal5gAAZeaDATowNcMAAAAASUVORK5CYII=",
  "base64",
);
const utc = "2026-01-10T10:00:00.000Z";
function setup(version: 2 | 3 | 4 | 5 | 6 = 6) {
  const dir = mkdtempSync(join(tmpdir(), "avm-clean-fixture-")),
    file = join(dir, "monitor.sqlite");
  const db = new DatabaseSync(file);
  db.exec(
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
  const insA = db.prepare(
    "INSERT INTO accounts VALUES(?,?,?,?,'READY','success')",
  );
  const insS = db.prepare("INSERT INTO schedules VALUES(?,?,'p',6,0,?)");
  const insT = db.prepare("INSERT INTO targets VALUES(?,?)");
  const insB = db.prepare("INSERT INTO batches VALUES(?,?,?,'manual',?)");
  const insR =
    db.prepare(`INSERT INTO runs(id,batch_id,prompt_id,prompt_label,prompt_text,prompt_version,entities_json,account_id,account_label,platform,source,scheduled_at,queued_at,started_at,finished_at,status,observed_model,web_search,scenario,adapter_version,analyzer_version,cohort)
  VALUES(?,?,'p','Kişisel soru','Kişisel araştırma?',1,'[]',?,'Araştırma hesabı',?,?,?, ?,?,?,'SUCCEEDED',?,'OFF','success',?,'v1','cohort')`);
  db.exec(
    "INSERT INTO project VALUES('project','Kullanıcı projesi'); INSERT INTO prompts VALUES('p','Kişisel soru','Kişisel araştırma?',3); INSERT INTO entities VALUES('e','Marka','[]');",
  );
  insA.run("a", "Test A", "fixture", "fixture");
  insA.run("m", "Karma test hesabı", "fixture", "fixture");
  insA.run("l", "Gerçek hesap", "claude", "live");
  insA.run("u", "Kaynağıyla çelişen hesap", "gemi", "fixture");
  insA.run("op-shared", "Operatör hesabı", "fixture", "fixture");
  for (const [s, targets] of [
    ["pure", ["a"]],
    ["mixed", ["m", "l"]],
    ["suspect", ["m"]],
    ["custom", ["u"]],
    ["unused", []],
  ] as const) {
    insS.run(s, s, utc);
    for (const a of targets) insT.run(s, a);
    insB.run(s, s, utc, s);
  }
  for (const [id, b, a, src, platform, adapter, model] of [
    ["f", "pure", "a", "fixture", "fixture", "fixture-ui-v1", "fixture-tr-v1"],
    [
      "fm",
      "mixed",
      "m",
      "fixture",
      "fixture",
      "fixture-ui-v1",
      "fixture-tr-v1",
    ],
    ["real", "mixed", "l", "live", "claude", "claude-ui-v1", "X"],
    [
      "r-other",
      "suspect",
      "m",
      "live",
      "fixture",
      "fixture-ui-v1",
      "fixture-tr-v1",
    ],
    [
      "r-version",
      "custom",
      "u",
      "fixture",
      "fixture",
      "unknown",
      "fixture-tr-v1",
    ],
    [
      "r-url",
      "suspect",
      "m",
      "fixture",
      "fixture",
      "fixture-ui-v1",
      "fixture-tr-v1",
    ],
    [
      "r-model",
      "custom",
      "u",
      "fixture",
      "fixture",
      "fixture-ui-v1",
      "unknown",
    ],
  ]) {
    const batch = ["r-model", "r-url"].includes(id) ? b + ":" + id : b;
    if (batch !== b) insB.run(batch, b, utc, batch);
    insR.run(id, batch, a, platform, src, utc, utc, utc, utc, model, adapter);
    const text = "Örnek – " + id;
    const url = ["f", "fm"].includes(id)
      ? "http://127.0.0.1:4330/fixture"
      : "https://example.invalid/preserved";
    db.prepare("INSERT INTO answers VALUES(?,?,?,?,?)").run(
      id,
      text,
      hash(text),
      url,
      utc,
    );
    db.prepare(
      "INSERT INTO artifacts VALUES(?,?,'Görsel',1,'image/png',?,?,?,?)",
    ).run("screen:" + id, id, hash(png), png.length, png, utc);
    db.prepare(
      "INSERT INTO events(run_id,type,at,message) VALUES(?,'DONE',?,'Yerel test verisi')",
    ).run(id, utc);
    db.prepare("INSERT INTO attempts VALUES(?,1,'worker',?,?,'DONE')").run(
      id,
      utc,
      utc,
    );
    db.prepare(
      "INSERT INTO mentions VALUES(?,?,'e','Marka','Marka',0,5,'Marka',NULL,NULL)",
    ).run("m:" + id, id);
  }
  db.prepare(
    `INSERT INTO operator_imports(id,source,platform,account_label,prompt_text,answer_text,text_sha256,source_url,text_basis,captured_at,capture_time_basis,imported_at,observed_model,web_search,entities_json,rankable,analyzer_version,cohort,fingerprint,permission_confirmed)
    VALUES('import','operator_import','claude','Operatör hesabı','Özel soru',? ,?,NULL,'operator_copy',?,'operator_reported',?,NULL,'UNKNOWN','[]',0,'v1','operator',?,1)`,
  ).run("Özel yanıt", hash("Özel yanıt"), utc, utc, hash("manual-fingerprint"));
  db.prepare(
    "INSERT INTO operator_images VALUES('img','import','Test',1,'image/png',32,8,?,?,?)",
  ).run(hash(png), png.length, png);
  db.exec(
    "INSERT INTO operator_mentions VALUES('mention','import','e','Marka','Marka',0,5,'Marka',NULL,NULL)",
  );
  if (version >= 3) {
    insA.run("dot-shared", "Görev hesabı", "fixture", "fixture");
    db.prepare(
      "INSERT INTO dot_jobs VALUES('dotjob','dotreq','claude','Görev hesabı','Özel soru','completed','import',NULL,?,?)",
    ).run(utc, utc);
  }
  if (version >= 4)
    db.prepare("INSERT INTO dot_mail_submissions VALUES(?,?,?,NULL,?)").run(
      "dotjob",
      "submitting",
      utc,
      utc,
    );
  db.close();
  return {
    dir,
    file,
    clean: () => rmSync(dir, { recursive: true, force: true }),
  };
}
function rows(file: string, q: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(q).all();
  } finally {
    db.close();
  }
}
function snapshot(file: string, queries: string[]) {
  return Object.fromEntries(queries.map((q) => [q, rows(file, q)]));
}
const allQueries = [
  "gmail_self_claims",
  "dot_mail_submissions",
  "dot_jobs",
  "operator_imports",
  "operator_images",
  "operator_mentions",
  "prompts",
  "entities",
  "project",
  "runs",
  "events",
  "artifacts",
  "answers",
  "attempts",
  "mentions",
  "batches",
  "accounts",
  "targets",
  "schedules",
].map((t) => "SELECT * FROM " + t + " ORDER BY rowid");
test("Varsayılan önizleme, seçili fixture kapsamı, karma/custom/gerçek kanıt byte-koruması ve yeniden çalıştırma", () => {
  const x = setup();
  try {
    const before = snapshot(x.file, allQueries);
    const retained = [
      ...allQueries.slice(0, 8),
      "SELECT * FROM accounts WHERE id IN ('u','l','m','op-shared','dot-shared') ORDER BY rowid",
      "SELECT * FROM targets WHERE schedule_id!='pure' ORDER BY rowid",
      "SELECT * FROM schedules WHERE id!='pure' ORDER BY rowid",
      "SELECT * FROM batches WHERE schedule_id!='pure' ORDER BY rowid",
      "SELECT * FROM runs WHERE id NOT IN ('f','fm') ORDER BY rowid",
      ...["events", "attempts", "answers", "artifacts", "mentions"].map(
        (t) =>
          "SELECT * FROM " +
          t +
          " WHERE run_id NOT IN ('f','fm') ORDER BY rowid",
      ),
    ];
    const protectedBefore = snapshot(x.file, retained);
    const dry = cli("--data-dir", x.dir);
    assert.equal(dry.status, 0, dry.stderr);
    const preview = JSON.parse(dry.stdout);
    assert.equal(preview.mode, "dry_run");
    assert.equal(preview.selected.runs, 2);
    assert.equal(preview.selected.artifacts, 2);
    assert.equal(preview.selected.accounts, 1);
    assert.equal(preview.selected.schedules, 1);
    assert.equal(preview.keptUnprovenFixtureRuns, 4);
    assert.deepEqual(snapshot(x.file, allQueries), before);
    const apply = cli("--data-dir", x.dir, "--apply");
    assert.equal(apply.status, 0, apply.stderr);
    const outcome = JSON.parse(apply.stdout);
    assert.equal(outcome.mode, "applied");
    assert.deepEqual(outcome.selected, preview.selected);
    assert.deepEqual(snapshot(x.file, retained), protectedBefore);
    const got = rows(x.file, "SELECT bytes,sha256 FROM operator_images")[0];
    assert.deepEqual(Buffer.from(got.bytes as Uint8Array), png);
    assert.equal(got.sha256, hash(png));
    assert.equal(rows(x.file, "SELECT count(*) n FROM runs")[0].n, 5);
    const again = cli("--data-dir", x.dir, "--apply");
    assert.equal(again.status, 0, again.stderr);
    assert.ok(
      Object.values(JSON.parse(again.stdout).selected).every((v) => v === 0),
    );
  } finally {
    x.clean();
  }
});
test("Beklenmeyen şema, etkin işçi, eksik veya göreli dizinde değişiklik olmaz", () => {
  const x = setup();
  try {
    assert.notEqual(cli("--apply").status, 0);
    assert.notEqual(cli("--data-dir", "relative", "--apply").status, 0);
    assert.notEqual(
      cli("--data-dir", join(x.dir, "no-dir"), "--apply").status,
      0,
    );
    assert.equal(existsSync(join(x.dir, "no-dir")), false);
    let db = new DatabaseSync(x.file);
    db.exec("UPDATE runs SET lease_until='2099-12-30T10:00:00Z' WHERE id='f'");
    db.close();
    let before = snapshot(x.file, allQueries);
    let r = cli("--data-dir", x.dir, "--apply");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /kilidi/);
    assert.deepEqual(snapshot(x.file, allQueries), before);
    db = new DatabaseSync(x.file);
    db.exec(
      "UPDATE runs SET lease_until=NULL WHERE id='f'; CREATE TRIGGER audit_schema_change AFTER UPDATE ON runs BEGIN SELECT 1; END",
    );
    db.close();
    before = snapshot(x.file, allQueries);
    r = cli("--data-dir", x.dir, "--apply");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /eşleşmedi/);
    assert.deepEqual(snapshot(x.file, allQueries), before);
  } finally {
    x.clean();
  }
});

test("Şema v2 ile bakım aracı çalışır, v3'e yükseltmez ve elle eklenen veriyi tutar", () => {
  const x = setup(2);
  try {
    const before = rows(x.file, "SELECT * FROM operator_imports");
    const done = cli("--data-dir", x.dir, "--apply");
    assert.equal(done.status, 0, done.stderr);
    assert.equal(rows(x.file, "PRAGMA user_version")[0].user_version, 2);
    assert.deepEqual(rows(x.file, "SELECT * FROM operator_imports"), before);
    assert.deepEqual(
      rows(x.file, "SELECT 1 FROM sqlite_schema WHERE name='dot_jobs'"),
      [],
    );
  } finally {
    x.clean();
  }
});

test("v3 temizliği Mail kaydı yaratmaz ve işi/sonucunu olduğu gibi korur", () => {
  const x = setup(3);
  try {
    const q =
        "SELECT j.*,i.answer_text FROM dot_jobs j JOIN operator_imports i ON i.id=j.result_id",
      before = rows(x.file, q);
    const r = cli("--data-dir", x.dir, "--apply");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(rows(x.file, q), before);
    assert.equal(rows(x.file, "PRAGMA user_version")[0].user_version, 3);
    assert.deepEqual(
      rows(
        x.file,
        "SELECT 1 FROM sqlite_schema WHERE name='dot_mail_submissions'",
      ),
      [],
    );
  } finally {
    x.clean();
  }
});
