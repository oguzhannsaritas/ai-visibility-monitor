import test from "node:test";
import assert from "node:assert/strict";
import { sendGraphMail, diagnoseGraphMail } from "../server/graph-mail.ts";
import { DOT_ADDRESS, PORTABLE_TEST_MODE } from "../server/identity.ts";
assert.equal(PORTABLE_TEST_MODE, true, "Use AVM_PORTABLE_TEST=1");
const id = "12345678-9abc-4def-8abc-123456789abc";
const marker = "AVM1 JOB=" + id + " CHECK=" + "f".repeat(64);
const endpoint = "https://graph.microsoft.com/v1.0/me/sendMail";
const token = "synthetic-qa-token";
const job = () => ({ id, message: marker });
const okBearer = async () => token;
const detail = "PRIVATE_PROVIDER_DETAIL";
type Fetch = typeof globalThis.fetch;

test("Graph /me/sendMail: one 202 to the fixed recipient with the exact minimal, text-only payload", async () => {
  const seen: string[] = [];
  const result = await sendGraphMail(
    job(),
    async () => {
      seen.push("identity");
      return token;
    },
    async (url, opts) => {
      seen.push("transport");
      assert.equal(url, endpoint);
      assert.equal(opts?.method, "POST");
      assert.equal(opts.redirect, "error");
      assert.equal(opts.cache, "no-store");
      assert.equal(opts.credentials, "omit");
      assert.equal(opts.referrerPolicy, "no-referrer");
      assert.ok(opts.signal instanceof AbortSignal);
      assert.deepEqual(opts.headers, {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      });
      assert.deepEqual(JSON.parse(String(opts.body)), {
        message: {
          subject: "AVM JOB " + id,
          body: { contentType: "Text", content: marker },
          toRecipients: [{ emailAddress: { address: DOT_ADDRESS } }],
        },
      });
      assert.equal(
        Buffer.byteLength(JSON.parse(String(opts.body)).message.body.content),
        116,
      );
      assert.ok(!String(opts.body).includes(token));
      return new Response(null, { status: 202 });
    },
  );
  assert.deepEqual(seen, ["identity", "transport"]);
  assert.deepEqual(result, { state: "submitted" });
});

test("Input must have exactly id + 116 ASCII bytes, matching canonical UUIDv4 in both locations", async () => {
  const j = job(),
    v1 = id.replace("-4def-", "-1def-");
  type Job = Parameters<typeof sendGraphMail>[0];
  const bad: unknown[] = [
    null,
    [],
    { ...j, recipient: "nobody@example.invalid" },
    { ...j, accountLabel: "qa" },
    { ...j, subject: "other" },
    { ...j, cc: [] },
    { ...j, id: v1, message: marker.replace(id, v1) },
    {
      ...j,
      id: id.toUpperCase(),
      message: marker.replace(id, id.toUpperCase()),
    },
    { ...j, id: id.replace("8abc", "7abc") },
    { ...j, message: marker.toUpperCase() },
    { ...j, message: marker + "\n" },
    { ...j, message: marker.slice(0, -1) },
    { ...j, message: marker.replace(" CHECK=", " check=") },
    { ...j, message: marker.slice(0, -1) + "ş" },
    { ...j, message: marker.replace("12345678", "12345679") },
    { ...j, message: marker.slice(0, -1) + "g" },
    { ...j, [Symbol("extra")]: 0 },
    {
      id,
      get message() {
        throw new Error(detail);
      },
    },
  ];
  let identity = 0,
    end = 0;
  for (const input of bad) {
    const r = await sendGraphMail(
      input as Job,
      async () => {
        identity++;
        return token;
      },
      async () => {
        end++;
        return new Response(null, { status: 202 });
      },
    );
    assert.equal(r.state, "unsent");
    assert.equal(r.code, "GRAPH_PAYLOAD");
    assert.ok(!JSON.stringify(r).includes(detail));
  }
  assert.equal(identity, 0);
  assert.equal(end, 0);
});

test("Owner or scope check fails before any send; trusted error classes are mapped, raw auth data is not returned", async (t) => {
  let sends = 0;
  const neverFetch: Fetch = async () => {
    sends++;
    throw Error(detail);
  };
  t.mock.method(globalThis, "fetch", neverFetch);
  for (const raw of [
    "GRAPH_OWNER_MISMATCH",
    "GRAPH_AUTH_REQUIRED",
    "GRAPH_SCOPE",
    "GRAPH_AUTH_UNAVAILABLE",
    "secret-code-unknown",
  ]) {
    const verified = async () => {
      throw Object.assign(new Error(detail + token), { code: raw });
    };
    const want = raw === "secret-code-unknown" ? "GRAPH_AUTH" : raw;
    const d = await diagnoseGraphMail(verified),
      o = await sendGraphMail(job(), verified, neverFetch);
    assert.deepEqual(d, { ready: false, code: want, stage: "GRAPH_ACCOUNT" });
    assert.equal(o.state, "unsent");
    assert.equal(o.code, want);
    assert.ok(!JSON.stringify([d, o]).includes(detail));
    assert.ok(!JSON.stringify([d, o]).includes(token));
  }
  for (const t of ["", "Bearer " + token, token + "\n", "x".repeat(32769)]) {
    assert.equal(
      (await sendGraphMail(job(), async () => t, neverFetch)).state,
      "unsent",
    );
  }
  assert.deepEqual(await diagnoseGraphMail(okBearer), {
    ready: true,
    code: "READY",
    stage: "GRAPH_ACCOUNT",
  });
  assert.equal(
    sends,
    0,
    "diagnosis never tests /sendMail, even when successful",
  );
});

