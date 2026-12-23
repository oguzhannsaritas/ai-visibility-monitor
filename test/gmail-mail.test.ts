import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Duplex } from "node:stream";
import type { Socket } from "node:net";
import SMTPConnection, {
  type SMTPConnectionOptions,
} from "nodemailer/lib/smtp-connection";
import {
  diagnoseGmailMail,
  sendGmailMail,
  diagnoseGmailSelfMail,
  sendGmailSelfMail,
  sendGmailDotNotice,
  diagnoseGmailDotNotice,
} from "../server/gmail-mail.ts";
import {
  GMAIL_OWNER,
  DOT_ADDRESS,
  PORTABLE_TEST_MODE,
} from "../server/identity.ts";
assert.equal(
  PORTABLE_TEST_MODE,
  true,
  "Use AVM_PORTABLE_TEST=1 with isolated synthetic identities.",
);
const id = "e4282cf5-f24e-4a45-8668-2018149d137b";
const message = "AVM1 JOB=" + id + " CHECK=" + "f".repeat(64);
const address = GMAIL_OWNER,
  appPassword = "SYNTHETICAPP0000";
const get = async () => ({ address, appPassword });
const rcpt = DOT_ADDRESS;
const secret = "PROVIDER_PRIVATE_TEXT";
type Behavior = {
  auth?: string;
  mail?: string;
  rcpt?: string;
  data?: string;
  final?: string;
  cut?: "mail" | "rcpt" | "data" | "final";
  noAuth?: boolean;
  hang?: "rcpt" | "final";
};
type Trace = {
  commands: string[];
  bodies: string[];
  opts: SMTPConnectionOptions[];
  authMatches: boolean[];
};
// Exercise the actual pinned SMTP state machine over a synthetic duplex. No OS socket,
// network lookup, real mailbox access, Keychain operation, or external SMTP transaction.
function smtp(b: Behavior = {}, authAddress: string = address) {
  const trace: Trace = { commands: [], bodies: [], opts: [], authMatches: [] };
  const make = (opts: SMTPConnectionOptions) => {
    trace.opts.push(opts);
    let pending = "",
      inBody = false,
      body = "";
    const reply = (s: string) =>
      setImmediate(() => {
        if (!io.destroyed) io.push(s + "\r\n");
      });
    const cut = () => setImmediate(() => io.destroy());
    const io = new Duplex({
      read() {},
      write(chunk, _encoding, cb) {
        pending += chunk.toString("ascii");
        let pos;
        while ((pos = pending.indexOf("\r\n")) >= 0) {
          const line = pending.slice(0, pos);
          pending = pending.slice(pos + 2);
          if (inBody) {
            if (line === ".") {
              inBody = false;
              trace.bodies.push(body);
              if (b.cut === "final") cut();
              else if (b.hang !== "final")
                reply(b.final ?? "250 2.0.0 Accepted " + secret);
            } else body += line + "\r\n";
            continue;
          }
          if (line.startsWith("EHLO ")) {
            trace.commands.push(line);
            reply(b.noAuth ? "250 TEST" : "250-TEST\r\n250 AUTH PLAIN");
          } else if (line.startsWith("AUTH PLAIN ")) {
            trace.commands.push("AUTH PLAIN <redacted>");
            const decoded = Buffer.from(line.slice(11), "base64").toString(
              "ascii",
            );
            trace.authMatches.push(
              decoded === "\0" + authAddress + "\0" + appPassword,
            );
            reply(b.auth ?? "235 2.7.0 OK");
          } else if (line.startsWith("MAIL FROM:")) {
            trace.commands.push(line);
            if (b.cut === "mail") cut();
            else reply(b.mail ?? "250 OK");
          } else if (line.startsWith("RCPT TO:")) {
            trace.commands.push(line);
            if (b.cut === "rcpt") cut();
            else if (b.hang !== "rcpt") reply(b.rcpt ?? "250 OK");
          } else if (line === "DATA") {
            trace.commands.push(line);
            if (b.cut === "data") cut();
            else {
              const d = b.data ?? "354 ready";
              inBody = d.startsWith("354");
              reply(d);
            }
          } else {
            trace.commands.push("UNEXPECTED");
            reply("500 Unknown");
          }
        }
        cb();
      },
    });
    Object.assign(io, {
      setTimeout: () => io,
      setNoDelay: () => io,
      setKeepAlive: () => io,
    });
    reply("220 fake SMTP");
    return new SMTPConnection({
      ...opts,
      connection: io as unknown as Socket,
      secured: true,
    });
  };
  return { make, trace };
}
test("Pinned SMTP exchanges a single envelope/DATA with one fixed recipient, correct identity and 116-byte body; 250 is acceptance only", async () => {
  const { make, trace } = smtp();
  const job = { id, message };
  const r = await sendGmailMail(
    job,
    async () => {
      job.message = "mutated";
      return get();
    },
    make,
  );
  assert.deepEqual(r, { state: "submitted" });
  assert.deepEqual(trace.commands, [
    "EHLO [127.0.0.1]",
    "AUTH PLAIN <redacted>",
    "MAIL FROM:<" + address + ">",
    "RCPT TO:<" + rcpt + ">",
    "DATA",
  ]);
  assert.deepEqual(trace.authMatches, [true]);
  assert.equal(trace.opts.length, 1);
  const o = trace.opts[0];
  assert.equal(o.host, "smtp.gmail.com");
  assert.equal(o.port, 465);
  assert.equal(o.secure, true);
  assert.deepEqual(o.tls, {
    servername: "smtp.gmail.com",
    minVersion: "TLSv1.2",
    rejectUnauthorized: true,
  });
  assert.equal(o.servername, "smtp.gmail.com");
  assert.equal(o.logger, false);
  assert.equal(o.debug, false);
  assert.equal(o.transactionLog, false);
  assert.equal(o.lmtp, false);
  assert.equal(trace.bodies.length, 1);
  const [header, body] = trace.bodies[0].split("\r\n\r\n");
  assert.deepEqual(
    header.split("\r\n").map((h) => h.split(":")[0]),
    [
      "From",
      "To",
      "Subject",
      "Date",
      "Message-ID",
      "MIME-Version",
      "Content-Type",
      "Content-Transfer-Encoding",
    ],
  );
  assert.ok(
    header.includes(
      "From: " +
        address +
        "\r\nTo: " +
        rcpt +
        "\r\nSubject: AVM JOB " +
        id +
        "\r\n",
    ),
  );
  assert.equal(body, message + "\r\n");
  assert.equal(Buffer.byteLength(body.slice(0, -2)), 116);
  assert.ok(!trace.bodies[0].includes(appPassword));
  assert.ok(!trace.bodies[0].includes("mutated"));
});
test("Diagnostic does a validated 235 auth only: never issues MAIL/RCPT/DATA. Failed auth or plaintext never sends", async () => {
  const { make, trace } = smtp();
  assert.deepEqual(await diagnoseGmailMail(get, make), {
    ready: true,
    code: "READY",
    stage: "GMAIL_SMTP_AUTH",
  });
  assert.deepEqual(trace.commands, [
    "EHLO [127.0.0.1]",
    "AUTH PLAIN <redacted>",
  ]);
  assert.equal(trace.bodies.length, 0);
  for (const b of [
    { auth: "535 5.7.0 " + secret },
    { auth: "250 Unexpected success" },
    { noAuth: true },
  ]) {
    const { make, trace } = smtp(b);
    const r = await sendGmailMail({ id, message }, get, make);
    assert.equal(r.code, "GMAIL_AUTH");
    assert.equal(r.state, "unsent");
    assert.equal(trace.opts.length, 1);
    assert.ok(!trace.commands.some((s) => s.startsWith("MAIL")));
    assert.equal(trace.bodies.length, 0);
    assert.ok(!JSON.stringify(r).includes(secret));
  }
});
test("No credential is presented when the session does not report TLS", async () => {
  const { make, trace } = smtp();
  const d = await diagnoseGmailMail(get, (o) => {
    const c = make(o);
    c.secure = false;
    return c;
  });
  assert.equal(d.ready, false);
  assert.equal(d.code, "GMAIL_CONNECTION");
  assert.equal(trace.authMatches.length, 0);
  assert.deepEqual(trace.commands, ["EHLO [127.0.0.1]"]);
  assert.equal(trace.bodies.length, 0);
});
test("No final response after body data: deadline closes the only session as uncertain; earlier timeout stays unsent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const h of ["rcpt", "final"] as const) {
    const { make, trace } = smtp({ hang: h });
    const r = sendGmailMail({ id, message }, get, make);
    for (let n = 0; n < 60; n++)
      await new Promise<void>((ok) => setImmediate(ok));
    assert.equal(trace.opts.length, 1);
    if (h === "final") assert.equal(trace.bodies.length, 1);
    else assert.equal(trace.commands.at(-1), "RCPT TO:<" + rcpt + ">");
    t.mock.timers.tick(31000);
    assert.equal((await r).state, h === "final" ? "uncertain" : "unsent");
    assert.equal(trace.opts.length, 1);
  }
});
test("An explicit 4xx/5xx SMTP refusal is unsent, never echoed or retried; positive other than 250 is ambiguous", async () => {
  for (const b of [
    { mail: "550 " + secret },
    { rcpt: "450 " + secret },
    { data: "554 " + secret },
    { final: "451 " + secret },
    { final: "554 " + secret },
  ]) {
    const { make, trace } = smtp(b);
    const r = await sendGmailMail({ id, message }, get, make);
    assert.equal(r.state, "unsent", JSON.stringify(b));
    assert.equal(r.code, "GMAIL_REJECTED", JSON.stringify(b));
    assert.equal(trace.opts.length, 1);
    assert.ok(!JSON.stringify(r).includes(secret));
    assert.equal(trace.bodies.length, b.final ? 1 : 0);
  }
  for (const b of [{ final: "251 " + secret }, { final: "2500 malformed" }]) {
    const { make, trace } = smtp(b);
    const r = await sendGmailMail({ id, message }, get, make);
    assert.equal(r.state, "uncertain");
    assert.equal(r.code, "GMAIL_UNKNOWN_HANDOFF");
    assert.equal(trace.opts.length, 1);
    assert.equal(trace.bodies.length, 1);
  }
});
test("Disconnect before body release is unsent, disconnect after DATA body with no final receipt is uncertain", async () => {
  for (const cut of ["mail", "rcpt", "data", "final"] as const) {
    const { make, trace } = smtp({ cut });
    const r = await sendGmailMail({ id, message }, get, make);
    assert.equal(r.state, cut === "final" ? "uncertain" : "unsent", cut);
    assert.equal(trace.opts.length, 1);
    assert.equal(trace.bodies.length, cut === "final" ? 1 : 0);
  }
});
test("Only exact job markers and canonical UUIDv4, never command/credentials/options or header injection; fail before vault", async () => {
  type Job = Parameters<typeof sendGmailMail>[0];
  const { make, trace } = smtp();
  let reads = 0,
    trap = 0;
  const creds = async () => {
    reads++;
    return get();
  };
  const wrong = id.replace("-4a45", "-5a45");
  for (const item of [
    null,
    {},
    Object.create({ id, message }),
    { id, message, to: rcpt },
    { id, message, subject: "other" },
    { id, message, cc: ["other"] },
    { id, message: message + "\r\n" },
    { id, message: message.slice(0, -1) + "F" },
    { id, message: message.replace(id, id.toUpperCase()) },
    { id, message: message.slice(0, -1) + "\n" },
    { id: wrong, message: message.replace(id, wrong) },
    {
      id,
      get message() {
        trap++;
        return message;
      },
    },
    Object.assign({ id, message }, { [Symbol()]: true }),
  ]) {
    const r = await sendGmailMail(item as Job, creds, make);
    assert.equal(r.code, "GMAIL_PAYLOAD");
  }
  assert.equal(reads, 0);
  assert.equal(trap, 0);
  assert.equal(trace.opts.length, 0);
});
test("Vault errors only reveal safe codes. Invalid addresses and secrets fail before opening a session", async () => {
  const { make, trace } = smtp();
  for (const c of [
    "GMAIL_LOCAL_ONLY",
    "GMAIL_OWNER_REQUIRED",
    "GMAIL_OWNER_MISMATCH",
    "GMAIL_SETUP_REQUIRED",
    "GMAIL_PRIVATE_STORAGE",
    "GMAIL_PASSWORD_FORMAT",
    "GMAIL_KEYCHAIN_DENIED",
    "GMAIL_KEYCHAIN_UNAVAILABLE",
    "GMAIL_SETUP_BUSY",
    "OTHER",
  ]) {
    const fake = async () => {
      throw Object.assign(new Error(secret), { code: c });
    };
    const r = await sendGmailMail({ id, message }, fake, make);
    const d = await diagnoseGmailMail(fake, make);
    const code = c === "OTHER" ? "GMAIL_CONFIG" : c;
    assert.equal(r.code, code);
    assert.equal(r.state, "unsent");
    assert.equal(d.code, code);
    assert.equal(d.ready, false);
    assert.ok(!JSON.stringify([r, d]).includes(secret));
  }
  for (const bad of [
    { address: "qa@other.invalid", appPassword },
    { address: "qa+x@gmail.com", appPassword },
    { address: "a..b@gmail.com", appPassword },
    { address: "a@gmail.com\n", appPassword },
    { address: "QA@gmail.com", appPassword },
    { address, appPassword: "tooShort" },
    { address, appPassword: "qa ".repeat(8) },
    { address, appPassword, sender: "other" },
  ]) {
    assert.equal(
      (await sendGmailMail({ id, message }, async () => bad, make)).code,
      "GMAIL_CONFIG",
    );
  }
  assert.equal(trace.opts.length, 0);
});
test("Late credentials cannot trigger any connection after timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { make, trace } = smtp();
  let done!: (v: { address: string; appPassword: string }) => void;
  const pending = sendGmailMail(
    { id, message },
    () =>
      new Promise((res) => {
        done = res;
      }),
    make,
  );
  await Promise.resolve();
  t.mock.timers.tick(13000);
  assert.equal((await pending).state, "unsent");
  done({ address, appPassword });
  await Promise.resolve();
  assert.equal(trace.opts.length, 0);
});

