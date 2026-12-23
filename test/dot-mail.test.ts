import { strict as assert } from "node:assert";
import {
  mkdtempSync,
  writeFileSync,
  chmodSync,
  symlinkSync,
  linkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  loadDotMailConfig,
  sendDotMail,
  diagnoseDotMail,
  diagnoseDotDraft,
  DOT_MAIL_RECIPIENT,
  type DotMailConfig,
} from "../server/dot-mail.ts";

import { PORTABLE_TEST_MODE, DOT_ADDRESS } from "../server/identity.ts";
assert.equal(PORTABLE_TEST_MODE, true, "Use AVM_PORTABLE_TEST=1");
const config: DotMailConfig = {
  enabled: true,
  transport: "apple-mail",
  ownerVerified: true,
  sender: "approved@example.test",
};
const id = randomUUID();
const job = { id, message: "AVM1 JOB=" + id + " CHECK=" + "ab".repeat(32) };

type Exec = (
  bin: string,
  argv: readonly string[],
  input: string,
) => Promise<{ stdout: string; code: number | null }>;
const adapter = (exec: Exec, mode = "local", platform = "darwin") => ({
  exec,
  mode,
  platform,
});
const never: Exec = async () => {
  throw Error("unexpected call");
};
const submit: Exec = async () => ({ code: 0, stdout: "SUBMITTED\n" });

