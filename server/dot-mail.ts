import { spawn } from "node:child_process";
import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  readSync,
  readFileSync,
} from "node:fs";
import { isAbsolute } from "node:path";

import {
  DOT_ADDRESS,
  identityConfigured,
  PORTABLE_TEST_MODE,
} from "./identity.ts";
export const DOT_MAIL_RECIPIENT = DOT_ADDRESS;
export type DotMailConfig = Readonly<{
  enabled: true;
  ownerVerified: true;
  transport: "apple-mail";
  sender: string;
}>;
export type DotMailOutcome = {
  state: "submitted" | "unsent" | "uncertain";
  reason?: string;
  code?: string;
};
const fileError = () =>
  Error(
    "Dot posta ayarı geçersiz. Sahibi mevcut kullanıcı olan normal, özel (0600) bir JSON dosyası gerekir.",
  );
const email = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length <= 254 &&
  !/[^A-Za-z0-9._%+@-]/.test(v) &&
  /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(v) &&
  !v.startsWith(".") &&
  !v.includes("..") &&
  !v.includes(".@") &&
  v
    .split("@")[1]
    .split(".")
    .every((l) => l.length <= 63 && !l.startsWith("-") && !l.endsWith("-"));
function parseConfig(raw: unknown): DotMailConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw fileError();
  const c = raw as Record<string, unknown>;
  if (c.enabled === false) return null;
  if (
    Object.keys(c).length !== 4 ||
    c.enabled !== true ||
    c.ownerVerified !== true ||
    c.transport !== "apple-mail" ||
    !email(c.sender)
  )
    throw fileError();
  return Object.freeze({
    enabled: true,
    ownerVerified: true,
    transport: "apple-mail",
    sender: c.sender,
  });
}
// No fallback to account discovery, default sender, mailbox state, or another transport.
export function loadDotMailConfig(
  filename?: string | null,
): DotMailConfig | null {
  if (filename == null || !identityConfigured || !email(DOT_MAIL_RECIPIENT))
    return null;
  if (!isAbsolute(filename)) throw fileError();
  let fd: number;
  try {
    fd = openSync(
      filename,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw fileError();
  }
  try {
    const st = fstatSync(fd);
    if (
      !st.isFile() ||
      (st.mode & 0o7777) !== 0o600 ||
      st.nlink !== 1 ||
      typeof process.getuid !== "function" ||
      st.uid !== process.getuid() ||
      st.size < 2 ||
      st.size > 4096
    )
      throw fileError();
    const buf = Buffer.alloc(st.size + 1);
    let n = 0;
    while (n < buf.length) {
      const read = readSync(fd, buf, n, buf.length - n, null);
      if (read === 0) break;
      n += read;
    }
    if (n !== st.size) throw fileError();
    return parseConfig(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, n)),
      ),
    );
  } catch {
    throw fileError();
  } finally {
    closeSync(fd);
  }
}

// Static code. Only JSON in the child's private stdin varies. Mail.sdef (com.apple.mail)
// exposes account.enabled/email addresses, outgoing message, recipient, extract address from,
// always cc/bcc myself and send (boolean). Never read mailboxes, messages or credentials.
// A fixed token plus successful process exit is the only affirmative receipt. It means
// "accepted by Mail", not "delivered" or "owner alias confirmed". Never retry uncertain sends.
const LANGUAGE_HELPERS = `use framework "Foundation"
use scripting additions

on exactText(a, b)
  set s to current application's NSString's stringWithString:(a as text)
  return (s's isEqualToString:(b as text)) as boolean
end exactText`;
const READ_INPUT = `    set stream to current application's NSFileHandle's fileHandleWithStandardInput()
    set payload to stream's readDataToEndOfFile()
    set req to current application's NSJSONSerialization's JSONObjectWithData:payload options:0 |error|:(missing value)
    set fromAddress to (req's objectForKey:"sender") as text`;