test("Known refusal vs ambiguous handoff: no retry, no response body, secrets or raw errors reflected", async () => {
  for (const [status, want, code] of [
    [400, "unsent", "GRAPH_REQUEST"],
    [401, "unsent", "GRAPH_AUTH"],
    [403, "unsent", "GRAPH_PERMISSION"],
    [404, "unsent", "GRAPH_MAILBOX"],
    [415, "unsent", "GRAPH_REQUEST"],
    [429, "unsent", "GRAPH_THROTTLED"],
    [200, "uncertain", "GRAPH_UNKNOWN_HANDOFF"],
    [201, "uncertain", "GRAPH_UNKNOWN_HANDOFF"],
    [204, "uncertain", "GRAPH_UNKNOWN_HANDOFF"],
    [301, "uncertain", "GRAPH_UNKNOWN_HANDOFF"],
    [307, "uncertain", "GRAPH_UNKNOWN_HANDOFF"],
    [408, "uncertain", "GRAPH_UNKNOWN_HANDOFF"],
    [409, "uncertain", "GRAPH_UNKNOWN_HANDOFF"],
    [500, "uncertain", "GRAPH_UNKNOWN_HANDOFF"],
    [503, "uncertain", "GRAPH_UNKNOWN_HANDOFF"],
  ] as const) {
    let calls = 0;
    const r = await sendGraphMail(job(), okBearer, async () => {
      calls++;
      const res = new Response(status === 204 ? null : detail + token, {
        status,
        headers: {
          location: "https://example.invalid/" + detail,
          "retry-after": "0",
        },
      });
      res.text = async () => {
        assert.fail("must not read provider error body");
      };
      res.json = async () => {
        assert.fail("must not parse provider body");
      };
      return res;
    });
    assert.deepEqual([r.state, r.code, calls], [want, code, 1]);
    assert.ok(!JSON.stringify(r).includes(detail));
    assert.ok(!JSON.stringify(r).includes(token));
  }
  for (const err of [
    Error(detail),
    new DOMException(detail, "TimeoutError"),
    new DOMException(detail, "AbortError"),
  ]) {
    let n = 0;
    const r = await sendGraphMail(job(), okBearer, async () => {
      n++;
      throw err;
    });
    assert.equal(r.state, "uncertain");
    assert.equal(n, 1);
    assert.ok(!JSON.stringify(r).includes(detail));
  }
});

test("Redirected 202 is not accepted; identity is resolved before the immutable request is submitted", async () => {
  let n = 0;
  const input = job();
  const res = await sendGraphMail(
    input,
    async () => {
      input.message = "changed input";
      return token;
    },
    async (url, opts) => {
      n++;
      assert.equal(url, endpoint);
      assert.equal(JSON.parse(String(opts?.body)).message.body.content, marker);
      const r = new Response(null, { status: 202 });
      Object.defineProperty(r, "redirected", { value: true });
      return r;
    },
  );
  assert.equal(n, 1);
  assert.equal(res.state, "uncertain");
});

test("An expired identity check stops even if the original promise later resolves", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let done!: (s: string) => void,
    calls = 0;
  const auth = new Promise<string>((resolve) => {
    done = resolve;
  });
  const pending = sendGraphMail(
    job(),
    () => auth,
    async () => {
      calls++;
      return new Response(null, { status: 202 });
    },
  );
  await Promise.resolve();
  t.mock.timers.tick(20000);
  const r = await pending;
  assert.equal(r.state, "unsent");
  assert.equal(r.code, "GRAPH_AUTH_UNAVAILABLE");
  done(token);
  await Promise.resolve();
  assert.equal(calls, 0);
});

test("Synthetic Graph owner cannot trigger the actual fetch transport", async () => {
  let called = 0;
  const r = await sendGraphMail(job(), async () => {
    called++;
    return okBearer();
  });
  assert.equal(r.state, "unsent");
  assert.equal(r.code, "GRAPH_AUTH_REQUIRED");
  assert.equal(called, 0);
});