const selfAddress = GMAIL_OWNER;
const selfMessage = "AVMG1 JOB=" + id + " CHECK=" + "a".repeat(64);
const selfGet = async () => ({ address: selfAddress, appPassword }); // Synthetic credential only.
test("Self-mail uses exactly the authorized sender/sole recipient, and a distinct 117-byte marker, subject and Message-ID", async () => {
  const { make, trace } = smtp({}, selfAddress);
  assert.deepEqual(
    await sendGmailSelfMail({ id, message: selfMessage }, selfGet, make),
    { state: "submitted" },
  );
  assert.deepEqual(trace.commands, [
    "EHLO [127.0.0.1]",
    "AUTH PLAIN <redacted>",
    "MAIL FROM:<" + selfAddress + ">",
    "RCPT TO:<" + selfAddress + ">",
    "DATA",
  ]);
  assert.deepEqual(trace.authMatches, [true]);
  assert.equal(trace.opts.length, 1);
  assert.equal(trace.bodies.length, 1);
  const [headers, body] = trace.bodies[0].split("\r\n\r\n");
  assert.ok(
    headers.startsWith(
      "From: " +
        selfAddress +
        "\r\nTo: " +
        selfAddress +
        "\r\nSubject: AVM GMAIL JOB " +
        id +
        "\r\n",
    ),
  );
  assert.ok(headers.includes("\r\nMessage-ID: <avmg." + id + "@gmail.com>"));
  assert.ok(!/^([cb]cc|reply-to):/im.test(headers));
  assert.equal(body, selfMessage + "\r\n");
  assert.equal(Buffer.byteLength(body.slice(0, -2)), 117);
  assert.ok(!trace.bodies[0].includes(rcpt));
  assert.ok(!trace.bodies[0].includes(appPassword));
});
test("Self-mail: wrong authorized Gmail account (including dot variant) blocks send and diagnosis before SMTP; diagnostic with exact account never sends", async () => {
  const wrong = smtp();
  for (const a of [
    "another.qa@gmail.com",
    selfAddress.replace("avm", "av.m"),
    "fake.not.owner@gmail.com",
  ]) {
    const bad = async () => ({ address: a, appPassword });
    assert.equal(
      (await sendGmailSelfMail({ id, message: selfMessage }, bad, wrong.make))
        .code,
      "GMAIL_OWNER_MISMATCH",
    );
    assert.deepEqual(await diagnoseGmailSelfMail(bad, wrong.make), {
      ready: false,
      code: "GMAIL_OWNER_MISMATCH",
      stage: "GMAIL_SELF_SMTP_AUTH",
    });
  }
  assert.equal(wrong.trace.opts.length, 0);
  const { make, trace } = smtp({}, selfAddress);
  assert.deepEqual(await diagnoseGmailSelfMail(selfGet, make), {
    ready: true,
    code: "READY",
    stage: "GMAIL_SELF_SMTP_AUTH",
  });
  assert.deepEqual(trace.commands, [
    "EHLO [127.0.0.1]",
    "AUTH PLAIN <redacted>",
  ]);
  assert.deepEqual(trace.authMatches, [true]);
  assert.equal(trace.bodies.length, 0);
});
test("Neither route accepts the other's marker; malformed self body/UUID and extra addressing fail before vault", async () => {
  const { make, trace } = smtp();
  let reads = 0;
  const creds = async () => {
    reads++;
    return selfGet();
  };
  assert.equal(
    (await sendGmailMail({ id, message: selfMessage }, creds, make)).code,
    "GMAIL_PAYLOAD",
  );
  const wrongId = id.replace("-4a45", "-1a45");
  for (const j of [
    { id, message },
    { id, message: selfMessage + "\r\n" },
    { id, message: selfMessage.slice(0, -1) + "F" },
    { id, message: selfMessage.replace(id, id.toUpperCase()) },
    { id: wrongId, message: selfMessage.replace(id, wrongId) },
    { id, message: selfMessage, to: selfAddress },
    { id, message: selfMessage, sender: selfAddress },
    { id, message: selfMessage, cc: [rcpt] },
  ]) {
    assert.equal(
      (await sendGmailSelfMail(j, creds, make)).code,
      "GMAIL_SELF_PAYLOAD",
    );
  }
  assert.equal(reads, 0);
  assert.equal(trace.opts.length, 0);
});
test("Self-mail does not retry or try Dotmail: pre-DATA refusal unsent, post-DATA disconnect uncertain", async () => {
  for (const b of [{ data: "550 refused" }, { cut: "final" as const }]) {
    const { make, trace } = smtp(b, selfAddress);
    const r = await sendGmailSelfMail(
      { id, message: selfMessage },
      selfGet,
      make,
    );
    assert.equal(r.state, b.cut ? "uncertain" : "unsent");
    assert.equal(trace.opts.length, 1);
    assert.deepEqual(
      trace.commands.filter((s) => s.startsWith("RCPT TO:")),
      ["RCPT TO:<" + selfAddress + ">"],
    );
  }
});