const READ_CONFIGURED_ACCOUNT = `      set avmStage to "PREFERENCES"
      set autoCc to get always cc myself
      set autoBcc to get always bcc myself
      if (autoCc is true) or (autoBcc is true) then return "UNSENT_EXTRA_RECIPIENT"
      set avmStage to "ACCOUNTS"
      set matched to 0
      set matchingAccounts to get every account whose enabled is true
      repeat with cfgAccount in matchingAccounts
        set allowedAddresses to get email addresses of cfgAccount
        repeat with addr in allowedAddresses
          if my exactText((contents of addr), fromAddress) then
            set matched to matched + 1
            exit repeat
          end if
        end repeat
      end repeat
      if matched is not 1 then return "UNSENT_ACCOUNT"`;
const DIAGNOSTIC_SCRIPT = `${LANGUAGE_HELPERS}
on run
  set avmStage to "PAYLOAD"
  try
${READ_INPUT}
    tell application id "com.apple.mail"
${READ_CONFIGURED_ACCOUNT}
    end tell
    return "READY"
  on error number avmNumber
    return "PREFLIGHT:" & avmStage & ":" & (avmNumber as text)
  end try
end run`;
// Both programs construct only one new, invisible outgoing item. The diagnostic
// has no send AppleEvent in its source. SDEF: outgoing.message signature accepts
// missing value; outgoing.content is rich text; rich text exposes attachment elements.
const MARKER_HELPER = `on matchesMarker(rawBody, marker)
  set rawString to current application's NSString's stringWithString:(rawBody as text)
  if (count characters of (rawBody as text)) > ((count characters of marker) + 16) then return false
  set edgeChars to current application's NSCharacterSet's characterSetWithCharactersInString:(" " & tab & linefeed & return)
  set stripped to rawString's stringByTrimmingCharactersInSet:edgeChars
  return (stripped's isEqualToString:(marker as text)) as boolean
end matchesMarker`;
const COMPOSE_DRAFT = `      set avmStage to "DRAFT"
      set newNote to make new outgoing message with properties {visible:false, subject:jobSubject, sender:fromAddress}
      set avmStage to "RECIPIENT"
      tell newNote to make new to recipient at end of to recipients with properties {address:dest}
      set avmStage to "SIGNATURE"
      if (get message signature of newNote) is not missing value then set message signature of newNote to missing value
      set avmStage to "BODY_SET"
      set content of newNote to bodyText`;
const VALIDATE_DRAFT = `      set avmStage to "RECIPIENT_CHECK"
      if (count of to recipients of newNote) is not 1 or (count of cc recipients of newNote) is not 0 or (count of bcc recipients of newNote) is not 0 then error number 8011
      if (always cc myself) or (always bcc myself) then error number 8011
      if not (my exactText((address of first to recipient of newNote), dest)) then error number 8011
      set avmStage to "SENDER_CHECK"
      set effectiveFrom to extract address from (sender of newNote)
      if not (my exactText(effectiveFrom, fromAddress)) then error number 8012
      set avmStage to "SUBJECT_CHECK"
      if not (my exactText((subject of newNote), jobSubject)) then error number 8013
      set avmStage to "SIGNATURE_CHECK"
      if (get message signature of newNote) is not missing value then error number 8015
      set avmStage to "ATTACHMENT_CHECK"
      if (count of attachments of content of newNote) is not 0 then error number 8016
      set avmStage to "BODY_CHECK"
      set actualBody to (get content of newNote) as text
      if not (my matchesMarker(actualBody, bodyText)) then error number 8014`;
const START_COMPOSE = `${LANGUAGE_HELPERS}
${MARKER_HELPER}

on run
  set avmStage to "PAYLOAD"
  set issued to false
  set newNote to missing value
  try
${READ_INPUT}
    set jobSubject to (req's objectForKey:"subject") as text
    set bodyText to (req's objectForKey:"message") as text
    set dest to (req's objectForKey:"recipient") as text
    tell application id "com.apple.mail"
${READ_CONFIGURED_ACCOUNT}
${COMPOSE_DRAFT}
${VALIDATE_DRAFT}`;
const SCRIPT = `${START_COMPOSE}
      set issued to true
      set accepted to send newNote
      if accepted is true then return "SUBMITTED"
      return "UNCERTAIN"
    end tell
  on error errText number errNo
    if issued then return "UNCERTAIN"
    if newNote is not missing value then
      try
        tell application id "com.apple.mail" to delete newNote
      on error number cleanNo
        return "PREFLIGHT:CLEANUP:" & (cleanNo as text)
      end try
    end if
    return "PREFLIGHT:" & avmStage & ":" & (errNo as text)
  end try
end run`;

