import test from "node:test";
import { gunzipSync } from "node:zlib";
import jpeg from "jpeg-js";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  readdirSync,
  copyFileSync,
  lstatSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../server/store.ts";
import { sha } from "../server/config-store.ts";
const root = fileURLToPath(new URL("../", import.meta.url));
const cli = (file: "backup" | "restore", args: string[]) =>
  spawnSync(
    process.execPath,
    [
      "--disable-warning=ExperimentalWarning",
      join(root, "deploy", file + ".mjs"),
      ...args,
    ],
    { encoding: "utf8", cwd: root },
  );
function sample() {
  const dir = mkdtempSync(join(tmpdir(), "avm-backup-")),
    data = join(dir, "active");
  mkdirSync(data, { mode: 0o700 });
  const s = new Store(join(data, "monitor.sqlite"), { fixtures: true });
  s.manual("s-default", "roundtrip");
  const run = s.claim("test")!;
  s.stage(run.id, "WAITING_RESPONSE");
  s.stage(run.id, "CAPTURING");
  const text = "1. ExampleBrand — sadece yerel test.",
    image = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAACAAAAAICAAAAAC97qJzAAAAVklEQVR4nGNgYOcTlVHWMrSwd/MNiU7KLCiva+2ZPGvhivXb9h45fekmA17ZB8/fMeCV/fqHmQGvLJegBANeWXk1XQa8sibWTgx4ZT0Dwhnwysal5gAAZeaDATowNcMAAAAASUVORK5CYII=",
      "base64",
    );
  s.success(run.id, {
    text,
    observedModel: "fixture-tr-v1",
    webSearch: "OFF",
    url: "http://127.0.0.1:4317/fixture",
    screenshots: [{ label: "Test kanıtı", bytes: image }],
  });
  return {
    dir,
    data,
    s,
    text,
    image,
    id: run.id,
    backup: join(dir, "snapshot"),
    restored: join(dir, "restored"),
  };
}
test("Online WAL snapshot → boş dizine geri yükleme; yanıt, ekran görüntüsü ve envanter korunur", () => {
  const x = sample();
  try {
    const b = cli("backup", ["--data-dir", x.data, "--output", x.backup]);
    assert.equal(b.status, 0, b.stderr);
    assert.equal(x.s.detail(x.id).run.status, "SUCCEEDED");
    const again = cli("backup", ["--data-dir", x.data, "--output", x.backup]);
    assert.notEqual(again.status, 0);
    assert.deepEqual(readdirSync(x.backup).sort(), [
      "artifacts.ndjson",
      "manifest.json",
      "monitor.sqlite",
    ]);
    const m = JSON.parse(readFileSync(join(x.backup, "manifest.json"), "utf8"));
    assert.equal(m.artifactCount, 1);
    assert.equal(m.runCount, 1);
    assert.equal(m.answerCount, 1);
    const sidecar = readFileSync(join(x.backup, "artifacts.ndjson"), "utf8");
    assert.ok(!sidecar.includes(x.text));
    assert.ok(!sidecar.includes(x.id));
    assert.ok(!sidecar.includes("Test kanıtı"));
    assert.equal(JSON.parse(sidecar).sha256, sha(x.image));
    assert.equal(
      cli("restore", ["--from", x.backup, "--to", x.restored]).status,
      1,
    );
    assert.equal(existsSync(x.restored), false);
    const r = cli("restore", [
      "--from",
      x.backup,
      "--to",
      x.restored,
      "--offline",
    ]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      lstatSync(join(x.restored, "monitor.sqlite")).mode & 0o777,
      0o600,
    );
    const restored = new Store(join(x.restored, "monitor.sqlite"), {
      fixtures: true,
    });
    try {
      assert.equal(restored.detail(x.id).answer?.text, x.text);
      assert.deepEqual(
        Buffer.from(
          restored.one("SELECT bytes FROM artifacts WHERE run_id=?", x.id)!
            .bytes,
        ),
        x.image,
      );
    } finally {
      restored.close();
    }
    assert.notEqual(
      cli("restore", ["--from", x.backup, "--to", x.restored, "--offline"])
        .status,
      0,
    );
  } finally {
    x.s.close();
    rmSync(x.dir, { recursive: true, force: true });
  }
});
test("Değiştirilmiş dosya, çelişkili envanter ve uygulama dışı şema geri yüklenmez", () => {
  const x = sample();
  try {
    assert.equal(
      cli("backup", ["--data-dir", x.data, "--output", x.backup]).status,
      0,
    );
    const manifestPath = join(x.backup, "manifest.json"),
      indexPath = join(x.backup, "artifacts.ndjson"),
      db = join(x.backup, "monitor.sqlite");
    const m = JSON.parse(readFileSync(manifestPath, "utf8")),
      index = readFileSync(indexPath);
    const run = () =>
      cli("restore", ["--from", x.backup, "--to", x.restored, "--offline"]);
    writeFileSync(indexPath, "changed");
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(x.restored), false);
    writeFileSync(indexPath, index);
    writeFileSync(
      manifestPath,
      JSON.stringify({ ...m, runCount: m.runCount + 1 }),
    );
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(x.restored), false);
    writeFileSync(
      manifestPath,
      JSON.stringify({
        ...m,
        database: { ...m.database, sha256: "0".repeat(64) },
      }),
    );
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(x.restored), false);
    const copy = join(x.dir, "variant.sqlite");
    copyFileSync(db, copy);
    const changed = new DatabaseSync(copy);
    changed.exec("CREATE TABLE extra_info(note TEXT)");
    changed.close();
    const bytes = readFileSync(copy);
    writeFileSync(db, bytes);
    writeFileSync(
      manifestPath,
      JSON.stringify({
        ...m,
        database: { bytes: bytes.length, sha256: sha(bytes) },
      }),
    );
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(x.restored), false);
  } finally {
    x.s.close();
    rmSync(x.dir, { recursive: true, force: true });
  }
});