const noticeMessage = "AVMN1 JOB=" + id + " CHECK=" + "d".repeat(64);
test("Dot-notice SMTP preserves only exact 117-byte marker, fixed sender to Dotmail, unique subject and Message-ID", async () => {
  const { make, trace } = smtp({}, selfAddress),
    job = { id, message: noticeMessage };
  const result = await sendGmailDotNotice(
    job,
    async () => {
      job.message = "mutated";
      return selfGet();
    },
    make,
  );
  assert.deepEqual(result, { state: "submitted" });
  assert.equal(trace.opts.length, 1);
  assert.deepEqual(trace.authMatches, [true]);
  assert.deepEqual(trace.commands, [
    "EHLO [127.0.0.1]",
    "AUTH PLAIN <redacted>",
    "MAIL FROM:<" + selfAddress + ">",
    "RCPT TO:<" + rcpt + ">",
    "DATA",
  ]);
  assert.equal(trace.bodies.length, 1);
  const [headers, body] = trace.bodies[0].split("\r\n\r\n");
  assert.ok(
    headers.startsWith(
      "From: " +
        selfAddress +
        "\r\nTo: " +
        rcpt +
        "\r\nSubject: AVM GMAIL NOTICE " +
        id +
        "\r\n",
    ),
  );
  assert.ok(headers.includes("\r\nMessage-ID: <avmn." + id + "@gmail.com>"));
  assert.ok(!/^([cb]cc|reply-to):/im.test(headers));
  assert.equal(body, noticeMessage + "\r\n");
  assert.equal(Buffer.byteLength(body.slice(0, -2)), 117);
  assert.ok(!trace.bodies[0].includes(appPassword));
});
test("Dot-notice requires exact same authorized owner before SMTP, with diagnostic restricted to AUTH", async () => {
  const wrong = smtp();
  for (const addr of [
    "another.qa@gmail.com",
    selfAddress.replace("avm", "av.m"),
    "fake.not.owner@gmail.com",
  ]) {
    const bad = async () => ({ address: addr, appPassword });
    assert.equal(
      (
        await sendGmailDotNotice(
          { id, message: noticeMessage },
          bad,
          wrong.make,
        )
      ).code,
      "GMAIL_OWNER_MISMATCH",
    );
    assert.deepEqual(await diagnoseGmailDotNotice(bad, wrong.make), {
      ready: false,
      code: "GMAIL_OWNER_MISMATCH",
      stage: "GMAIL_DOT_NOTICE_SMTP_AUTH",
    });
  }
  assert.equal(wrong.trace.opts.length, 0);
  const { make, trace } = smtp({}, selfAddress);
  assert.deepEqual(await diagnoseGmailDotNotice(selfGet, make), {
    ready: true,
    code: "READY",
    stage: "GMAIL_DOT_NOTICE_SMTP_AUTH",
  });
  assert.deepEqual(trace.commands, [
    "EHLO [127.0.0.1]",
    "AUTH PLAIN <redacted>",
  ]);
  assert.deepEqual(trace.authMatches, [true]);
  assert.equal(trace.bodies.length, 0);
});
test("No cross-protocol, arbitrary addressing or malformed wake marker ever opens SMTP or reads vault", async () => {
  const { make, trace } = smtp();
  let reads = 0;
  const creds = async () => {
    reads++;
    return selfGet();
  };
  assert.equal(
    (await sendGmailSelfMail({ id, message: noticeMessage }, creds, make)).code,
    "GMAIL_SELF_PAYLOAD",
  );
  assert.equal(
    (await sendGmailMail({ id, message: noticeMessage }, creds, make)).code,
    "GMAIL_PAYLOAD",
  );
  const wrongId = id.replace("-4a45", "-1a45");
  for (const j of [
    { id, message },
    { id, message: selfMessage },
    { id, message: noticeMessage + "\r\n" },
    { id, message: noticeMessage.slice(0, -1) + "F" },
    { id, message: noticeMessage.replace(id, id.toUpperCase()) },
    { id: wrongId, message: noticeMessage.replace(id, wrongId) },
    { id, message: noticeMessage, to: rcpt },
    { id, message: noticeMessage, recipient: selfAddress },
    { id, message: noticeMessage, sender: selfAddress },
    { id, message: noticeMessage, cc: [selfAddress] },
    { id, message: noticeMessage, subject: "AVM GMAIL JOB " + id },
  ]) {
    assert.equal(
      (await sendGmailDotNotice(j, creds, make)).code,
      "GMAIL_DOT_NOTICE_PAYLOAD",
    );
  }
  assert.equal(reads, 0);
  assert.equal(trace.opts.length, 0);
});
test("Wake notice uses one attempt only; refusal before DATA and uncertain post-DATA do not fall back", async () => {
  for (const b of [{ data: "550 refused" }, { cut: "final" as const }]) {
    const { make, trace } = smtp(b, selfAddress);
    const result = await sendGmailDotNotice(
      { id, message: noticeMessage },
      selfGet,
      make,
    );
    assert.equal(result.state, b.cut ? "uncertain" : "unsent");
    assert.equal(trace.opts.length, 1);
    assert.deepEqual(
      trace.commands.filter((s) => s.startsWith("RCPT TO:")),
      ["RCPT TO:<" + rcpt + ">"],
    );
  }
});

