import { DotStore } from "./dot-bridge.ts";
import { ApiError, type Entity } from "./types.ts";
const pct = (n: number, d: number) =>
  d ? Math.round((1000 * n) / d) / 10 : null;
const runList =
  "SELECT id,batch_id batchId,prompt_id promptId,prompt_label promptLabel,prompt_text promptText,prompt_version promptVersion,account_id accountId,account_label accountLabel,platform,source,status,scheduled_at scheduledAt,started_at startedAt,finished_at finishedAt,observed_model observedModel,web_search webSearch,error_code errorCode,adapter_version adapterVersion,analyzer_version analyzerVersion,cohort,rankable,captured_at capturedAt,imported_at importedAt,capture_time_basis captureTimeBasis FROM all_observations";
export class Store extends DotStore {
  detail(id: string) {
    const run = this.one(runList + " WHERE id=?", id);
    if (!run || (!this.qaEnabled && run.source !== "operator_import"))
      throw new ApiError(404, "Koşu bulunamadı.");
    if (run.source === "operator_import") {
      const row = this.one(
        "SELECT answer_text text,text_sha256 sha256,source_url url,text_basis textBasis,captured_at capturedAt,imported_at importedAt FROM operator_imports WHERE id=?",
        id,
      )!;
      const shots = this.all(
        "SELECT id,label,sha256,byte_size byteSize,width,height,mime FROM operator_images WHERE import_id=? ORDER BY seq",
        id,
      );
      return {
        run: { ...run, textBasis: row.textBasis },
        answer: row,
        artifacts: shots.map((a) => ({
          id: String(a.id),
          label: String(a.label),
          sha256: String(a.sha256),
          byteSize: Number(a.byteSize),
          mime: String(a.mime),
          width: Number(a.width),
          height: Number(a.height),
          url: "/api/artifacts/" + a.id,
        })),
        mentions: this.all(
          "SELECT name,alias,char_start start,char_end end,snippet,rank,category FROM operator_mentions WHERE import_id=? ORDER BY char_start",
          id,
        ),
        attempts: [],
        events: [
          {
            type: "IMPORTED",
            at: run.importedAt,
            message:
              "Operatörün yüklediği kaynak metin ve görüntüler kaydedildi. Otomatik platform sorgusu yapılmadı.",
          },
        ],
      };
    }
    return {
      run,
      answer:
        this.one(
          "SELECT text,sha256,url,captured_at capturedAt FROM answers WHERE run_id=?",
          id,
        ) ?? null,
      artifacts: this.all(
        "SELECT id,label,sha256,byte_size byteSize,mime FROM artifacts WHERE run_id=? ORDER BY seq",
        id,
      ).map((a) => ({
        id: String(a.id),
        label: String(a.label),
        sha256: String(a.sha256),
        byteSize: Number(a.byteSize),
        mime: String(a.mime),
        url: "/api/artifacts/" + a.id,
      })),
      mentions: this.all(
        "SELECT name,alias,char_start start,char_end end,snippet,rank,category FROM mentions WHERE run_id=? ORDER BY char_start",
        id,
      ),
      events: this.all(
        "SELECT type,at,message FROM events WHERE run_id=? ORDER BY id",
        id,
      ),
      attempts: this.all(
        "SELECT attempt_no attempt,started_at startedAt,finished_at finishedAt,outcome FROM attempts WHERE run_id=? ORDER BY attempt_no",
        id,
      ),
    };
  }
  state(requested?: string) {
    const filter = this.qaEnabled ? "" : " WHERE source='operator_import'";
    const cohorts = this.all(
      "SELECT cohort key,CASE WHEN source='operator_import' THEN platform||' · '||account_label||' · '||prompt_label||' · aktarım ('||substr(cohort,1,6)||')' ELSE prompt_label||' · v'||prompt_version||' · '||account_label||' · test ('||substr(cohort,1,6)||')' END label,max(queued_at) recent FROM all_observations" +
        filter +
        " GROUP BY cohort ORDER BY recent DESC,key",
    );
    if (requested && !cohorts.some((c) => c.key === requested))
      throw new ApiError(400, "Ölçüm grubu bulunamadı.");
    const key = requested ?? cohorts[0]?.key ?? null;
    return {
      project: this.qaEnabled
        ? this.one("SELECT * FROM project")
        : this.one(
            "SELECT id,CASE WHEN name='Görünürlük Laboratuvarı' THEN 'Marka görünürlüğü' ELSE name END name FROM project",
          ),
      importAccounts: this.all(
        "SELECT platform,account_label accountLabel FROM operator_imports GROUP BY platform,account_label ORDER BY max(imported_at) DESC LIMIT 80",
      ),
      prompts: this.all("SELECT * FROM prompts ORDER BY rowid"),
      entities: this.listEntities(),
      accounts: !this.qaEnabled
        ? []
        : this.all(
            "SELECT id,label,platform,source,status FROM accounts ORDER BY rowid",
          ),
      schedules: !this.qaEnabled
        ? []
        : this.all(
            "SELECT id,label,prompt_id promptId,interval_hours intervalHours,enabled,next_at nextAt FROM schedules ORDER BY rowid",
          ).map((s) => ({
            ...s,
            enabled: !!s.enabled,
            accountIds: this.all(
              "SELECT account_id id FROM targets WHERE schedule_id=? ORDER BY rowid",
              s.id,
            ).map((x) => x.id),
          })),
      runs: this.all(
        runList + filter + " ORDER BY queued_at DESC,id DESC LIMIT 150",
      ),
      cohorts: cohorts.map(({ key, label }) => ({ key, label })),
      selectedCohort: key,
      metrics: this.metrics(
        key,
        cohorts.find((c) => c.key === key)?.label ?? "Henüz ölçüm yok",
      ),
    };
  }
  metrics(key: string | null, label: string) {
    const r = this.one(
      "SELECT count(*) total,coalesce(sum(CASE WHEN status IN ('SUCCEEDED','IMPORTED') THEN 1 ELSE 0 END),0) valid,coalesce(sum(rankable),0) rankable FROM all_observations WHERE cohort=?",
      key,
    )!;
    const snap = this.one(
      "SELECT source,entities_json FROM all_observations WHERE cohort=? LIMIT 1",
      key,
    );
    const entities: Entity[] = snap
      ? JSON.parse(snap.entities_json)
      : this.listEntities();
    const pairs = this.all(
      "SELECT m.entity_id e,m.run_id r,min(m.rank) rank FROM all_mentions m JOIN all_observations r ON r.id=m.run_id WHERE r.cohort=? AND r.status IN ('SUCCEEDED','IMPORTED') GROUP BY m.entity_id,m.run_id",
      key,
    );
    const out = entities.map((e) => {
      const hits = pairs.filter((p) => p.e === e.id),
        ranks = hits.map((p) => p.rank).filter((n) => n != null);
      return {
        name: e.name,
        present: hits.length,
        visibility: pct(hits.length, r.valid),
        first: ranks.filter((n) => n === 1).length,
        meanRank: ranks.length
          ? Math.round(
              (100 * ranks.reduce((a, b) => a + b, 0)) / ranks.length,
            ) / 100
          : null,
        share: pct(hits.length, pairs.length),
      };
    });
    const dayRows = this.all(
      "SELECT substr(r.measure_at,1,10) day,count(*) valid,sum(CASE WHEN EXISTS(SELECT 1 FROM all_mentions m WHERE m.run_id=r.id AND m.entity_id=?) THEN 1 ELSE 0 END) present FROM all_observations r WHERE r.cohort=? AND r.status IN ('IMPORTED','SUCCEEDED') GROUP BY substr(r.measure_at,1,10) ORDER BY day",
      entities[0]?.id ?? "",
      key,
    );
    const trend = dayRows.map((d) => ({
      ...d,
      visibility: pct(d.present, d.valid),
    }));
    return {
      valid: Number(r.valid),
      total: Number(r.total),
      rankable: Number(r.rankable),
      trend,
      first: out[0]?.first ?? 0,
      totalSuccessRate:
        snap?.source === "operator_import" ? null : pct(r.valid, r.total),
      entities: out,
      cohortLabel: label,
    };
  }
}