// Deliberately a separate static program with no send verb, no job prompt and no
// live job ID. Never search, enumerate or inspect other drafts to "clean up".
const START_ID_DRAFT = START_COMPOSE.replace(
  "  set newNote to missing value",
  "  set ownedId to 0\n  set newNote to missing value",
).replace(
  '      set avmStage to "RECIPIENT"',
  `      set avmStage to "DRAFT_ID"
      set ownedId to (get id of newNote) as integer
      if ownedId is 0 then error number 8022
      set newNote to a reference to outgoing message id ownedId
      set avmStage to "RECIPIENT"`,
);
const CHECK_DRAFT_SCRIPT = `${START_ID_DRAFT}
    end tell
    set checkStage to "OK"
    set checkNumber to 0
  on error number errNo
    set checkStage to avmStage
    set checkNumber to errNo
  end try
  set cleanStage to "NOT_CREATED"
  set cleanNumber to 0
  if ownedId is 0 then
    if checkStage is "DRAFT" or checkStage is "DRAFT_ID" then set cleanStage to "NO_RECEIPT"
  else
    set cleanStage to "CLOSE"
    set gone to false
    try
      tell application id "com.apple.mail" to close (outgoing message id ownedId) saving no
    on error number cleanNo
      set cleanNumber to cleanNo
    end try
    set cleanStage to "VERIFY_ID"
    try
      repeat 12 times
        tell application id "com.apple.mail" to set stillOpen to exists (outgoing message id ownedId)
        if not stillOpen then
          set gone to true
          exit repeat
        end if
        delay 0.15
      end repeat
      if gone then
        set cleanStage to "CLOSED"
        set cleanNumber to 0
      else if cleanNumber is 0 then
        set cleanNumber to 8021
      end if
    on error number verifyNo
      set cleanNumber to verifyNo
    end try
  end if
  return "D2:" & (ownedId as text) & ":" & checkStage & ":" & (checkNumber as text) & ":" & cleanStage & ":" & (cleanNumber as text)
end run`;
const DIAGNOSTIC_ID = "00000000-0000-4000-8000-000000000000";
const DIAGNOSTIC_MARKER =
  "AVM1 JOB=" + DIAGNOSTIC_ID + " CHECK=" + "0".repeat(64);
// Query only IDs which Mail itself matches against BOTH the fixed synthetic subject
// and fixed synthetic marker. Never page through other drafts, read returned bodies,
// search mailboxes, or use a subject-only fallback. "No match" is not proof that
// no transformed or already-closed draft exists. This script never alters anything.
const INSPECT_DRAFT_SCRIPT = `${LANGUAGE_HELPERS}
${MARKER_HELPER}
on run
  set foundId to 0
  set avmStage to "PAYLOAD"
  try
${READ_INPUT}
    set jobSubject to (req's objectForKey:"subject") as text
    set bodyText to (req's objectForKey:"message") as text
    set dest to (req's objectForKey:"recipient") as text
    set lookupId to (req's objectForKey:"draftId") as integer
    set avmStage to "EXACT_LOOKUP"
    set foundIds to {}
    repeat with suffixText in {"", linefeed, return, return & linefeed, linefeed & linefeed, return & return}
      set wanted to bodyText & (contents of suffixText)
      tell application id "com.apple.mail"
        considering case
          if lookupId is 0 then
            set hits to get id of every outgoing message whose subject is jobSubject and content is wanted
          else
            set hits to get id of every outgoing message whose id is lookupId and subject is jobSubject and content is wanted
          end if
        end considering
      end tell
      repeat with matchingId in hits
        set hit to (contents of matchingId) as integer
        if hit is not in foundIds then set end of foundIds to hit
        if (count of foundIds) > 1 then return "MULTIPLE"
      end repeat
    end repeat
    if (count of foundIds) is 0 then return "NO_MATCH"
    set foundId to (item 1 of foundIds) as integer
    tell application id "com.apple.mail"
      set newNote to a reference to outgoing message id foundId
      if not (my exactText((subject of newNote), jobSubject)) then return "NO_MATCH"
      if not (my matchesMarker((get content of newNote) as text, bodyText)) then return "NO_MATCH"
${VALIDATE_DRAFT}
    end tell
    return "FOUND:" & (foundId as text)
  on error number errNo
    if foundId is not 0 then return "CHECK:" & (foundId as text) & ":" & avmStage & ":" & (errNo as text)
    return "PREFLIGHT:" & avmStage & ":" & (errNo as text)
  end try
end run`;
type ExecResult = { code: number | null; stdout: string };
type Exec = (
  binary: string,
  argv: readonly string[],
  stdin: string,
) => Promise<ExecResult>;
interface Adapter {
  platform: string;
  mode: string;
  exec: Exec;
  capability?: () => boolean;
}
const runProgram: Exec = (bin, argv, stdin) =>
  new Promise((resolve) => {
    const child = spawn(bin, argv, {
      shell: false,
      stdio: ["pipe", "pipe", "ignore"],
      env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
    });
    let spawned = false,
      count = 0,
      stdout = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    timer.unref();
    child.once("spawn", () => {
      spawned = true;
    });
    const finish = (code: number | null, value: string) => {
      clearTimeout(timer);
      resolve({ code, stdout: value });
    };
    // A failed spawn cannot have sent mail. Losing an already-started process is ambiguous.
    child.once("error", () =>
      finish(spawned ? null : 0, spawned ? "" : "UNSENT_LAUNCH"),
    );
    child.stdout.on("data", (chunk: Buffer) => {
      count += chunk.length;
      if (count > 100) {
        child.kill("SIGKILL");
        return;
      }
      stdout += chunk.toString("ascii");
    });
    child.once("close", (code) => finish(code, count > 100 ? "" : stdout));
    child.stdin.on("error", () => {}); // close/error/timeout, not EPIPE, determines outcome
    child.stdin.end(stdin, "utf8");
  });