test("Portable synthetic identity never enables actual SMTP; reject before credential read", async () => {
  let called = 0;
  const trap = async () => {
    called++;
    return get();
  };
  for (const submit of [
    [sendGmailMail, message],
    [sendGmailSelfMail, selfMessage],
    [sendGmailDotNotice, noticeMessage],
  ] as const) {
    assert.equal(
      (await submit[0]({ id, message: submit[1] }, trap)).state,
      "unsent",
    );
  }
  for (const check of [
    diagnoseGmailMail,
    diagnoseGmailSelfMail,
    diagnoseGmailDotNotice,
  ])
    assert.equal((await check(trap)).ready, false);
  assert.equal(called, 0);
});

test("Unconfigured portable checkout is fail-closed before mail adapters, vault reads or OAuth", () => {
  const temp = mkdtempSync(join(tmpdir(), "avm-no-identity-"));
  try {
    const check = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
     import assert from "node:assert/strict";
     import {identityConfigured,DOT_ADDRESS,GMAIL_OWNER,GRAPH_OWNER} from "./server/identity.ts";
     import {sendGmailMail,sendGmailSelfMail,sendGmailDotNotice,diagnoseGmailDotNotice} from "./server/gmail-mail.ts";
     import {sendDotMail,diagnoseDotDraft,inspectDotDiagnosticDraft} from "./server/dot-mail.ts";
     import {sendGraphMail,diagnoseGraphMail} from "./server/graph-mail.ts";
     import {connectGraph,getVerifiedGraphBearer,graphConnectionPresent} from "./server/graph-auth.ts";
     assert.equal(identityConfigured,false);assert.deepEqual([DOT_ADDRESS,GMAIL_OWNER,GRAPH_OWNER],["","",""]);
     let attempted=0;const trap=()=>{attempted++;throw Error("Do not call");};
     const id="e4282cf5-f24e-4a45-8668-2018149d137b";
     const j=(p)=>({id,message:p+" JOB="+id+" CHECK="+"a".repeat(64)});
     const mail={enabled:true,ownerVerified:true,transport:"apple-mail",sender:"qa@example.invalid"};
     const adapter={platform:"darwin",mode:"local",exec:trap,capability:trap};
     for(const [run,prefix] of [[sendGmailMail,"AVM1"],[sendGmailSelfMail,"AVMG1"],[sendGmailDotNotice,"AVMN1"]])
       assert.equal((await run(j(prefix),trap,trap)).state,"unsent");
     assert.equal((await diagnoseGmailDotNotice(trap,trap)).ready,false);
     assert.equal((await sendDotMail(j("AVM1"),mail,adapter)).state,"unsent");
     assert.equal((await diagnoseDotDraft(mail,adapter)).ready,false);
     assert.equal((await inspectDotDiagnosticDraft(mail,11,adapter)).ready,false);
     assert.equal((await sendGraphMail(j("AVM1"),trap,trap)).state,"unsent");
     assert.equal((await diagnoseGraphMail(trap)).ready,false);
     assert.equal(graphConnectionPresent(process.env.AVM_DATA_DIR),false);
     await assert.rejects(getVerifiedGraphBearer(process.env.AVM_DATA_DIR,{fetch:trap}));
     await assert.rejects(connectGraph({dataDir:process.env.AVM_DATA_DIR,clientId:id,openBrowser:trap},{fetch:trap}));
     assert.equal(attempted,0);
   `,
      ],
      {
        cwd: fileURLToPath(new URL("../", import.meta.url)),
        env: {
          ...process.env,
          AVM_PORTABLE_TEST: "0",
          AVM_DATA_DIR: join(temp, "missing"),
          AVM_MODE: "local",
        },
        encoding: "utf8",
        timeout: 10000,
      },
    );
    assert.equal(check.status, 0, check.stderr);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
