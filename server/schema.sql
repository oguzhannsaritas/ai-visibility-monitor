PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS project(id TEXT PRIMARY KEY,name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS prompts(id TEXT PRIMARY KEY,label TEXT NOT NULL,text TEXT NOT NULL,version INTEGER NOT NULL CHECK(version>=1));
CREATE TABLE IF NOT EXISTS entities(id TEXT PRIMARY KEY,name TEXT NOT NULL COLLATE NOCASE UNIQUE,aliases TEXT NOT NULL CHECK(json_valid(aliases)));
CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,label TEXT NOT NULL UNIQUE,platform TEXT NOT NULL,source TEXT NOT NULL CHECK(source IN ('fixture','live')),status TEXT NOT NULL,scenario TEXT NOT NULL DEFAULT 'success');
CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY,label TEXT NOT NULL,prompt_id TEXT REFERENCES prompts ON DELETE RESTRICT NOT NULL,interval_hours INTEGER NOT NULL CHECK(interval_hours BETWEEN 1 AND 168),enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),next_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS targets(schedule_id TEXT NOT NULL REFERENCES schedules,account_id TEXT NOT NULL REFERENCES accounts,PRIMARY KEY(schedule_id,account_id));
CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY,schedule_id TEXT NOT NULL REFERENCES schedules,slot TEXT NOT NULL,kind TEXT NOT NULL,request_key TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES batches,prompt_id TEXT NOT NULL REFERENCES prompts,prompt_label TEXT NOT NULL,prompt_text TEXT NOT NULL,prompt_version INTEGER NOT NULL,entities_json TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES accounts,account_label TEXT NOT NULL,platform TEXT NOT NULL,source TEXT NOT NULL,scheduled_at TEXT NOT NULL,queued_at TEXT NOT NULL,started_at TEXT,finished_at TEXT,status TEXT NOT NULL,error_code TEXT,lease_until TEXT,observed_model TEXT,web_search TEXT NOT NULL DEFAULT 'UNKNOWN',scenario TEXT NOT NULL,adapter_version TEXT NOT NULL,analyzer_version TEXT NOT NULL,cohort TEXT NOT NULL,rankable INTEGER,UNIQUE(batch_id,account_id));
CREATE INDEX IF NOT EXISTS idx_runs_queue ON runs(status,queued_at);
CREATE INDEX IF NOT EXISTS idx_runs_cohort ON runs(cohort,scheduled_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_lease ON runs(account_id) WHERE lease_until IS NOT NULL;
CREATE TABLE IF NOT EXISTS attempts(run_id TEXT NOT NULL REFERENCES runs,attempt_no INTEGER NOT NULL,worker_id TEXT NOT NULL,started_at TEXT NOT NULL,finished_at TEXT,outcome TEXT,PRIMARY KEY(run_id,attempt_no));
CREATE TABLE IF NOT EXISTS answers(run_id TEXT PRIMARY KEY REFERENCES runs,text TEXT NOT NULL,sha256 TEXT NOT NULL,url TEXT NOT NULL,captured_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs,label TEXT NOT NULL,seq INTEGER NOT NULL,mime TEXT NOT NULL,sha256 TEXT NOT NULL,byte_size INTEGER NOT NULL CHECK(byte_size>0),bytes BLOB NOT NULL,captured_at TEXT NOT NULL,UNIQUE(run_id,seq));
CREATE TABLE IF NOT EXISTS mentions(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs,entity_id TEXT NOT NULL,name TEXT NOT NULL,alias TEXT NOT NULL,char_start INTEGER NOT NULL,char_end INTEGER NOT NULL,snippet TEXT NOT NULL,rank INTEGER,category TEXT);
CREATE INDEX IF NOT EXISTS idx_mentions_entity ON mentions(entity_id,run_id);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs,type TEXT NOT NULL,at TEXT NOT NULL,message TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id,id);
CREATE TABLE IF NOT EXISTS operator_imports(
  id TEXT PRIMARY KEY, source TEXT NOT NULL DEFAULT 'operator_import' CHECK(source='operator_import'),
  platform TEXT NOT NULL, account_label TEXT NOT NULL, prompt_text TEXT NOT NULL,
  answer_text TEXT NOT NULL, text_sha256 TEXT NOT NULL, source_url TEXT, text_basis TEXT NOT NULL DEFAULT 'operator_copy' CHECK(text_basis IN('operator_copy','screenshot_transcription')),
  captured_at TEXT NOT NULL, capture_time_basis TEXT NOT NULL CHECK(capture_time_basis IN('operator_reported','artifact_timestamp')),
  imported_at TEXT NOT NULL, observed_model TEXT, web_search TEXT NOT NULL CHECK(web_search IN('ON','OFF','UNKNOWN')),
  entities_json TEXT NOT NULL CHECK(json_valid(entities_json)), rankable INTEGER NOT NULL CHECK(rankable IN(0,1)),
  analyzer_version TEXT NOT NULL, cohort TEXT NOT NULL, fingerprint TEXT UNIQUE NOT NULL, permission_confirmed INTEGER NOT NULL CHECK(permission_confirmed=1)
);
CREATE INDEX IF NOT EXISTS idx_operator_cohort ON operator_imports(cohort,captured_at);
CREATE TABLE IF NOT EXISTS operator_images(id TEXT PRIMARY KEY,import_id TEXT NOT NULL REFERENCES operator_imports(id),label TEXT NOT NULL,seq INTEGER NOT NULL,mime TEXT NOT NULL CHECK(mime IN('image/png','image/jpeg')),width INTEGER NOT NULL CHECK(width>0),height INTEGER NOT NULL CHECK(height>0),sha256 TEXT NOT NULL,byte_size INTEGER NOT NULL CHECK(byte_size>0),bytes BLOB NOT NULL, UNIQUE(import_id,seq));
CREATE TABLE IF NOT EXISTS operator_mentions(id TEXT PRIMARY KEY,import_id TEXT NOT NULL REFERENCES operator_imports(id),entity_id TEXT NOT NULL,name TEXT NOT NULL,alias TEXT NOT NULL,char_start INTEGER NOT NULL,char_end INTEGER NOT NULL,snippet TEXT NOT NULL,rank INTEGER,category TEXT);
CREATE INDEX IF NOT EXISTS idx_operator_mentions_entity ON operator_mentions(entity_id,import_id);
CREATE VIEW IF NOT EXISTS all_observations AS
SELECT id,batch_id,prompt_id,prompt_label,prompt_text,prompt_version,entities_json,account_id,account_label,platform,source,scheduled_at,queued_at,started_at,finished_at,status,error_code,observed_model,web_search,adapter_version,analyzer_version,cohort,rankable,scheduled_at measure_at,NULL captured_at,NULL imported_at,NULL capture_time_basis FROM runs
UNION ALL
SELECT id,NULL,NULL,substr(prompt_text,1,65),prompt_text,NULL,entities_json,NULL,account_label,platform,source,NULL,imported_at,NULL,imported_at,'IMPORTED',NULL,observed_model,web_search,NULL,analyzer_version,cohort,rankable,captured_at,captured_at,imported_at,capture_time_basis FROM operator_imports;
CREATE VIEW IF NOT EXISTS all_mentions AS
SELECT run_id,entity_id,rank FROM mentions UNION ALL SELECT import_id,entity_id,rank FROM operator_mentions;
CREATE TABLE IF NOT EXISTS dot_jobs(
  id TEXT PRIMARY KEY NOT NULL, request_key TEXT NOT NULL UNIQUE, platform TEXT NOT NULL,
  account_label TEXT NOT NULL, prompt_text TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','sent_by_user','completed','blocked')),
  result_id TEXT UNIQUE REFERENCES operator_imports(id) ON DELETE RESTRICT,
  blocked_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK((status='completed' AND result_id IS NOT NULL) OR (status<>'completed' AND result_id IS NULL)),
  CHECK((status='blocked' AND blocked_reason IS NOT NULL AND length(trim(blocked_reason))>0)
        OR (status<>'blocked' AND blocked_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_dot_jobs_status_created ON dot_jobs(status,created_at);
CREATE TABLE IF NOT EXISTS dot_mail_submissions(
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES dot_jobs(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK(status IN ('submitting','submitted','unsent','uncertain')),
  updated_at TEXT NOT NULL,
  failure_code TEXT CHECK(failure_code IS NULL OR
    (typeof(failure_code)='text' AND length(failure_code) BETWEEN 1 AND 64 AND length(CAST(failure_code AS BLOB))=length(failure_code) AND failure_code NOT GLOB '*[^a-zA-Z0-9_-]*')),
  created_at TEXT NOT NULL,
  CHECK(status<>'submitted' OR failure_code IS NULL)
);
CREATE TRIGGER IF NOT EXISTS avm_mail_no_replace BEFORE INSERT ON dot_mail_submissions
WHEN EXISTS(SELECT 1 FROM dot_mail_submissions WHERE job_id=NEW.job_id)
BEGIN SELECT RAISE(ABORT,'mail reservation already exists'); END;
CREATE TRIGGER IF NOT EXISTS avm_mail_keep_identity BEFORE UPDATE ON dot_mail_submissions
WHEN OLD.job_id IS NOT NEW.job_id OR OLD.created_at IS NOT NEW.created_at OR
     OLD.status<>'submitting' OR NEW.status='submitting'
BEGIN SELECT RAISE(ABORT,'mail reservation cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS avm_mail_keep_receipt BEFORE DELETE ON dot_mail_submissions
BEGIN SELECT RAISE(ABORT,'mail reservation cannot be deleted'); END;
CREATE TABLE IF NOT EXISTS gmail_self_claims(
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES dot_jobs(id) ON DELETE RESTRICT,
  claimed_at TEXT NOT NULL CHECK(typeof(claimed_at)='text' AND length(claimed_at)=24 AND claimed_at GLOB '????-??-??T??:??:??.???Z')
);
DROP TRIGGER IF EXISTS avm_gmail_self_claim_eligibility;
CREATE TRIGGER IF NOT EXISTS avm_gmail_self_claim_eligibility BEFORE INSERT ON gmail_self_claims
WHEN EXISTS(SELECT 1 FROM gmail_self_claims WHERE job_id=NEW.job_id)
 OR NOT EXISTS(SELECT 1 FROM dot_jobs j JOIN dot_mail_submissions m ON m.job_id=j.id
   WHERE j.id=NEW.job_id AND substr(j.request_key,1,5) IN ('avmi:','avmn:') AND j.status='pending' AND m.status='submitted')
BEGIN SELECT RAISE(ABORT,'gmail self claim ineligible or already exists'); END;
CREATE TRIGGER IF NOT EXISTS avm_gmail_self_claim_no_update BEFORE UPDATE ON gmail_self_claims
BEGIN SELECT RAISE(ABORT,'gmail self claim cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS avm_gmail_self_claim_no_delete BEFORE DELETE ON gmail_self_claims
BEGIN SELECT RAISE(ABORT,'gmail self claim cannot be deleted'); END;
PRAGMA user_version=6;
COMMIT;

