import { randomUUID } from "node:crypto";
import { ConfigStore, iso, HOUR, sha, locked } from "./config-store.ts";
import { ApiError, type Scenario, type BrowserResult } from "./types.ts";
import { analyze, EXTRACTOR_VERSION } from "./analysis.ts";
const allowedErrors = new Set([
  "AUTH_REQUIRED",
  "CAPTCHA_REQUIRED",
  "RATE_LIMITED",
  "UI_CHANGED",
  "TIMED_OUT",
  "BROWSER_UNAVAILABLE",
  "FAILED",
  "INTERRUPTED",
]);
export class QueueStore extends ConfigStore {
  enqueue(
    scheduleId: string,
    slot: string,
    kind: "manual" | "scheduled",
    key: string,
    at: number,
    missed = false,
  ) {
    const s = this.one("SELECT * FROM schedules WHERE id=?", scheduleId);
    if (!s) throw new ApiError(404, "Plan bulunamadı.");
    const old = this.one("SELECT id FROM batches WHERE request_key=?", key);
    if (old) return { batchId: String(old.id), duplicate: true };
    const p = this.one("SELECT * FROM prompts WHERE id=?", s.prompt_id)!,
      snapshot = JSON.stringify(this.listEntities()),
      batchId = randomUUID();
    this.exec(
      "INSERT INTO batches VALUES(?,?,?,?,?)",
      batchId,
      scheduleId,
      slot,
      kind,
      key,
    );
    for (const a of this.all(
      "SELECT a.* FROM targets t JOIN accounts a ON a.id=t.account_id WHERE t.schedule_id=?",
      scheduleId,
    )) {
      if (a.source !== "fixture" || a.platform !== "fixture")
        throw new ApiError(403, "Canlı platform kapalı.");
      const cohort = sha(
          JSON.stringify([
            p.id,
            p.version,
            a.platform,
            a.id,
            a.source,
            a.scenario,
            "fixture-tr-v1",
            "OFF",
            "tr",
            sha(snapshot),
            "fixture-ui-v1",
            EXTRACTOR_VERSION,
          ]),
        ),
        id = randomUUID();
      const status = missed
        ? "MISSED"
        : a.status === "READY"
          ? "QUEUED"
          : a.status;
      this.exec(
        "INSERT INTO runs(id,batch_id,prompt_id,prompt_label,prompt_text,prompt_version,entities_json,account_id,account_label,platform,source,scheduled_at,queued_at,status,finished_at,error_code,scenario,adapter_version,analyzer_version,cohort) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        id,
        batchId,
        p.id,
        p.label,
        p.text,
        p.version,
        snapshot,
        a.id,
        a.label,
        a.platform,
        a.source,
        slot,
        iso(at),
        status,
        status === "QUEUED" ? null : iso(at),
        status === "QUEUED" ? null : status,
        a.scenario,
        "fixture-ui-v1",
        EXTRACTOR_VERSION,
        cohort,
      );
      this.event(
        id,
        status,
        missed
          ? "Plan saati kaçırıldı; geçmiş için yanıt üretilmedi."
          : status === "QUEUED"
            ? "İş kuyruğa kaydedildi."
            : "Hesap bekliyor; tarayıcı açılmadı.",
        iso(at),
      );
    }
    return { batchId, duplicate: false };
  }
  manual(id: string, replayKey?: string) {
    if (!this.qaEnabled) throw new ApiError(404, "Bu işlem yok.");
    if (replayKey !== undefined && !/^[a-zA-Z0-9._-]{1,100}$/.test(replayKey))
      throw new ApiError(400, "Idempotency-Key geçersiz.");
    const key = "manual:" + id + ":" + (replayKey ?? randomUUID());
    return this.tx(() => {
      if (
        !this.one("SELECT 1 FROM batches WHERE request_key=?", key) &&
        (this.one("SELECT count(*) n FROM runs WHERE finished_at IS NULL")?.n ??
          0) >= 100
      )
        throw new ApiError(429, "Kuyruk dolu.");
      const at = Date.now();
      return this.enqueue(id, iso(at), "manual", key, at);
    });
  }
  tick(at = Date.now()) {
    if (!this.qaEnabled) return 0;
    return this.tx(() => {
      let slots = 0;
      for (const s of this.all(
        "SELECT * FROM schedules WHERE enabled=1 AND next_at<=? ORDER BY next_at LIMIT 40",
        iso(at),
      )) {
        let next = Date.parse(s.next_at);
        while (next <= at && slots < 100) {
          this.enqueue(
            s.id,
            iso(next),
            "scheduled",
            "schedule:" + s.id + ":" + iso(next),
            at,
            at - next > 15 * 60000,
          );
          next += s.interval_hours * HOUR;
          slots++;
        }
        this.exec("UPDATE schedules SET next_at=? WHERE id=?", iso(next), s.id);
        if (slots >= 100) break;
      }
      return slots;
    });
  }
  claim(worker: string, at = Date.now()) {
    if (!this.qaEnabled) return null;
    return this.tx(() => {
      for (const r of this.all(
        "SELECT id FROM runs WHERE lease_until<=?",
        iso(at),
      ))
        this.finishError(r.id, "INTERRUPTED", at);
      const r = this.one(
        "SELECT r.* FROM runs r JOIN accounts a ON a.id=r.account_id WHERE r.status='QUEUED' AND a.status='READY' AND a.source='fixture' AND a.platform='fixture' AND NOT EXISTS (SELECT 1 FROM runs s WHERE s.account_id=r.account_id AND s.lease_until IS NOT NULL) ORDER BY r.queued_at,r.rowid LIMIT 1",
      );
      if (!r) return null;
      this.exec(
        "UPDATE runs SET status='RUNNING',started_at=?,lease_until=? WHERE id=?",
        iso(at),
        iso(at + 150000),
        r.id,
      );
      this.exec(
        "INSERT INTO attempts(run_id,attempt_no,worker_id,started_at) VALUES(?,1,?,?)",
        r.id,
        worker,
        iso(at),
      );
      this.event(r.id, "RUNNING", "Yerel Chrome işçisi aldı.", iso(at));
      return {
        id: String(r.id),
        prompt: String(r.prompt_text),
        accountId: String(r.account_id),
        scenario: r.scenario as Scenario,
      };
    });
  }
  stage(id: string, state: string) {
    const allowed: Record<string, string> = {
      WAITING_RESPONSE: "RUNNING",
      CAPTURING: "WAITING_RESPONSE",
      ANALYZING: "CAPTURING",
    };
    const r = this.one(
      "SELECT status FROM runs WHERE id=? AND lease_until IS NOT NULL",
      id,
    );
    if (!r || allowed[state] !== r.status)
      throw Error("Geçersiz durum geçişi.");
    this.exec(
      "UPDATE runs SET status=?,lease_until=? WHERE id=?",
      state,
      iso(Date.now() + 150000),
      id,
    );
    this.event(
      id,
      state,
      (
        {
          WAITING_RESPONSE: "Yanıtın bitiş işareti bekleniyor.",
          CAPTURING: "Tam metin ve ekran görüntüleri alınıyor.",
          ANALYZING: "Marka eşleşmeleri çıkarılıyor.",
        } as Record<string, string>
      )[state],
    );
  }
  success(id: string, r: BrowserResult) {
    const shots = r.screenshots;
    if (
      !r.text.trim() ||
      r.text.length > 250000 ||
      r.observedModel !== "fixture-tr-v1" ||
      r.webSearch !== "OFF" ||
      !shots.length ||
      shots.length > 8 ||
      shots.some(
        (s) =>
          s.bytes.length < 100 ||
          s.bytes.length > 8 * 1024 * 1024 ||
          s.bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a",
      )
    )
      throw Error("Geçerli fixture kanıtı bulunamadı.");
    this.tx(() => {
      this.stage(id, "ANALYZING");
      const row = this.one("SELECT entities_json FROM runs WHERE id=?", id)!;
      const { mentions, rankable } = analyze(
        r.text,
        JSON.parse(row.entities_json),
      );
      const now = iso();
      this.exec(
        "INSERT INTO answers VALUES(?,?,?,?,?)",
        id,
        r.text,
        sha(r.text),
        r.url,
        now,
      );
      for (const [i, s] of shots.entries())
        this.exec(
          "INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?,?)",
          randomUUID(),
          id,
          s.label,
          i + 1,
          "image/png",
          sha(s.bytes),
          s.bytes.length,
          s.bytes,
          now,
        );
      for (const m of mentions)
        this.exec(
          "INSERT INTO mentions VALUES(?,?,?,?,?,?,?,?,?,?)",
          m.id,
          id,
          m.entityId,
          m.name,
          m.alias,
          m.start,
          m.end,
          m.snippet,
          m.rank,
          m.category,
        );
      this.exec(
        "UPDATE runs SET observed_model=?,web_search=?,status='SUCCEEDED',finished_at=?,lease_until=NULL,rankable=? WHERE id=?",
        r.observedModel,
        r.webSearch,
        now,
        Number(rankable),
        id,
      );
      this.exec(
        "UPDATE attempts SET finished_at=?,outcome='SUCCEEDED' WHERE run_id=? AND finished_at IS NULL",
        now,
        id,
      );
      this.event(
        id,
        "SUCCEEDED",
        "Metin ve PNG kanıtları birlikte kaydedildi.",
        now,
      );
    });
  }
  finishError(id: string, code: string, at = Date.now()) {
    if (!allowedErrors.has(code)) code = "FAILED";
    const r = this.one("SELECT * FROM runs WHERE id=?", id);
    if (!r || r.finished_at) return;
    const now = iso(at);
    this.exec(
      "UPDATE runs SET status=?,error_code=?,finished_at=?,lease_until=NULL WHERE id=?",
      code,
      code,
      now,
      id,
    );
    this.exec(
      "UPDATE attempts SET outcome=?,finished_at=? WHERE run_id=? AND finished_at IS NULL",
      code,
      now,
      id,
    );
    this.event(id, code, "Bu koşu görünürlük hesabına dahil edilmedi.", now);
    if (locked.has(code)) {
      this.exec("UPDATE accounts SET status=? WHERE id=?", code, r.account_id);
      for (const q of this.all(
        "SELECT id FROM runs WHERE account_id=? AND status='QUEUED'",
        r.account_id,
      )) {
        this.exec(
          "UPDATE runs SET status=?,error_code=?,finished_at=? WHERE id=?",
          code,
          code,
          now,
          q.id,
        );
        this.event(
          q.id,
          code,
          "Aynı hesabın işi duraklatıldı; gönderim yapılmadı.",
          now,
        );
      }
    }
  }
  fail(id: string, code: string) {
    this.tx(() => this.finishError(id, code));
  }
}