test("load: absolute private file, opt-in and owner attestation only, no implicit sender", () => {
  const dir = mkdtempSync(join(tmpdir(), "avm-mail-test-")),
    f = join(dir, "mail.json");
  const write = (raw: unknown) => {
    writeFileSync(f, JSON.stringify(raw), { mode: 0o600 });
    chmodSync(f, 0o600);
  };
  try {
    assert.equal(loadDotMailConfig(), null);
    assert.equal(loadDotMailConfig(f), null);
    assert.throws(() => loadDotMailConfig("mail.json"));
    write({ enabled: false });
    assert.equal(loadDotMailConfig(f), null);
    write({ ...config, enabled: false });
    assert.equal(loadDotMailConfig(f), null);
    for (const raw of [
      [],
      {},
      { ...config, ownerVerified: false },
      { ...config, ownerVerified: "true" },
      { ...config, enabled: 1 },
      { ...config, transport: "smtp" },
      { ...config, recipient: "intruder@example.test" },
      { ...config, sender: "Display Name <a@example.test>" },
      { ...config, sender: "a@example.test\nBcc:c@example.test" },
      { ...config, sender: "a@example.test,c@example.test" },
    ]) {
      write(raw);
      assert.throws(() => loadDotMailConfig(f));
    }
    write(config);
    assert.deepEqual(loadDotMailConfig(f), config);
    for (const mode of [0o400, 0o644, 0o660, 0o700]) {
      chmodSync(f, mode);
      assert.throws(() => loadDotMailConfig(f));
    }
    chmodSync(f, 0o600);
    const sym = join(dir, "symbolic");
    symlinkSync(f, sym);
    assert.throws(() => loadDotMailConfig(sym));
    const hard = join(dir, "hard");
    linkSync(f, hard);
    assert.throws(() => loadDotMailConfig(hard));
    assert.throws(() => loadDotMailConfig(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only one static program with fixed recipient; subject/sender/ASCII marker sent via stdin as literal data", async () => {
  let calls = 0;
  const fake: Exec = async (bin, argv, body) => {
    calls++;
    assert.equal(bin, "/usr/bin/osascript");
    assert.deepEqual(argv.slice(0, 3), ["-l", "AppleScript", "-e"]);
    assert.equal(argv.length, 4);
    const script = argv[3];
    assert(!script.includes(job.message));
    assert(!script.includes(config.sender));
    assert(!script.includes(job.id));
    assert(
      script.includes('set dest to (req\'s objectForKey:"recipient") as text'),
    );
    assert.equal(DOT_MAIL_RECIPIENT, DOT_ADDRESS);
    assert(!script.includes(DOT_MAIL_RECIPIENT));
    assert.equal(
      (script.match(/set accepted to send newNote/g) || []).length,
      1,
    );
    assert.match(script, /every account whose enabled is true/);
    assert.match(script, /email addresses of cfgAccount/);
    assert.match(script, /always bcc myself/);
    assert.match(script, /always cc myself/);
    assert.doesNotMatch(
      script,
      /do shell script|system events|open location|every mail message|every mailbox/i,
    );
    assert.deepEqual(JSON.parse(body), {
      recipient: DOT_ADDRESS,
      sender: config.sender,
      subject: "AVM JOB " + job.id,
      message: job.message,
    });
    return { code: 0, stdout: "SUBMITTED\n" };
  };
  assert.deepEqual(await sendDotMail(job, config, adapter(fake)), {
    state: "submitted",
  });
  assert.equal(calls, 1);
});

test("local-only, input checks and disabled configuration do not execute any process", async () => {
  let called = 0;
  const trap: Exec = async () => {
    called++;
    return { code: 0, stdout: "SUBMITTED" };
  };
  for (const j of [
    { ...job, id: "../test" },
    { ...job, id: job.id + "\n" },
    { ...job, id: "4bcaf193-5690-1fa2-8128-36f4af3f3c62" },
    { ...job, message: "\u0000" },
    { ...job, message: "bad\udfff" },
    { ...job, message: "x".repeat(100000) },
    { ...job, message: "question@example.test" },
    { ...job, message: job.message + " " },
    { ...job, recipient: "other@example.invalid" },
    { ...job, message: job.message.replace(job.id, randomUUID()) },
    { ...job, message: job.message.slice(0, -1) + "A" },
    { ...job, message: job.message + "\u005cn" },
  ]) {
    assert.equal((await sendDotMail(j, config, adapter(trap))).state, "unsent");
  }
  for (const a of [adapter(trap, "cloud"), adapter(trap, "local", "linux")])
    assert.equal((await sendDotMail(job, config, a)).state, "unsent");
  assert.equal((await sendDotMail(job, null, adapter(trap))).state, "unsent");
  assert.equal(
    (
      await sendDotMail(
        job,
        { ...config, ownerVerified: false } as unknown as DotMailConfig,
        adapter(trap),
      )
    ).state,
    "unsent",
  );
  assert.equal(called, 0);
});
test("denials before send are unsent; ambiguous send never treated as failure or retried; errors don't reveal input", async () => {
  for (const token of [
    "UNSENT_PREFLIGHT",
    "UNSENT_ACCOUNT",
    "UNSENT_CONTENT",
    "UNSENT_EXTRA_RECIPIENT",
    "UNSENT_AUTOMATION_DENIED",
    "UNSENT_LAUNCH",
  ]) {
    const o = await sendDotMail(
      job,
      config,
      adapter(async () => ({ code: 0, stdout: token })),
    );
    assert.equal(o.state, "unsent");
    assert.equal(o.code, token);
    assert(o.reason);
    assert(!o.reason.includes(job.message));
    if (token === "UNSENT_AUTOMATION_DENIED")
      assert.match(o.reason, /izin vermedi/);
  }
  const options: Exec[] = [
    never,
    async () => ({ code: 0, stdout: "UNCERTAIN" }),
    async () => ({ code: 0, stdout: job.message }),
    async () => ({ code: null, stdout: "SUBMITTED" }),
    async () => ({ code: 1, stdout: "UNSENT_PREFLIGHT" }),
  ];
  for (const ex of options) {
    let n = 0;
    const a = adapter(async (...args) => {
      n++;
      return ex(...args);
    });
    const r = await sendDotMail(job, config, a);
    assert.equal(n, 1);
    assert.equal(r.state, "uncertain");
    assert.equal(r.code, "UNKNOWN_HANDOFF");
    assert(!JSON.stringify(r).includes(job.message));
  }
  assert.deepEqual(await sendDotMail(job, config, adapter(submit)), {
    state: "submitted",
  });
});
test("separate diagnostic program cannot create, modify, read messages, or send; only source sender enters stdin", async () => {
  const a = adapter(async (bin, argv, input) => {
    assert.equal(bin, "/usr/bin/osascript");
    assert.equal(argv.length, 4);
    const script = argv[3];
    assert(!script.includes(config.sender));
    assert(!script.includes(DOT_MAIL_RECIPIENT));
    assert(!script.includes(job.message));
    assert.doesNotMatch(
      script,
      /\b(send|draft|make|delete|click|login|activate|message|mailbox|selection|save|quit|synchronize)\b|do shell script|system events/i,
    );
    assert.match(script, /set autoCc to get always cc myself/);
    assert.match(script, /set autoBcc to get always bcc myself/);
    assert.match(script, /get every account whose enabled is true/);
    assert.deepEqual(JSON.parse(input), { sender: config.sender });
    return { code: 0, stdout: "READY\n" };
  });
  assert.deepEqual(
    await diagnoseDotMail(config, { ...a, capability: () => true }),
    { ready: true, code: "READY", stage: "ACCOUNTS" },
  );
  if (process.platform === "darwin")
    assert.equal((await diagnoseDotMail(config, a)).ready, true); // only the real local Mail.sdef asset
  for (const k of ["SDEF", "PREPARE"]) {
    const x =
      k === "SDEF"
        ? await diagnoseDotMail(config, {
            ...adapter(never),
            capability: () => false,
          })
        : await diagnoseDotMail(null, adapter(never));
    assert.equal(x.ready, false);
    assert.equal(x.stage, k);
  }
});
test("no-send and actual transport expose only allowlisted stages and numeric preflight events", async () => {
  const fake = (stdout: string, code = 0) => ({
    ...adapter(async () => ({ stdout, code })),
    capability: () => true,
  });
  for (const n of [-1743, -1744, -1708, 1708]) {
    const raw = "PREFLIGHT:PREFERENCES:" + n;
    const expected =
      "PREFLIGHT_PREFERENCES_" + (n < 0 ? "N" : "P") + Math.abs(n);
    const d = await diagnoseDotMail(config, fake(raw));
    assert.deepEqual(d, {
      ready: false,
      code: n === -1743 || n === -1744 ? "AUTOMATION_DENIED" : expected,
      stage: "PREFERENCES",
      number: n,
    });
    const result = await sendDotMail(job, config, fake(raw));
    assert.equal(result.state, "unsent");
    assert.equal(result.code, expected);
  }
  for (const raw of [
    "PREFLIGHT:DRAFT:-1728",
    "PREFLIGHT:private:-1",
    "PREFLIGHT:ACCOUNTS:addr@example.test",
    "PREFLIGHT:PAYLOAD:98765432101",
    "SUBMITTED",
    "",
    job.message,
  ]) {
    assert.deepEqual(await diagnoseDotMail(config, fake(raw)), {
      ready: false,
      code: "DIAGNOSTIC_PROTOCOL",
      stage: "PROCESS",
    });
  }
  assert.deepEqual(await diagnoseDotMail(config, fake("READY", 1)), {
    ready: false,
    code: "DIAGNOSTIC_PROCESS",
    stage: "PROCESS",
  });
  assert.deepEqual(await diagnoseDotMail(config, fake("UNSENT_ACCOUNT")), {
    ready: false,
    code: "UNSENT_ACCOUNT",
    stage: "ACCOUNTS",
  });
  assert.equal(
    (await sendDotMail(job, config, fake("PREFLIGHT:DRAFT:-1728"))).code,
    "PREFLIGHT_DRAFT_N1728",
  );
});
test("temporary synthetic diagnostic: only own draft, same subject/body/recipient guards, no send AppleEvent", async () => {
  const fake = adapter(async (bin, argv, input) => {
    assert.equal(bin, "/usr/bin/osascript");
    const script = argv[3],
      payload = JSON.parse(input);
    assert.match(
      script,
      /make new outgoing message with properties \{visible:false/,
    );
    assert.doesNotMatch(
      script,
      /\bsend\b|do shell script|every mailbox|every outgoing|every message|first outgoing|last outgoing|system events/i,
    );
    assert.match(script, /set ownedId to \(get id of newNote\) as integer/);
    assert.match(script, /close \(outgoing message id ownedId\) saving no/);
    assert.match(script, /repeat 12 times/);
    assert.match(script, /exists \(outgoing message id ownedId\)/);
    assert.match(script, /set message signature of newNote to missing value/);
    assert.match(script, /set content of newNote to bodyText/);
    assert.match(script, /count of attachments of content of newNote/);
    assert.match(
      script,
      /if not \(my exactText\(effectiveFrom, fromAddress\)\)/,
    );
    assert.match(script, /set avmStage to "SUBJECT_CHECK"/);
    assert.match(script, /set avmStage to "BODY_CHECK"/);
    assert.match(
      script,
      /characterSetWithCharactersInString:\(" " & tab & linefeed & return\)/,
    );
    assert.ok(!input.includes(job.id));
    assert.deepEqual(Object.keys(payload).sort(), [
      "message",
      "recipient",
      "sender",
      "subject",
    ]);
    assert.equal(payload.sender, config.sender);
    assert.equal(payload.recipient, DOT_ADDRESS);
    const fixed = "00000000-0000-4000-8000-000000000000";
    assert.equal(payload.subject, "AVM JOB " + fixed);
    assert.equal(
      payload.message,
      "AVM1 JOB=" + fixed + " CHECK=" + "0".repeat(64),
    );
    return { code: 0, stdout: "D2:55:OK:0:CLOSED:0" };
  });
  assert.deepEqual(
    await diagnoseDotDraft(config, { ...fake, capability: () => true }),
    {
      ready: true,
      code: "DRAFT_OK",
      stage: "CLEANUP",
      draftId: 55,
      checks: { passed: true, stage: "BODY_CHECK" },
      cleanup: { confirmed: true, stage: "CLOSED" },
    },
  );
  for (const [stdout, code, expected, stage] of [
    ["PREFLIGHT:CLEANUP:-1728", 0, "DRAFT_CLEANUP_UNCONFIRMED", "CLEANUP"],
    ["CLEANUP_UNCONFIRMED", 0, "DRAFT_CLEANUP_UNCONFIRMED", "CLEANUP"],
    ["DRAFT_OK", 1, "DRAFT_CLEANUP_UNCONFIRMED", "CLEANUP"],
    ["SUBMITTED", 0, "DRAFT_CLEANUP_UNCONFIRMED", "CLEANUP"],
    [
      "D2:55:BODY_CHECK:8014:CLOSED:0",
      0,
      "PREFLIGHT_BODY_CHECK_P8014",
      "BODY_CHECK",
    ],
    [
      "D2:55:SUBJECT_CHECK:8013:CLOSED:0",
      0,
      "PREFLIGHT_SUBJECT_CHECK_P8013",
      "SUBJECT_CHECK",
    ],
    ["UNSENT_ACCOUNT", 0, "UNSENT_ACCOUNT", "ACCOUNTS"],
  ] as const) {
    const d = await diagnoseDotDraft(config, {
      ...adapter(async () => ({ code, stdout })),
      capability: () => true,
    });
    assert.equal(d.ready, false);
    assert.equal(d.code, expected);
    assert.equal(d.stage, stage);
  }
});
test("exact-match inspection has no compose or cleanup verb, checks one candidate without exposing content", async () => {
  const { inspectDotDiagnosticDraft } = await import("../server/dot-mail.ts");
  const a = adapter(async (_bin, argv, stdin) => {
    assert.deepEqual(JSON.parse(stdin), {
      recipient: DOT_ADDRESS,
      sender: config.sender,
      subject: "AVM JOB 00000000-0000-4000-8000-000000000000",
      message:
        "AVM1 JOB=00000000-0000-4000-8000-000000000000 CHECK=" + "0".repeat(64),
      draftId: 111,
    });
    const script = argv[3];
    assert.doesNotMatch(
      script,
      /\b(send|make|delete|close|save|activate|mailbox)\b|system events/i,
    );
    const enumerations = script.match(/^.*every outgoing message.*$/gm);
    assert.equal(enumerations?.length, 2);
    for (const x of enumerations!)
      assert.match(
        x,
        /get id of every outgoing message whose .*subject is jobSubject and content is wanted/,
      );
    assert.match(script, /if \(count of foundIds\) > 1 then return "MULTIPLE"/);
    assert.match(script, /outgoing message id foundId/);
    assert.match(script, /count of attachments of content of newNote/);
    assert.match(script, /effectiveFrom, fromAddress/);
    return { code: 0, stdout: "FOUND:111" };
  });
  assert.deepEqual((await inspectDotDiagnosticDraft(config, 111, a)).checks, {
    passed: true,
    stage: "BODY_CHECK",
  });
  let calls = 0;
  for (const id of [0, 0.2, NaN, 3000000000]) {
    assert.equal(
      (
        await inspectDotDiagnosticDraft(
          config,
          id,
          adapter(async () => {
            calls++;
            return { code: 0, stdout: "FOUND:1" };
          }),
        )
      ).code,
      "INVALID_DRAFT_ID",
    );
  }
  assert.equal(calls, 0);
  for (const [stdout, code] of [
    ["MULTIPLE", "MULTIPLE_EXACT_MATCHES"],
    ["NO_MATCH", "NO_EXACT_MATCH"],
    ["FOUND:120", "INSPECTION_PROTOCOL"],
    ["leaked text", "INSPECTION_PROTOCOL"],
    ["CHECK:111:BODY_CHECK:8014", "PREFLIGHT_BODY_CHECK_P8014"],
  ]) {
    const r = await inspectDotDiagnosticDraft(
      config,
      111,
      adapter(async () => ({ code: 0, stdout })),
    );
    assert.equal(r.code, code);
  }
});
test("cleanup failure never erases prior validation outcome or own construction ID", async () => {
  for (const [wire, passed, stage, number, cleanupNumber] of [
    ["D2:55:OK:0:VERIFY_ID:8021", true, "BODY_CHECK", undefined, 8021],
    ["D2:55:BODY_CHECK:8014:VERIFY_ID:8021", false, "BODY_CHECK", 8014, 8021],
    [
      "D2:55:RECIPIENT_CHECK:-1728:VERIFY_ID:-1743",
      false,
      "RECIPIENT_CHECK",
      -1728,
      -1743,
    ],
  ] as const) {
    const d = await diagnoseDotDraft(config, {
      ...adapter(async () => ({ code: 0, stdout: wire })),
      capability: () => true,
    });
    assert.equal(d.ready, false);
    assert.equal(d.draftId, 55);
    assert.equal(d.checks?.passed, passed);
    assert.equal(d.checks?.stage, stage);
    assert.equal(d.checks?.number, number);
    assert.deepEqual(d.cleanup, {
      confirmed: false,
      stage: "VERIFY_ID",
      number: cleanupNumber,
    });
  }
});

test("Portable test identity cannot invoke actual Apple Mail adapter", async () => {
  const { inspectDotDiagnosticDraft } = await import("../server/dot-mail.ts");
  assert.equal((await sendDotMail(job, config)).state, "unsent");
  assert.equal((await diagnoseDotMail(config)).ready, false);
  assert.equal((await diagnoseDotDraft(config)).ready, false);
  assert.equal((await inspectDotDiagnosticDraft(config)).ready, false);
});
