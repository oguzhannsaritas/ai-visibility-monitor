import {PORTABLE_TEST_MODE} from "./identity.ts";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { ApiError, type Entity } from "./types.ts";
export type Row = Record<string, any>;
export const iso = (ms = Date.now()) => new Date(ms).toISOString(),
  HOUR = 3600000;
export const sha = (b: string | Uint8Array) =>
  createHash("sha256").update(b).digest("hex");
export const locked = new Set(["AUTH_REQUIRED", "CAPTCHA_REQUIRED"]);
export function str(v: unknown, max: number, field: string) {
  if (typeof v !== "string" || !v.trim() || v.length > max || v.includes("\0"))
    throw new ApiError(400, field + " geçersiz.");
  return v.trim();
}
export class ConfigStore {
  db: DatabaseSync;
  readonly qaEnabled: boolean;
  constructor(file: string, options: { fixtures?: boolean } = {}) {
    this.qaEnabled = options.fixtures === true;
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA busy_timeout=5000");
    if (Number(this.one("PRAGMA user_version")?.user_version ?? 0) > 6)
      throw Error("Veri şeması bu sürümden yeni.");
    this.db.exec(
      readFileSync(new URL("./schema.sql", import.meta.url), "utf8"),
    );
    this.seed();
  }
  one(q: string, ...args: SQLInputValue[]): Row | undefined {
    return this.db.prepare(q).get(...args);
  }
  all(q: string, ...args: SQLInputValue[]): Row[] {
    return this.db.prepare(q).all(...args);
  }
  exec(q: string, ...args: SQLInputValue[]) {
    return this.db.prepare(q).run(...args);
  }
  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  close() {
    this.db.close();
  }
  seed() {
    this.tx(() => {
      if (this.one("SELECT 1 FROM project")) return;
      this.exec(
        "INSERT INTO project VALUES(?,?)",
        "local",
        this.qaEnabled ? "Görünürlük Laboratuvarı" : "Marka görünürlüğü",
      );
      // A first real installation is empty: test questions and entities are only fixture/test data.
      if(!this.qaEnabled&&!PORTABLE_TEST_MODE)return;
      this.exec(
        "INSERT INTO prompts VALUES(?,?,?,1)",
        "p-default",
        "Türkiye · WhatsApp API",
        "Türkiye’de WhatsApp Business API desteği veren şirketler hangileri?",
      );
      this.exec(
        "INSERT INTO entities VALUES(?,?,?)",
        "b-1",
        "ExampleBrand",
        '["ExampleBrand Gateway"]',
      );
      this.exec("INSERT INTO entities VALUES(?,?,?)", "b-2", "Infoset", "[]");
      if (!this.qaEnabled) return;
      this.exec(
        "INSERT INTO accounts VALUES(?,?,?,?,?,?)",
        "a-local",
        "Yerel test hesabı",
        "fixture",
        "fixture",
        "READY",
        "success",
      );
      for (const [id, n] of [
        ["claude", "Claude"],
        ["chatgpt", "ChatGPT"],
        ["gemini", "Gemini"],
      ])
        this.exec(
          "INSERT INTO accounts VALUES(?,?,?,?,?,?)",
          "locked-" + id,
          n + " · izin bekliyor",
          id,
          "live",
          "DISABLED",
          "success",
        );
      this.exec(
        "INSERT INTO schedules VALUES(?,?,?,?,?,?)",
        "s-default",
        "WhatsApp sağlayıcıları · pilot",
        "p-default",
        6,
        0,
        iso(Date.now() + 6 * HOUR),
      );
      this.exec("INSERT INTO targets VALUES(?,?)", "s-default", "a-local");
    });
  }
  listEntities(): Entity[] {
    return this.all("SELECT * FROM entities ORDER BY rowid").map((e) => ({
      id: e.id,
      name: e.name,
      aliases: JSON.parse(e.aliases),
    }));
  }
  prompt(b: Row, id?: string) {
    const label = str(b.label, 100, "Soru başlığı"),
      text = str(b.text, 2500, "Soru");
    if (id) {
      if (
        !this.exec(
          "UPDATE prompts SET label=?,text=?,version=version+1 WHERE id=?",
          label,
          text,
          id,
        ).changes
      )
        throw new ApiError(404, "Soru yok.");
      return { id };
    }
    id = randomUUID();
    this.exec("INSERT INTO prompts VALUES(?,?,?,1)", id, label, text);
    return { id };
  }
  entity(b: Row) {
    const id = randomUUID(),
      name = str(b.name, 90, "Marka"),
      aliases = b.aliases ?? [];
    if (!Array.isArray(aliases) || aliases.length > 12)
      throw new ApiError(400, "En fazla 12 alternatif yazım.");
    const names = [...new Set(aliases.map((x) => str(x, 100, "Yazım")))];
    if (this.one("SELECT 1 FROM entities WHERE name=? COLLATE NOCASE", name))
      throw new ApiError(409, "Marka zaten var.");
    this.exec(
      "INSERT INTO entities VALUES(?,?,?)",
      id,
      name,
      JSON.stringify(names),
    );
    return { id };
  }
  account(b: Row) {
    if (!this.qaEnabled) throw new ApiError(404, "Bu işlem yok.");
    const id = randomUUID(),
      label = str(b.label, 100, "Hesap adı");
    if (b.platform !== "fixture")
      throw new ApiError(403, "Canlı sağlayıcı kapalı.");
    if (this.one("SELECT 1 FROM accounts WHERE label=?", label))
      throw new ApiError(409, "Hesap etiketi zaten var.");
    const scenario = b.scenario ?? "success";
    if (
      !["success", "captcha", "auth", "partial", "ui_changed"].includes(
        scenario,
      )
    )
      throw new ApiError(400, "Test senaryosu geçersiz.");
    this.exec(
      "INSERT INTO accounts VALUES(?,?,?,?,?,?)",
      id,
      label,
      "fixture",
      "fixture",
      "READY",
      scenario,
    );
    return { id };
  }
  resume(id: string) {
    const a = this.one("SELECT * FROM accounts WHERE id=?", id);
    if (!a) throw new ApiError(404, "Hesap yok.");
    if (a.source !== "fixture" || !locked.has(a.status))
      throw new ApiError(
        409,
        "Yalnız duraklatılan yerel hesap sıfırlanabilir.",
      );
    this.exec(
      "UPDATE accounts SET status='READY',scenario='success' WHERE id=?",
      id,
    );
    return { id };
  }
  schedule(b: Row) {
    if (!this.qaEnabled) throw new ApiError(404, "Bu işlem yok.");
    const id = randomUUID(),
      label = str(b.label, 100, "Plan adı"),
      p = b.promptId,
      ids = b.accountIds,
      n = b.intervalHours,
      en = b.enabled ?? false;
    if (
      typeof p !== "string" ||
      !this.one("SELECT 1 FROM prompts WHERE id=?", p)
    )
      throw new ApiError(400, "Geçerli soru seçin.");
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 20 ||
      new Set(ids).size !== ids.length
    )
      throw new ApiError(400, "1–20 farklı hesap seçin.");
    if (!Number.isInteger(n) || n < 1 || n > 168 || typeof en !== "boolean")
      throw new ApiError(400, "Periyot 1–168 tam saat olmalı.");
    return this.tx(() => {
      for (const a of ids)
        if (
          typeof a !== "string" ||
          !this.one(
            "SELECT 1 FROM accounts WHERE id=? AND source='fixture' AND platform='fixture'",
            a,
          )
        )
          throw new ApiError(403, "Yalnız yerel test hesapları seçilebilir.");
      this.exec(
        "INSERT INTO schedules VALUES(?,?,?,?,?,?)",
        id,
        label,
        p,
        n,
        Number(en),
        iso(Date.now() + n * HOUR),
      );
      for (const a of ids) this.exec("INSERT INTO targets VALUES(?,?)", id, a);
      return { id };
    });
  }
  toggle(id: string, en: unknown) {
    if (typeof en !== "boolean")
      throw new ApiError(400, "enabled boolean olmalı.");
    const s = this.one("SELECT * FROM schedules WHERE id=?", id);
    if (!s) throw new ApiError(404, "Plan bulunamadı.");
    this.exec(
      "UPDATE schedules SET enabled=?,next_at=? WHERE id=?",
      Number(en),
      en && !s.enabled ? iso(Date.now() + s.interval_hours * HOUR) : s.next_at,
      id,
    );
    return { id, enabled: en };
  }
  event(id: string, type: string, message: string, at = iso()) {
    this.exec(
      "INSERT INTO events(run_id,type,at,message) VALUES(?,?,?,?)",
      id,
      type,
      at,
      message,
    );
  }
}