// A real v0.2 release snapshot generated by the original backup code (not recreated by v0.3).
// Contains one synthetic fixture run; generic brands and manifest regenerated for distribution. No user data, provider credentials or platform responses.
const legacyGolden = {
  "monitor.sqlite": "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",
  "manifest.json": "H4sIAAAAAAAC/22QzU4DMQyE732Kas8sSpxf9wY8Apy4OY4jVqK7Yjctqqq+O+lWgIQ4+tN4xuPzZrvtyjTvqXa7bUdDfxyWIQ3vQz31+2kc6jT3y0cbpT/q7u4q51moSn5YN0CB7zX0YF503Cm/U3hvNb7epJkqJVqkKc9tbmR5I3D+umklIpMwaEQwThGaQjo50dq6iMmjRceWsgEmYqdyZtXcjAoi5GFNaI7pVGVphto5b2NjlzV64TfZ0/NPnA8cFUJxloMCY6KLhErZ3NKLCEgBQEFQ2uZockzRcU4moYmFfJBbofkwPk2H8Vpdr4DG5VPmP2yuQyGu/9PH73utWfkwHmVsbz793oreRfYKguEMGjhRzEABUsgFCbxKJZj2heRt0BatE+AQODgJoYA23eay+QIhVKTh2gEAAA==",
  "artifacts.ndjson": "H4sIAAAAAAAC/yXOO2oEMAwE0D7HcL2FbH0s7zFyA0mWSJqF7KcIIXePIYVgYOCNfprdn59l8XzPatdGLMK7I6lt7zEVym1scqoS18TY1hM6cHTGtcJIKq1KhRg826XdX7d/axdhlGB2scyB5qUAy1VwwZpKfQdu3DqBrJjPzS22GA8lg4/1yK9X3iLbtV+afz/zcRLhKT5ssJyRQa5uuR0mhJR17a7ssMaUqbmNQ1MHJ1rM9EP38+6MiUsJO7Tftz/I/2enBAEAAA=="
};
test("Orijinal v0.2 yedeği v1 olarak kurulur; uygulama açılınca veri kaybetmeden v6 olur", () => {
  const temp = mkdtempSync(join(tmpdir(), "avm-legacy-restore-")),
    src = join(temp, "archive"),
    dst = join(temp, "restored");
  try {
    mkdirSync(src);
    for (const [f, body] of Object.entries(legacyGolden))
      writeFileSync(join(src, f), gunzipSync(Buffer.from(body, "base64")));
    const res = cli("restore", ["--from", src, "--to", dst, "--offline"]);
    assert.equal(res.status, 0, res.stderr);
    const dbPath = join(dst, "monitor.sqlite"),
      old = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.equal(old.prepare("PRAGMA user_version").get()?.user_version, 1);
      assert.equal(old.prepare("SELECT count(*) n FROM runs").get()?.n, 1);
    } finally {
      old.close();
    }
    const upgraded = new Store(dbPath);
    try {
      assert.equal(upgraded.one("PRAGMA user_version")?.user_version, 6);
      assert.equal(
        upgraded.one("SELECT text FROM answers")?.text,
        "1. ExampleBrand – v0.2 test",
      );
      assert.equal(upgraded.one("SELECT count(*) n FROM artifacts")?.n, 1);
      assert.equal(
        upgraded.one("SELECT count(*) n FROM operator_imports")?.n,
        0,
      );
    } finally {
      upgraded.close();
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

// Synthetic historical v2 schema data; distribution archive regenerated from the historical-schema DB.
const v2Golden = {
  "monitor.sqlite": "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",
  "manifest.json": "H4sIAAAAAAAC/21Qu24cMQzs7ysOW3sDiaJe18WpUidIkY6iKFiAb9fRyhccDP97dGs4DyAlhzOcGb4cjseprO1MfTodJ6rzpW411cfar/N5XWpf27z9GKPMF5jubnRuQl3yx10BCtysYQbzVYeTsierP4Rgv79RM3VKtMlgvox5INsDgXU3pWOviJQXH3Ii4yBwsFB8CTZhtop84ZwhEGEOJangBydFLlEwFuTdYVxM1y7bOKijcyoM7HW33vhBzvRN2lbXZaxhR9cnaTQ6fT4/ra1/Wp+XWwv9l+LL74CClhGdMuwFCnpTQmRgUyKIU1jIYWJkRRb1CJZMSZxdJAYIiTK+vaA9L+82agdo2X5K+9eaWq+FuP8fvX9viGbH63KRZZS4/slqBXUgEIk+FC5khEVcGvl0yGKMZJ3HpJETS7asMIXbv1I2pCCm6fB6+AVuCeW4DAIAAA==",
  "artifacts.ndjson": "H4sIAAAAAAAC/yWPO27EMAxE+xxD9QKhRImS9xh7gYCUyI0Lf6K1iyDI3SMj3QAPMw/z47gfs3E9Hmru7qhJtiDJ0EohmBLXDCUFzBQrIvuqlAlYwpQFjACjVW0a2RsEju7m+rn+bzUejWoaJQ1CECFkMj95MsnNt4jomRI3QmiKLQeipoTGhLEKj62Xfp26VnV3f3PyfehrpIgDfHJINCQhShHWJpChkrEvXkoSmIYrF22catESkuJ4ooIxeWXLNeNUInq4JNvZL4Xbdu18bP1jXvatHwMt83KBeeGnvu/r0/2+/QEWQuKfMgEAAA=="
};

test("Orijinal v0.3 operatör yedeği v2 döner; uygulamada kayıpsız v6 olur", () => {
  const temp = mkdtempSync(join(tmpdir(), "avm-v2-restore-")),
    src = join(temp, "old"),
    dst = join(temp, "restored");
  try {
    mkdirSync(src);
    for (const [name, compressed] of Object.entries(v2Golden))
      writeFileSync(
        join(src, name),
        gunzipSync(Buffer.from(compressed, "base64")),
      );
    const restored = cli("restore", ["--from", src, "--to", dst, "--offline"]);
    assert.equal(restored.status, 0, restored.stderr);
    const file = join(dst, "monitor.sqlite"),
      old = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(old.prepare("PRAGMA user_version").get()?.user_version, 2);
      assert.equal(
        old.prepare("SELECT 1 FROM sqlite_schema WHERE name='dot_jobs'").get(),
        undefined,
      );
    } finally {
      old.close();
    }
    const migrated = new Store(file);
    try {
      assert.equal(migrated.one("PRAGMA user_version")?.user_version, 6);
      assert.equal(migrated.one("SELECT count(*) n FROM dot_jobs")?.n, 0);
      assert.equal(
        migrated.one(
          "SELECT answer_text FROM operator_imports WHERE id='v2-import'",
        )?.answer_text,
        "Sentetik v0.3 yanıtı",
      );
      const image = migrated.one(
        "SELECT bytes,sha256 FROM operator_images WHERE import_id='v2-import'",
      )!;
      assert.equal(sha(image.bytes), image.sha256);
    } finally {
      migrated.close();
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
// Synthetic historical v3 schema with a sent_by_user job, distribution archive regenerated. No mailbox was contacted.
const v3Golden = {
  "monitor.sqlite": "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",
  "manifest.json": "H4sIAAAAAAAC/22QO29bMQyFd/8K4865hURRL29tpnRN0KEbJVGIgPgq0VVcGEH+e2W7jyTIyI+H5Dl82Wy3U65tT33abScq86GsJZSH0o/zvi6l1zavT6Pk+aCmq5M8NqbO6et5AgSYWcIM6k66ndA7Lb948D8v0kSdAq08lC+jHmS9J9DmNInWseIsSQgjklCMNhmR0bLLkYKwSUQFKFyUAQVEExNrZzkHn1SOfL4wNoZj53UsBJDS4WCv59NrvOc9/eC2lrqMtjrT+siNRqab/WNt/bo+L6cU4mK29u81/GXyzZbbf6aBI2trrc7OZPZO6wDBCuP98B+McghaAWWRTOKokB25jBhUGmEB0uUt7Xl5f5qW9Re3D6z1kin2z+m3P6kvtCwHXkas43+nrIKIiODHN2WU6CmHjNF5b8YHAcESo2Q06INXGAm99l4G6zSEkWvavG5+Ay0NUh0eAgAA",
  "artifacts.ndjson": "H4sIAAAAAAAC/wMAAAAAAAAAAAA="
};

test("Orijinal v0.4 v3 yedeğinin gönderim beyanı Mail teslim/başvuru kaydı yaratmaz", () => {
  const dir = mkdtempSync(join(tmpdir(), "avm-v3-restore-")),
    src = join(dir, "snapshot"),
    dst = join(dir, "restore");
  try {
    mkdirSync(src);
    for (const [name, z] of Object.entries(v3Golden))
      writeFileSync(join(src, name), gunzipSync(Buffer.from(z, "base64")));
    const res = cli("restore", ["--from", src, "--to", dst, "--offline"]);
    assert.equal(res.status, 0, res.stderr);
    const file = join(dst, "monitor.sqlite"),
      db = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 3);
      assert.equal(
        db
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE name='dot_mail_submissions'",
          )
          .get(),
        undefined,
      );
    } finally {
      db.close();
    }
    const s = new Store(file);
    try {
      assert.equal(s.one("PRAGMA user_version")?.user_version, 6);
      assert.equal(
        s.one("SELECT status FROM dot_jobs WHERE id='v3-before-mail'")?.status,
        "sent_by_user",
      );
      assert.equal(s.one("SELECT count(*) n FROM dot_mail_submissions")?.n, 0);
    } finally {
      s.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("v4 Mail rezervasyonları ile Dot istekleri, operatör yanıtı ile ham PNG/JPEG kanıtları, zaman/kaynak bağlamı ve ayrıca otomatik koşu kayıpsız döner", () => {
  const x = sample();
  try {
    // Populate the persisted storage contract directly: backup must handle both source tables
    // even without web/UI access, a known platform session, or a running worker.
    const question = "  Sağlayıcılar?  ",
      answer = "1. ExampleBrand\r\n2. Infoset",
      when = "2026-12-20T09:00:00.000Z",
      importId = "manual-case-qa";
    const jpg = jpeg.encode(
      { width: 32, height: 8, data: Buffer.alloc(32 * 8 * 4, 255) },
      82,
    ).data;
    x.s.exec(
      "INSERT INTO operator_imports (id,source,platform,account_label,prompt_text,answer_text,text_sha256,source_url,text_basis,captured_at,capture_time_basis,imported_at,observed_model,web_search,entities_json,rankable,analyzer_version,cohort,fingerprint,permission_confirmed) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      importId,
      "operator_import",
      "claude",
      "Özel konfigürasyon",
      question,
      answer,
      sha(answer),
      null,
      "operator_copy",
      when,
      "operator_reported",
      when,
      null,
      "UNKNOWN",
      "[]",
      1,
      "manual-test",
      "manual-only",
      sha(answer + when),
      1,
    );
    for (const [i, [mime, b]] of (
      [
        ["image/png", x.image],
        ["image/jpeg", Buffer.from(jpg)],
      ] as const
    ).entries()) {
      x.s.exec(
        "INSERT INTO operator_images (id,import_id,label,seq,mime,width,height,sha256,byte_size,bytes) VALUES(?,?,?,?,?,?,?,?,?,?)",
        "screen-" + i,
        importId,
        "Özel içe aktarım",
        i + 1,
        mime,
        32,
        8,
        sha(b),
        b.length,
        b,
      );
    }

    const jobInsert =
      "INSERT INTO dot_jobs(id,request_key,platform,account_label,prompt_text,status,result_id,blocked_reason,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)";
    for (const [id, status, result, reason] of [
      ["a", "pending", null, null],
      ["b", "sent_by_user", null, null],
      ["c", "completed", importId, null],
      ["d", "blocked", null, "Sentetik neden"],
    ] as const)
      x.s.exec(
        jobInsert,
        id,
        "synthetic-key-" + id,
        "claude",
        "Özel konfigürasyon",
        question,
        status,
        result,
        reason,
        when,
        when,
      );
    const mailInsert =
      "INSERT INTO dot_mail_submissions(job_id,status,updated_at,failure_code,created_at) VALUES(?,?,?,?,?)";
    const mailUpdate =
      "UPDATE dot_mail_submissions SET status=?,updated_at=?,failure_code=? WHERE job_id=?";
    for (const id of ["a", "b", "c", "d"])
      x.s.exec(mailInsert, id, "submitting", when, null, when);
    x.s.exec(mailUpdate, "submitted", when, null, "b");
    x.s.exec(mailUpdate, "unsent", when, "CONFIG_INVALID", "c");
    x.s.exec(mailUpdate, "uncertain", when, "INTERRUPTED", "d");
    assert.throws(() => x.s.exec(mailUpdate, "submitting", when, null, "b")); // a final state cannot requeue
    assert.throws(() =>
      x.s.exec("DELETE FROM dot_mail_submissions WHERE job_id='d'"),
    );
    assert.throws(() =>
      x.s.exec(
        mailInsert.replace("INSERT INTO", "INSERT OR REPLACE INTO"),
        "d",
        "submitting",
        when,
        null,
        when,
      ),
    );
    assert.throws(() =>
      x.s.exec(mailInsert, "bad-key", "submitting", when, null, when),
    );
    assert.throws(() => x.s.exec(mailUpdate, "submitted", when, "BAD", "a"));
    for (const code of [
      "private@example.invalid",
      "not allowed",
      "OK\u0000hidden",
      "x".repeat(65),
    ])
      assert.throws(() => x.s.exec(mailUpdate, "unsent", when, code, "a"));
    const mailsBefore = x.s.all(
      "SELECT * FROM dot_mail_submissions ORDER BY job_id",
    );
    const jobsBefore = x.s.all("SELECT * FROM dot_jobs ORDER BY id");
    const invalid = (
      status: string,
      result: string | null,
      reason: string | null,
    ) =>
      x.s.exec(
        jobInsert,
        "bad",
        "bad-key",
        "claude",
        "QA",
        question,
        status,
        result,
        reason,
        when,
        when,
      );
    assert.throws(() => invalid("completed", null, null));
    assert.throws(() => invalid("pending", importId, null));
    assert.throws(() => invalid("blocked", null, " "));
    assert.throws(() => invalid("sent_by_user", null, "not applicable"));
    assert.throws(() => invalid("completed", "no-such-result", null));
    assert.throws(() => invalid("completed", importId, null));
    const result = cli("backup", ["--data-dir", x.data, "--output", x.backup]);
    assert.equal(result.status, 0, result.stderr);
    const m = JSON.parse(readFileSync(join(x.backup, "manifest.json"), "utf8"));
    assert.equal(m.schemaVersion, 6);
    assert.equal(m.dotMailSubmissionCount, 4);
    assert.equal(m.gmailSelfClaimCount, 0);
    assert.equal(m.dotJobCount, 4);
    assert.equal(m.runCount, 1);
    assert.equal(m.operatorImportCount, 1);
    assert.equal(m.answerCount, 2);
    assert.equal(m.artifactCount, 3);
    const inventory = readFileSync(join(x.backup, "artifacts.ndjson"), "utf8");
    for (const v of [
      question,
      answer,
      importId,
      "Özel konfigürasyon",
      "Özel içe aktarım",
    ])
      assert.ok(!inventory.includes(v));
    const entries = inventory
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
    assert.deepEqual(
      entries
        .filter((e) => e.source === "operator_import")
        .map((e) => e.mime)
        .sort(),
      ["image/jpeg", "image/png"],
    );
    const restore = cli("restore", [
      "--from",
      x.backup,
      "--to",
      x.restored,
      "--offline",
    ]);
    assert.equal(restore.status, 0, restore.stderr);
    const db = new DatabaseSync(join(x.restored, "monitor.sqlite"), {
      readOnly: true,
    });
    try {
      assert.deepEqual(
        db.prepare("SELECT * FROM dot_jobs ORDER BY id").all(),
        jobsBefore,
      );
      assert.deepEqual(
        db.prepare("SELECT * FROM dot_mail_submissions ORDER BY job_id").all(),
        mailsBefore,
      );
      const row = db
        .prepare("SELECT * FROM operator_imports WHERE id=?")
        .get(importId)!;
      assert.equal(row.source, "operator_import");
      assert.equal(row.prompt_text, question);
      assert.equal(row.answer_text, answer);
      assert.equal(row.captured_at, when);
      assert.equal(row.observed_model, null);
      assert.equal(row.web_search, "UNKNOWN");
      assert.equal(row.permission_confirmed, 1);
      assert.equal(row.text_basis, "operator_copy");
      const images = db
        .prepare(
          "SELECT mime,sha256,bytes FROM operator_images WHERE import_id=? ORDER BY seq",
        )
        .all(importId);
      assert.equal(images.length, 2);
      for (const [i, r] of images.entries()) {
        const expected = i ? jpg : x.image;
        assert.equal(r.mime, i ? "image/jpeg" : "image/png");
        assert.equal(r.sha256, sha(expected));
        assert.deepEqual(
          Buffer.from(r.bytes as Uint8Array),
          Buffer.from(expected),
        );
      }
    } finally {
      db.close();
    }
    // Tampered mail counts must disagree even if the rest of the v4 snapshot matches.
    writeFileSync(
      join(x.backup, "manifest.json"),
      JSON.stringify({ ...m, dotMailSubmissionCount: 2 }),
    );
    const other = join(x.dir, "tampered-destination");
    assert.notEqual(
      cli("restore", ["--from", x.backup, "--to", other, "--offline"]).status,
      0,
    );
    assert.equal(existsSync(other), false);
  } finally {
    x.s.close();
    rmSync(x.dir, { recursive: true, force: true });
  }
});

test("v4 yedeği v4 olarak açılır; v6 geçişi eski kayıtları korur ve tek gmail-self claim yedekten döner", () => {
  const dir=mkdtempSync(join(tmpdir(),"avm-claim-upgrade-")), data=join(dir,"old"), prior=join(dir,"v4"), restored=join(dir,"restored"), next=join(dir,"v5"), final=join(dir,"final");
  mkdirSync(data,{mode:0o700});
  const file=join(data,"monitor.sqlite"), now="2026-12-23T12:00:00.000Z";
  const db=new DatabaseSync(file);
  const ins=(d:DatabaseSync,id:string,key:string)=>d.prepare("INSERT INTO dot_jobs(id,request_key,platform,account_label,prompt_text,status,created_at,updated_at) VALUES(?,?,?,?,?,'pending',?,?)").run(id,key,"claude","test alias","test prompt",now,now);
  const mail=(d:DatabaseSync,id:string,status:string)=>d.prepare("INSERT INTO dot_mail_submissions(job_id,status,updated_at,created_at) VALUES(?,?,?,?)").run(id,status,now,now);
  try {
    db.exec(readFileSync(join(root,"server","schema-v4.sql"),"utf8"));
    ins(db,"old","avm1:old");mail(db,"old","submitted");
    const oldJob=db.prepare("SELECT * FROM dot_jobs WHERE id='old'").get(), oldMail=db.prepare("SELECT * FROM dot_mail_submissions WHERE job_id='old'").get();
    db.close();
    assert.equal(cli("backup",["--data-dir",data,"--output",prior]).status,0);
    assert.equal(JSON.parse(readFileSync(join(prior,"manifest.json"),"utf8")).schemaVersion,4);
    assert.equal(cli("restore",["--from",prior,"--to",restored,"--offline"]).status,0);
    const s=new Store(join(restored,"monitor.sqlite"));
    try{
      assert.equal(s.one("PRAGMA user_version")?.user_version,6);
      assert.deepEqual(s.one("SELECT * FROM dot_jobs WHERE id='old'"),oldJob);
      assert.deepEqual(s.one("SELECT * FROM dot_mail_submissions WHERE job_id='old'"),oldMail);
      const add=s.db.prepare("INSERT INTO gmail_self_claims(job_id,claimed_at) VALUES(?,?)");
      assert.throws(()=>add.run("old",now));
      for(const [id,status] of [["waiting","submitting"],["fail","unsent"],["uncertain","uncertain"]]){ins(s.db,id,"avmi:"+id);mail(s.db,id,status);assert.throws(()=>add.run(id,now));}
      ins(s.db,"valid","avmi:valid");mail(s.db,"valid","submitted");add.run("valid",now);
      assert.throws(()=>add.run("valid",now));
      assert.throws(()=>s.exec("INSERT OR REPLACE INTO gmail_self_claims VALUES('valid',?)",now));
      assert.throws(()=>s.exec("UPDATE gmail_self_claims SET claimed_at=? WHERE job_id='valid'",now));
      assert.throws(()=>s.exec("DELETE FROM gmail_self_claims WHERE job_id='valid'"));
      s.exec("UPDATE dot_jobs SET status='blocked',blocked_reason='done' WHERE id='valid'");
      assert.throws(()=>add.run("valid",now));
      assert.equal(cli("backup",["--data-dir",restored,"--output",next]).status,0);
      assert.equal(JSON.parse(readFileSync(join(next,"manifest.json"),"utf8")).gmailSelfClaimCount,1);
      assert.equal(cli("restore",["--from",next,"--to",final,"--offline"]).status,0);
      const r=new Store(join(final,"monitor.sqlite"));
      try {
        assert.deepEqual(r.all("SELECT * FROM gmail_self_claims"),s.all("SELECT * FROM gmail_self_claims"));
        assert.deepEqual(r.one("SELECT * FROM dot_jobs WHERE id='valid'"),s.one("SELECT * FROM dot_jobs WHERE id='valid'"));
        assert.throws(()=>r.exec("INSERT OR REPLACE INTO gmail_self_claims VALUES('valid',?)",now));
      } finally{r.close()}
    } finally{s.close()}
  } finally{rmSync(dir,{recursive:true,force:true})}
});

test("v5 claim yedeğinden v6: eski kayıtlar korunur, yeni avmn kanalı yalnız pending+submitted ile bir kez üstlenilir",()=>{
 const dir=mkdtempSync(join(tmpdir(),"avm-v5-upgrade-")),data=join(dir,"source"),archive=join(dir,"v5"),restored=join(dir,"restored");
 mkdirSync(data,{mode:0o700});
 const db=new DatabaseSync(join(data,"monitor.sqlite")),now="2026-12-23T12:00:00.000Z";
 const ins=(d:DatabaseSync,id:string,key:string)=>d.prepare("INSERT INTO dot_jobs(id,request_key,platform,account_label,prompt_text,status,created_at,updated_at) VALUES(?,?,?,?,?,'pending',?,?)").run(id,key,"claude","test","test",now,now);
 const mail=(d:DatabaseSync,id:string,status:string)=>d.prepare("INSERT INTO dot_mail_submissions(job_id,status,updated_at,created_at) VALUES(?,?,?,?)").run(id,status,now,now);
 try {
  db.exec(readFileSync(join(root,"server","schema-v5.sql"),"utf8"));
  ins(db,"old","avmi:old"); mail(db,"old","submitted");
  db.prepare("INSERT INTO gmail_self_claims VALUES(?,?)").run("old",now);
  db.exec("UPDATE dot_jobs SET status='blocked',blocked_reason='closed' WHERE id='old'");
  ins(db,"new","avmn:new");mail(db,"new","submitted");
  assert.throws(()=>db.prepare("INSERT INTO gmail_self_claims VALUES(?,?)").run("new",now));
  const oldRows=db.prepare("SELECT * FROM dot_jobs ORDER BY id").all(),oldClaims=db.prepare("SELECT * FROM gmail_self_claims").all(),oldReceipts=db.prepare("SELECT * FROM dot_mail_submissions ORDER BY job_id").all();
  db.close();
  assert.equal(cli("backup",["--data-dir",data,"--output",archive]).status,0);
  const manifest=JSON.parse(readFileSync(join(archive,"manifest.json"),"utf8"));assert.equal(manifest.schemaVersion,5);assert.equal(manifest.gmailSelfClaimCount,1);
  assert.equal(cli("restore",["--from",archive,"--to",restored,"--offline"]).status,0);
  const s=new Store(join(restored,"monitor.sqlite"));
  try{
   assert.equal(s.one("PRAGMA user_version")?.user_version,6);
   assert.deepEqual(s.all("SELECT * FROM dot_jobs ORDER BY id"),oldRows);assert.deepEqual(s.all("SELECT * FROM gmail_self_claims"),oldClaims);assert.deepEqual(s.all("SELECT * FROM dot_mail_submissions ORDER BY job_id"),oldReceipts);
   const claim=(id:string)=>s.exec("INSERT INTO gmail_self_claims VALUES(?,?)",id,now);
   assert.throws(()=>claim("old"));claim("new");assert.throws(()=>claim("new"));
   ins(s.db,"old2","avmi:old2");mail(s.db,"old2","submitted");claim("old2");
   for(const [id,status] of [["waiting","submitting"],["uncertain","uncertain"],["unsent","unsent"]]){ins(s.db,id,"avmn:"+id);mail(s.db,id,status);assert.throws(()=>claim(id));}
   ins(s.db,"closed","avmn:closed");mail(s.db,"closed","submitted");s.exec("UPDATE dot_jobs SET status='blocked',blocked_reason='closed' WHERE id='closed'");assert.throws(()=>claim("closed"));
   assert.equal(s.all("SELECT * FROM gmail_self_claims").length,3);
   assert.throws(()=>s.exec("INSERT OR REPLACE INTO gmail_self_claims VALUES('new',?)",now));assert.throws(()=>s.exec("DELETE FROM gmail_self_claims WHERE job_id='new'"));
  }finally{s.close()}
 }finally{rmSync(dir,{recursive:true,force:true})}
});
