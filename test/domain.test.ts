import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyze } from "../server/analysis.ts";
import { Store } from "../server/store.ts";
import { iso, HOUR, sha } from "../server/config-store.ts";
const list = [
  { id: "b1", name: "ExampleBrand", aliases: ["ExampleBrand Gateway"] },
  { id: "b2", name: "İnfoset", aliases: ["Infoset"] },
];
test("Ham UTF-16 aralığı, Türkçe normalizasyon, uzun alias ve kanıtlı başlık sırası", () => {
  const text =
    "🏁 Başlangıç\n## Platform\n1. **I\u0307nfoset** — ExampleBrand ile kıyas.\n2. ExampleBrand Gateway — ExampleBrandX başka.\nAyrıca ExampleBrand.";
  const out = analyze(text, list);
  assert.equal(out.rankable, true);
  assert.deepEqual(
    out.mentions.map((x) => [x.name, x.rank]),
    [
      ["İnfoset", 1],
      ["ExampleBrand", null],
      ["ExampleBrand", 2],
      ["ExampleBrand", null],
    ],
  );
  for (const m of out.mentions)
    assert.equal(text.slice(m.start, m.end), m.alias);
  assert.equal(out.mentions[2].alias, "ExampleBrand Gateway");
  assert.equal(out.mentions[2].category, "Platform");
});
test("Sorusunda marka olsa bile yanıtta olmayan marka yoktur", () => {
  assert.deepEqual(analyze("Yalnızca başka kuruluşlar.", list), {
    mentions: [],
    rankable: false,
  });
});
function setup() {
  return new Store(":memory:",{fixtures:true});
}
test("Plan yeniden taransa bile tek batch/run, kaçırılmış slot için eski ölçüm üretmez", (t) => {
  const s = setup();
  t.after(() => s.close());
  const at = Date.now();
  s.exec(
    "UPDATE schedules SET enabled=1,next_at=?,interval_hours=1",
    iso(at - HOUR),
  );
  assert.equal(s.tick(at), 2);
  assert.equal(s.tick(at), 0);
  s.exec("UPDATE schedules SET next_at=?", iso(at));
  assert.equal(s.tick(at), 1);
  assert.equal(s.all("SELECT * FROM runs").length, 2);
  assert.deepEqual(
    s.all("SELECT status FROM runs ORDER BY scheduled_at").map((x) => x.status),
    ["MISSED", "QUEUED"],
  );
});
test("Aynı hesap tek lease, aynı manuel anahtar tek iş, erişim hatası öteki hesabı durdurmaz", (t) => {
  const s = setup();
  t.after(() => s.close());
  const a = s.account({ label: "B", platform: "fixture" });
  const plan = s.schedule({
    label: "iki hesap",
    promptId: "p-default",
    accountIds: ["a-local", a.id],
    intervalHours: 1,
  });
  const x = s.manual(plan.id, "klik");
  assert.equal(s.manual(plan.id, "klik").batchId, x.batchId);
  s.manual(plan.id, "klik2");
  const r = s.claim("1")!,
    other = s.claim("2")!;
  assert.notEqual(r.accountId, other.accountId);
  assert.equal(s.claim("3"), null);
  s.fail(r.id, "CAPTCHA_REQUIRED");
  assert.equal(
    s.one("SELECT status FROM accounts WHERE id=?", r.accountId)?.status,
    "CAPTCHA_REQUIRED",
  );
  assert.equal(
    s.one("SELECT status FROM runs WHERE id=?", other.id)?.status,
    "RUNNING",
  );
  assert.equal(
    s.one("SELECT count(*) n FROM runs WHERE status='CAPTCHA_REQUIRED'")?.n,
    2,
  );
  assert.equal(s.state().metrics.valid, 0);
  assert.equal(s.state().metrics.entities[0].visibility, null);
  s.resume(r.accountId);
  assert.equal(
    s.one("SELECT status FROM accounts WHERE id=?", r.accountId)?.status,
    "READY",
  );
});
test("Kapalı canlı platform ne kayıt ne hedef oluşturabilir", (t) => {
  const s = setup();
  t.after(() => s.close());
  assert.throws(() => s.account({ label: "canlı", platform: "claude" }));
  assert.throws(() =>
    s.schedule({
      label: "canlı",
      promptId: "p-default",
      accountIds: ["locked-claude"],
      intervalHours: 1,
    }),
  );
  assert.equal(s.all("SELECT id FROM runs").length, 0);
});
test("Eksik ekran görüntüsüyle başarı kaydedilmez, lease süresi dolduğunda kör yeniden gönderim yapılmaz", (t) => {
  const s = setup();
  t.after(() => s.close());
  s.manual("s-default");
  const at = Date.now();
  const r = s.claim("one", at)!;
  s.stage(r.id, "WAITING_RESPONSE");
  s.stage(r.id, "CAPTURING");
  assert.throws(() =>
    s.success(r.id, {
      text: "Yanıt",
      observedModel: "fixture-tr-v1",
      url: "http://127.0.0.1/fixture",
      webSearch: "OFF",
      screenshots: [],
    }),
  );
  assert.equal(s.detail(r.id).answer, null);
  assert.equal(s.claim("two", at + 190000), null);
  assert.equal(s.detail(r.id).run.status, "INTERRUPTED");
  assert.equal(s.detail(r.id).attempts.length, 1);
});
test("DB yeniden açıldığında prompt sürümü, kuyruğu ve soru kopyası değişmez", () => {
  const dir = mkdtempSync(join(tmpdir(), "avm-store-")),
    path = join(dir, "db");
  let s = new Store(path,{fixtures:true});
  try {
    s.manual("s-default");
    const id = s.one("SELECT id FROM runs")!.id;
    const text = s.detail(id).run.promptText;
    s.prompt({ label: "Yenisi", text: "Farklı soru" }, "p-default");
    s.entity({ name: "Yeni Marka", aliases: [] });
    s.close();
    s = new Store(path,{fixtures:true});
    assert.equal(s.detail(id).run.promptText, text);
    assert.equal(s.detail(id).run.promptVersion, 1);
    assert.equal(s.claim("new")!.id, id);
    assert.equal(s.one("select version from prompts")!.version, 2);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("Rapor kayıp/başarısız bir koşuyu marka yok saymaz, tek marka tek oy alır", (t) => {
  const s = setup();
  t.after(() => s.close());
  s.manual("s-default");
  const r = s.claim("W")!;
  s.stage(r.id, "WAITING_RESPONSE");
  s.stage(r.id, "CAPTURING");
  const text = "1. ExampleBrand — ExampleBrand ile başlar.\n2. Infoset";
  const bytes = Buffer.alloc(128);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  s.success(r.id, {
    text,
    observedModel: "fixture-tr-v1",
    webSearch: "OFF",
    url: "http://127.0.0.1:9900/fixture",
    screenshots: [{ label: "birim testi", bytes }],
  });
  s.manual("s-default");
  s.fail(s.claim("W")!.id, "TIMED_OUT");
  const m = s.state().metrics;
  assert.equal(m.total, 2);
  assert.equal(m.valid, 1);
  assert.equal(m.first, 1);
  assert.equal(m.entities[0].visibility, 100);
  assert.equal(m.entities[0].share, 50);
  assert.equal(m.totalSuccessRate, 50);
  assert.equal(m.trend[0].visibility, 100);
  assert.equal(s.detail(r.id).answer?.sha256, sha(text));
  assert.equal(s.detail(r.id).mentions.length, 3);
});