const unsent = (code: string, reason: string): DotMailOutcome => ({
  state: "unsent",
  code,
  reason,
});
const uncertain = (): DotMailOutcome => ({
  state: "uncertain",
  code: "UNKNOWN_HANDOFF",
  reason:
    "Mail’in gönderim durumu kesin değil. Otomatik yeniden gönderim yapılmadı.",
});
const reasons: Readonly<Record<string, string>> = Object.freeze({
  UNSENT_PREFLIGHT: "Mail ön kontrolü tamamlanamadı; ileti gönderilmedi.",
  UNSENT_ACCOUNT:
    "Mail’de etkin ve benzersiz, tam eşleşen gönderici doğrulanamadı.",
  UNSENT_CONTENT: "Mail konu veya içeriği değiştirdi; ileti gönderilmedi.",
  UNSENT_EXTRA_RECIPIENT:
    "Mail’de alıcı veya otomatik Cc/Bcc ayarı tek alıcı koşuluna uymuyor.",
  UNSENT_AUTOMATION_DENIED:
    "macOS Mail otomasyonuna izin vermedi; ileti gönderilmedi.",
  UNSENT_LAUNCH: "Mail bağdaştırıcısı başlatılamadı; ileti gönderilmedi.",
});
const stages = new Set([
  "PAYLOAD",
  "PREFERENCES",
  "ACCOUNTS",
  "DRAFT",
  "RECIPIENT",
  "RECIPIENT_CHECK",
  "SENDER_CHECK",
  "CONTENT_CHECK",
  "SUBJECT_CHECK",
  "BODY_CHECK",
  "BODY_SET",
  "ATTACHMENT_CHECK",
  "SIGNATURE",
  "SIGNATURE_CHECK",
  "CLEANUP",
]);
const diagnosticStages = new Set(["PAYLOAD", "PREFERENCES", "ACCOUNTS"]);
function readPreflight(token: string, allowed: Set<string>) {
  const m = /^PREFLIGHT:([A-Z_]{1,20}):(-?\d{1,10})$/.exec(token);
  if (!m || !allowed.has(m[1])) return null;
  const number = Number(m[2]);
  if (!Number.isInteger(number) || number < -2147483648 || number > 2147483647)
    return null;
  return {
    stage: m[1],
    number,
    code:
      "PREFLIGHT_" + m[1] + "_" + (number < 0 ? "N" : "P") + Math.abs(number),
  };
}
function exposesComposeCapability() {
  // Read Apple's installed dictionary, never ask Mail to create a draft as a test.
  try {
    const dictionary = readFileSync(
      "/System/Applications/Mail.app/Contents/Resources/Mail.sdef",
      "utf8",
    );
    const start = dictionary.indexOf('<class name="outgoing message"');
    if (start < 0) return false;
    const outgoing = dictionary.slice(
      start,
      dictionary.indexOf("</class>", start),
    );
    return (
      /<access-group identifier="com\.apple\.mail\.compose" access="rw"/.test(
        outgoing,
      ) &&
      /<responds-to command="send"/.test(outgoing) &&
      ["bcc", "cc", "to"].every((t) =>
        outgoing.includes('<element type="' + t + ' recipient"'),
      ) &&
      ["sender", "subject"].every((t) => {
        const prop = outgoing.match(
          new RegExp('<property name="' + t + '"[^>]*>'),
        );
        return !!prop && !/access="r"/.test(prop[0]);
      }) &&
      /<contents name="content"/.test(outgoing)
    );
  } catch {
    return false;
  }
}
export type DotMailDiagnosis = {
  ready: boolean;
  code: string;
  stage: string;
  number?: number;
};
export async function diagnoseDotMail(
  config: DotMailConfig | null,
  adapter?: Adapter,
): Promise<DotMailDiagnosis> {
  const fail = (
    code: string,
    stage: string,
    number?: number,
  ): DotMailDiagnosis => ({
    ready: false,
    code,
    stage,
    ...(number === undefined ? {} : { number }),
  });
  if (
    (adapter?.platform ?? process.platform) !== "darwin" ||
    (adapter?.mode ?? process.env.AVM_MODE ?? "local") !== "local" ||
    (!adapter && process.env.NODE_ENV === "production")
  )
    return fail("UNSENT_ENVIRONMENT", "PREPARE");
  if (
    !identityConfigured ||
    !email(DOT_MAIL_RECIPIENT) ||
    (PORTABLE_TEST_MODE && !adapter)
  )
    return fail("UNSENT_CONFIG", "PREPARE");
  if (!config) return fail("UNSENT_DISABLED", "PREPARE");
  let c;
  try {
    c = parseConfig(config);
  } catch {
    return fail("UNSENT_CONFIG", "PREPARE");
  }
  if (!c) return fail("UNSENT_DISABLED", "PREPARE");
  try {
    if (!(adapter?.capability ?? exposesComposeCapability)())
      return fail("SDEF_UNSUPPORTED", "SDEF");
    const { code, stdout } = await (adapter?.exec ?? runProgram)(
      "/usr/bin/osascript",
      ["-l", "AppleScript", "-e", DIAGNOSTIC_SCRIPT],
      JSON.stringify({ sender: c.sender }),
    );
    if (code !== 0) return fail("DIAGNOSTIC_PROCESS", "PROCESS");
    const token = stdout.trim();
    if (token === "READY")
      return { ready: true, code: "READY", stage: "ACCOUNTS" };
    if (token === "UNSENT_EXTRA_RECIPIENT") return fail(token, "PREFERENCES");
    if (token === "UNSENT_ACCOUNT") return fail(token, "ACCOUNTS");
    if (token === "UNSENT_LAUNCH") return fail(token, "PROCESS");
    const info = readPreflight(token, diagnosticStages);
    if (!info) return fail("DIAGNOSTIC_PROTOCOL", "PROCESS");
    return fail(
      info.number === -1743 || info.number === -1744
        ? "AUTOMATION_DENIED"
        : info.code,
      info.stage,
      info.number,
    );
  } catch {
    return fail("DIAGNOSTIC_PROCESS", "PROCESS");
  }
}
/** A transient invisible draft diagnostic; strictly user-initiated. Unlike the
 * read-only diagnoseDotMail above, it creates and deletes its own synthetic item.
 * A killed process/timeout/invalid reply after launch may leave one unsent draft. */
export type DotDraftDiagnosis = DotMailDiagnosis & {
  draftId?: number;
  checks?: DraftChecks;
  cleanup?: { confirmed: boolean; stage: string; number?: number };
};
export async function diagnoseDotDraft(
  config: DotMailConfig | null,
  adapter?: Adapter,
): Promise<DotDraftDiagnosis> {
  const fail = (
    code: string,
    stage: string,
    number?: number,
  ): DotMailDiagnosis => ({
    ready: false,
    code,
    stage,
    ...(number === undefined ? {} : { number }),
  });
  if (
    (adapter?.platform ?? process.platform) !== "darwin" ||
    (adapter?.mode ?? process.env.AVM_MODE ?? "local") !== "local" ||
    (!adapter && process.env.NODE_ENV === "production")
  )
    return fail("UNSENT_ENVIRONMENT", "PREPARE");
  if (
    !identityConfigured ||
    !email(DOT_MAIL_RECIPIENT) ||
    (PORTABLE_TEST_MODE && !adapter)
  )
    return fail("UNSENT_CONFIG", "PREPARE");
  if (!config) return fail("UNSENT_DISABLED", "PREPARE");
  let c;
  try {
    c = parseConfig(config);
  } catch {
    return fail("UNSENT_CONFIG", "PREPARE");
  }
  if (!c) return fail("UNSENT_DISABLED", "PREPARE");
  const cleanupUnknown = () => fail("DRAFT_CLEANUP_UNCONFIRMED", "CLEANUP");
  try {
    if (!(adapter?.capability ?? exposesComposeCapability)())
      return fail("SDEF_UNSUPPORTED", "SDEF");
    const stdin = JSON.stringify({
      recipient: DOT_MAIL_RECIPIENT,
      sender: c.sender,
      subject: "AVM JOB " + DIAGNOSTIC_ID,
      message: DIAGNOSTIC_MARKER,
    });
    const { code, stdout } = await (adapter?.exec ?? runProgram)(
      "/usr/bin/osascript",
      ["-l", "AppleScript", "-e", CHECK_DRAFT_SCRIPT],
      stdin,
    );
    if (code !== 0) return cleanupUnknown();
    const token = stdout.trim();
    const d =
      /^D2:(-?[0-9]{1,10}):([A-Z_]{1,20}):(-?[0-9]{1,10}):([A-Z_]{1,20}):(-?[0-9]{1,10})$/.exec(
        token,
      );
    if (d) {
      const id = Number(d[1]),
        cs = d[2],
        cn = Number(d[3]),
        ks = d[4],
        kn = Number(d[5]);
      if (
        (id !== 0 && !validDraftId(id)) ||
        ![cn, kn].every(
          (n) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647,
        ) ||
        !(stages.has(cs) || cs === "OK" || cs === "DRAFT_ID") ||
        !["CLOSED", "NOT_CREATED", "NO_RECEIPT", "VERIFY_ID"].includes(ks) ||
        (id === 0 && (ks === "CLOSED" || ks === "VERIFY_ID" || cs === "OK")) ||
        (id !== 0 && (ks === "NOT_CREATED" || ks === "NO_RECEIPT")) ||
        (cs === "OK" && cn !== 0) ||
        ((ks === "CLOSED" || ks === "NOT_CREATED") && kn !== 0)
      )
        return cleanupUnknown();
      const passed = cs === "OK",
        confirmed = ks === "CLOSED" || ks === "NOT_CREATED";
      const checks: DraftChecks = {
        passed,
        stage: passed ? "BODY_CHECK" : cs,
        ...(!passed ? { number: cn } : {}),
      };
      const cleanup = {
        confirmed,
        stage: ks,
        ...(kn !== 0 ? { number: kn } : {}),
      };
      const details = { ...(id !== 0 ? { draftId: id } : {}), checks, cleanup };
      if (!confirmed)
        return {
          ...fail("DRAFT_CLEANUP_UNCONFIRMED", "CLEANUP", kn || undefined),
          ...details,
        };
      if (!passed)
        return {
          ...fail(
            cn === -1743 || cn === -1744
              ? "AUTOMATION_DENIED"
              : "PREFLIGHT_" + cs + "_" + (cn < 0 ? "N" : "P") + Math.abs(cn),
            cs,
            cn,
          ),
          ...details,
        };
      return { ready: true, code: "DRAFT_OK", stage: "CLEANUP", ...details };
    }
    if (token === "UNSENT_EXTRA_RECIPIENT") return fail(token, "PREFERENCES");
    if (token === "UNSENT_ACCOUNT") return fail(token, "ACCOUNTS");
    if (token === "UNSENT_LAUNCH") return fail(token, "PROCESS");
    // Any reply lacking an object-ID receipt cannot establish draft cleanup.
    const info = readPreflight(
      token,
      new Set(["PAYLOAD", "PREFERENCES", "ACCOUNTS", "CLEANUP"]),
    );
    if (!info) return cleanupUnknown();
    if (info.stage === "CLEANUP")
      return fail("DRAFT_CLEANUP_UNCONFIRMED", info.stage, info.number);
    return fail(
      info.number === -1743 || info.number === -1744
        ? "AUTOMATION_DENIED"
        : info.code,
      info.stage,
      info.number,
    );
  } catch {
    return cleanupUnknown();
  }
}
// This helper reports only whether the exact synthetic marker matched an outgoing
// object. It cannot establish historic ownership, delivery, or absence from drafts.
type DraftChecks = { passed: boolean; stage: string; number?: number };
export type DotDraftInspection = DotMailDiagnosis & {
  match?: "none" | "one" | "multiple";
  draftId?: number;
  checks?: DraftChecks;
};
const validDraftId = (n: unknown): n is number =>
  typeof n === "number" &&
  Number.isInteger(n) &&
  n !== 0 &&
  n >= -2147483648 &&
  n <= 2147483647;
export async function inspectDotDiagnosticDraft(
  config: DotMailConfig | null,
  draftId?: number,
  adapter?: Adapter,
): Promise<DotDraftInspection> {
  const fail = (
    code: string,
    stage: string,
    number?: number,
  ): DotDraftInspection => ({
    ready: false,
    code,
    stage,
    ...(number === undefined ? {} : { number }),
  });
  if (
    (adapter?.platform ?? process.platform) !== "darwin" ||
    (adapter?.mode ?? process.env.AVM_MODE ?? "local") !== "local" ||
    (!adapter && process.env.NODE_ENV === "production")
  )
    return fail("UNSENT_ENVIRONMENT", "PREPARE");
  if (
    !identityConfigured ||
    !email(DOT_MAIL_RECIPIENT) ||
    (PORTABLE_TEST_MODE && !adapter)
  )
    return fail("UNSENT_CONFIG", "PREPARE");
  if (!config) return fail("UNSENT_DISABLED", "PREPARE");
  if (draftId !== undefined && !validDraftId(draftId))
    return fail("INVALID_DRAFT_ID", "PREPARE");
  let c;
  try {
    c = parseConfig(config);
  } catch {
    return fail("UNSENT_CONFIG", "PREPARE");
  }
  if (!c) return fail("UNSENT_DISABLED", "PREPARE");
  try {
    const input = JSON.stringify({
      recipient: DOT_MAIL_RECIPIENT,
      sender: c.sender,
      subject: "AVM JOB " + DIAGNOSTIC_ID,
      message: DIAGNOSTIC_MARKER,
      draftId: draftId ?? 0,
    });
    const { stdout, code } = await (adapter?.exec ?? runProgram)(
      "/usr/bin/osascript",
      ["-l", "AppleScript", "-e", INSPECT_DRAFT_SCRIPT],
      input,
    );
    if (code !== 0) return fail("INSPECTION_PROCESS", "PROCESS");
    const token = stdout.trim();
    if (token === "MULTIPLE")
      return {
        ready: true,
        code: "MULTIPLE_EXACT_MATCHES",
        stage: "EXACT_LOOKUP",
        match: "multiple",
      };
    if (token === "NO_MATCH")
      return {
        ready: true,
        code: "NO_EXACT_MATCH",
        stage: "EXACT_LOOKUP",
        match: "none",
      };
    const found = /^FOUND:(-?[0-9]{1,10})$/.exec(token);
    const n = Number(found?.[1]);
    if (found && validDraftId(n) && (draftId === undefined || n === draftId))
      return {
        ready: true,
        code: "EXACT_MATCH",
        stage: "EXACT_LOOKUP",
        match: "one",
        draftId: n,
        checks: { passed: true, stage: "BODY_CHECK" },
      };
    const failed = /^CHECK:(-?[0-9]{1,10}):([A-Z_]+):(-?[0-9]{1,10})$/.exec(
      token,
    );
    if (failed) {
      const id = Number(failed[1]),
        info = readPreflight(
          "PREFLIGHT:" + failed[2] + ":" + failed[3],
          new Set([...stages, "EXACT_LOOKUP"]),
        );
      if (validDraftId(id) && (draftId === undefined || id === draftId) && info)
        return {
          ...fail(info.code, info.stage, info.number),
          match: "one",
          draftId: id,
          checks: { passed: false, stage: info.stage, number: info.number },
        };
    }
    const err = readPreflight(token, new Set(["PAYLOAD", "EXACT_LOOKUP"]));
    return err
      ? fail(
          err.number === -1743 || err.number === -1744
            ? "AUTOMATION_DENIED"
            : err.code,
          err.stage,
          err.number,
        )
      : fail("INSPECTION_PROTOCOL", "PROCESS");
  } catch {
    return fail("INSPECTION_PROCESS", "PROCESS");
  }
}
export async function sendDotMail(
  job: Readonly<{ id: string; message: string }>,
  config: DotMailConfig | null,
  adapter?: Adapter,
): Promise<DotMailOutcome> {
  // Injected adapter is strictly a programmatic test seam, never an API input.
  const platform = adapter?.platform ?? process.platform;
  const mode = adapter?.mode ?? process.env.AVM_MODE ?? "local";
  if (
    platform !== "darwin" ||
    mode !== "local" ||
    (!adapter && process.env.NODE_ENV === "production")
  )
    return unsent(
      "UNSENT_ENVIRONMENT",
      "Dot posta aktarımı yalnız yerel macOS modunda kullanılabilir.",
    );
  if (
    !identityConfigured ||
    !email(DOT_MAIL_RECIPIENT) ||
    (PORTABLE_TEST_MODE && !adapter)
  )
    return unsent("UNSENT_CONFIG", "Yerel posta kimliği yapılandırılmadı.");
  if (!config)
    return unsent("UNSENT_DISABLED", "Dot posta aktarımı etkin değil.");
  let c: DotMailConfig | null;
  try {
    c = parseConfig(config);
  } catch {
    return unsent("UNSENT_CONFIG", "Dot posta ayarı geçersiz.");
  }
  if (!c) return unsent("UNSENT_DISABLED", "Dot posta aktarımı etkin değil.");
  let checked: { id: string; message: string };
  try {
    const p = Object.getPrototypeOf(job),
      keys = Reflect.ownKeys(job);
    const id = Object.getOwnPropertyDescriptor(job, "id")?.value,
      message = Object.getOwnPropertyDescriptor(job, "message")?.value;
    if (
      (p !== null && p !== Object.prototype) ||
      keys.length !== 2 ||
      !keys.includes("id") ||
      !keys.includes("message") ||
      typeof id !== "string" ||
      id.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        id,
      ) ||
      typeof message !== "string" ||
      message.length !== 116 ||
      Buffer.byteLength(message) !== 116 ||
      !message.startsWith("AVM1 JOB=" + id + " CHECK=") ||
      /[^0-9a-f]/.test(message.slice(-64))
    )
      throw new Error();
    checked = { id, message };
  } catch {
    return unsent(
      "UNSENT_JOB",
      "Yalnız bu işe özel geçerli aktarım işareti gönderilebilir.",
    );
  }
  try {
    const subject = "AVM JOB " + checked.id;
    const { code, stdout } = await (adapter?.exec ?? runProgram)(
      "/usr/bin/osascript",
      ["-l", "AppleScript", "-e", SCRIPT],
      JSON.stringify({
        recipient: DOT_MAIL_RECIPIENT,
        sender: c.sender,
        subject,
        message: checked.message,
      }),
    );
    if (code !== 0) return uncertain();
    const token = stdout.trim();
    if (token === "SUBMITTED") return { state: "submitted" };
    const info = readPreflight(token, stages);
    if (info)
      return unsent(
        info.code,
        info.number === -1743 || info.number === -1744
          ? reasons.UNSENT_AUTOMATION_DENIED
          : reasons.UNSENT_PREFLIGHT,
      );
    return Object.hasOwn(reasons, token)
      ? unsent(token, reasons[token])
      : uncertain();
  } catch {
    return uncertain();
  }
}
