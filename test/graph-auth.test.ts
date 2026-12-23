import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { request } from "node:http";
import {
  mkdtempSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  chmodSync,
  statSync,
  lstatSync,
  symlinkSync,
  unlinkSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PORTABLE_TEST_MODE } from "../server/identity.ts";
import {
  connectGraph,
  graphConnectionPresent,
  getVerifiedGraphBearer,
  GraphAuthError,
  GRAPH_OWNER,
} from "../server/graph-auth.ts";

const cid = "abcdef12-1111-4111-8111-abcdef123456";
const tokenUrl =
    "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
  meUrl = "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName";
const grant = {
  token_type: "Bearer",
  scope: "Mail.Send User.Read",
  access_token: "fake-access",
  refresh_token: "fake-refresh",
};
const pkce = (v: string) => createHash("sha256").update(v).digest("base64url");
function tmp() {
  const d = mkdtempSync(join(realpathSync(tmpdir()), "avm-graph-test-"));
  chmodSync(d, 0o700);
  return d;
}
const json = (v: unknown, code = 200) =>
  new Response(JSON.stringify(v), { status: code });
const expected = (code: string) => (e: unknown) =>
  e instanceof GraphAuthError && e.code === code && e.message === code;
type Fake = (url: string, init: RequestInit) => Promise<Response> | Response;
const mock =
  (fn: Fake): typeof fetch =>
  async (url, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.credentials, "omit");
    assert(init?.signal);
    assert([tokenUrl, meUrl].includes(String(url)));
    return fn(String(url), init!);
  };
// HTTP request is to the transient test server only. The browser and Microsoft endpoints are never contacted.
function cb(
  url: string,
  override?: { host?: string; path?: string; method?: string },
): Promise<number> {
  const u = new URL(url);
  assert.equal(u.hostname, "localhost");
  return new Promise((ok, no) => {
    const r = request(
      {
        hostname: "127.0.0.1",
        port: Number(u.port),
        headers: { host: override?.host ?? u.host },
        method: override?.method ?? "GET",
        path: override?.path ?? u.pathname + u.search,
      },
      (res) => {
        res.resume();
        res.on("end", () => ok(res.statusCode ?? 0));
      },
    );
    r.once("error", no);
    r.end();
  });
}
function callback(login: string) {
  const q = new URL(login).searchParams,
    u = new URL(q.get("redirect_uri")!);
  u.searchParams.set("code", "fake-one-time-code");
  u.searchParams.set("state", q.get("state")!);
  return u;
}
const open = async (login: string) => {
  assert.equal(await cb(callback(login).href), 200);
};
assert.equal(PORTABLE_TEST_MODE, true, "Use AVM_PORTABLE_TEST=1");
const fixtureMe = {
  mail: GRAPH_OWNER,
  userPrincipalName: "different@example.test",
};
async function setup(d: string) {
  await connectGraph(
    { clientId: cid, dataDir: d, openBrowser: open },
    { fetch: mock((url) => json(url === meUrl ? fixtureMe : grant)) },
  );
}

test("personal Microsoft PKCE, exact host/path/state and one auth code exchange; no raw code, access token, verifier or state on disk", async () => {
  const d = tmp();
  let challenge = "",
    redirect = "",
    attempts: number[] = [];
  const calls: string[] = [];
  let flushed!: () => void;
  const browserDone = new Promise<void>((ok) => {
    flushed = ok;
  });
  try {
    assert.equal(graphConnectionPresent(d), false);
    const f = mock((url, init) => {
      calls.push(url);
      if (url === tokenUrl) {
        assert.equal(init.method, "POST");
        const p = init.body as URLSearchParams;
        assert.equal(p.get("grant_type"), "authorization_code");
        assert.equal(p.get("client_id"), cid);
        assert.equal(pkce(p.get("code_verifier")!), challenge);
        assert.equal(p.get("redirect_uri"), redirect);
        assert.equal(p.get("code"), "fake-one-time-code");
        assert.equal(p.has("client_secret"), false);
        return json(grant);
      }
      assert.equal(
        new Headers(init.headers).get("authorization"),
        "Bearer " + grant.access_token,
      );
      return json(fixtureMe);
    });
    await connectGraph(
      {
        clientId: cid,
        dataDir: d,
        openBrowser: async (login) => {
          const u = new URL(login);
          assert.equal(
            u.origin + u.pathname,
            "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
          );
          const q = u.searchParams;
          assert.equal(q.get("response_type"), "code");
          assert.equal(q.get("code_challenge_method"), "S256");
          assert.deepEqual(q.get("scope")?.split(" ").sort(), [
            "https://graph.microsoft.com/Mail.Send",
            "https://graph.microsoft.com/User.Read",
            "offline_access",
          ]);
          assert.equal(q.get("prompt"), "select_account");
          challenge = q.get("code_challenge")!;
          redirect = q.get("redirect_uri")!;
          assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
          const actual = callback(login),
            bad = new URL(actual);
          bad.searchParams.set("state", "no");
          attempts = [
            await cb(actual.href, { host: "not-localhost.test" }),
            await cb(actual.href, { method: "POST" }),
            await cb(actual.href, { path: "/wrong" + actual.search }),
            await cb(bad.href),
          ];
          bad.searchParams.set("state", q.get("state")!);
          bad.searchParams.append("code", "second");
          attempts.push(await cb(bad.href), await cb(actual.href));
          flushed();
        },
      },
      { fetch: f },
    );
    await browserDone;
    assert.deepEqual(attempts, [400, 400, 400, 400, 400, 200]);
    assert.deepEqual(calls, [tokenUrl, meUrl]);
    assert.deepEqual(readdirSync(join(d, "graph")), ["connection.json"]);
    const file = join(d, "graph", "connection.json");
    assert.equal(statSync(join(d, "graph")).mode & 0o777, 0o700);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const v = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(Object.keys(v).sort(), [
      "clientId",
      "owner",
      "refreshToken",
      "v",
      "verifiedAt",
    ]);
    assert.equal(v.refreshToken, grant.refresh_token);
    assert(!readFileSync(file, "utf8").includes(grant.access_token));
    assert(graphConnectionPresent(d));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
test("every bearer issuance refreshes and calls /me even with valid cache; scoped grants, rotation and primary address take precedence over UPN", async () => {
  const d = tmp();
  let n = 0;
  const seen: string[] = [];
  let identity: Record<string, unknown> = {
    mail: null,
    userPrincipalName: GRAPH_OWNER.toUpperCase(),
  };
  let scopes = "https://graph.microsoft.com/User.Read Mail.Send";
  const f = mock((url, init) => {
    seen.push(url);
    if (url === tokenUrl) {
      const params = init.body as URLSearchParams;
      assert.equal(params.get("grant_type"), "refresh_token");
      n++;
      return json({
        ...grant,
        access_token: "new-" + n,
        refresh_token: "rotate-" + n,
        scope: scopes,
      });
    }
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Bearer new-" + n,
    );
    return json(identity);
  });
  try {
    await setup(d);
    assert.equal(await getVerifiedGraphBearer(d, { fetch: f }), "new-1");
    const file = join(d, "graph", "connection.json");
    assert.equal(
      JSON.parse(readFileSync(file, "utf8")).refreshToken,
      "rotate-1",
    );
    identity = { mail: "wrong@example.test", userPrincipalName: GRAPH_OWNER };
    await assert.rejects(
      getVerifiedGraphBearer(d, { fetch: f }),
      expected("GRAPH_OWNER_MISMATCH"),
    );
    assert.equal(
      JSON.parse(readFileSync(file, "utf8")).refreshToken,
      "rotate-1",
    );
    identity = {
      mail: GRAPH_OWNER,
      userPrincipalName: "different@example.test",
    };
    assert.equal(await getVerifiedGraphBearer(d, { fetch: f }), "new-3");
    scopes = "User.Read";
    await assert.rejects(
      getVerifiedGraphBearer(d, { fetch: f }),
      expected("GRAPH_SCOPE"),
    );
    assert.deepEqual(seen, [
      tokenUrl,
      meUrl,
      tokenUrl,
      meUrl,
      tokenUrl,
      meUrl,
      tokenUrl,
    ]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
test("fail closed for account/consent/reply errors; no requests on declined/invalid start; TTL; fake identities never saved", async () => {
  const d = tmp();
  let count = 0,
    now = Date.now();
  try {
    await assert.rejects(
      connectGraph({ dataDir: d, clientId: "bad", openBrowser: open }),
      expected("GRAPH_INVALID_CLIENT"),
    );
    await assert.rejects(
      connectGraph(
        {
          dataDir: d,
          clientId: cid,
          openBrowser: async (login) => {
            const u = callback(login);
            u.searchParams.delete("code");
            u.searchParams.set("error", "access_denied");
            await cb(u.href);
          },
        },
        {
          fetch: mock(() => {
            count++;
            return json({});
          }),
        },
      ),
      expected("GRAPH_AUTH_DECLINED"),
    );
    await assert.rejects(
      connectGraph(
        {
          dataDir: d,
          clientId: cid,
          openBrowser: async (login) => {
            const u = callback(login);
            now += 101;
            assert.equal(await cb(u.href), 400);
          },
        },
        {
          ttlMs: 100,
          now: () => now,
          fetch: mock(() => {
            count++;
            return json({});
          }),
        },
      ),
      expected("GRAPH_AUTH_TIMEOUT"),
    );
    assert.equal(count, 0);
    await assert.rejects(
      connectGraph(
        { dataDir: d, clientId: cid, openBrowser: open },
        {
          fetch: mock((url) =>
            json(
              url === tokenUrl
                ? grant
                : {
                    mail: "other@example.test",
                    userPrincipalName: GRAPH_OWNER,
                  },
            ),
          ),
        },
      ),
      expected("GRAPH_OWNER_MISMATCH"),
    );
    await assert.rejects(
      connectGraph(
        { dataDir: d, clientId: cid, openBrowser: open },
        { fetch: mock(() => json({ ...grant, refresh_token: undefined })) },
      ),
      expected("GRAPH_AUTH_REQUIRED"),
    );
    await assert.rejects(
      connectGraph(
        { dataDir: d, clientId: cid, openBrowser: open },
        {
          fetch: mock(() => json({ error_description: "MUST_NOT_LEAK" }, 503)),
        },
      ),
      expected("GRAPH_AUTH_UNAVAILABLE"),
    );
    assert.equal(graphConnectionPresent(d), false);
    assert.deepEqual(readdirSync(join(d, "graph")), []);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
test("key material never read through symlinks/hardly private files or incorrect directory; status has no network and an in-use lock cannot be stolen", async () => {
  const d = tmp();
  let calls = 0;
  const never = {
    fetch: mock(() => {
      calls++;
      return json(grant);
    }),
  };
  try {
    await setup(d);
    const graph = join(d, "graph"),
      state = join(graph, "connection.json");
    const lock = join(graph, ".lock");
    writeFileSync(lock, "", { mode: 0o600 });
    await assert.rejects(
      getVerifiedGraphBearer(d, never),
      expected("GRAPH_AUTH_BUSY"),
    );
    unlinkSync(lock);
    chmodSync(state, 0o644);
    assert(!graphConnectionPresent(d));
    await assert.rejects(
      getVerifiedGraphBearer(d, never),
      expected("GRAPH_PRIVATE_STORAGE"),
    );
    unlinkSync(state);
    writeFileSync(join(d, "outside"), "do-not-read", { mode: 0o600 });
    symlinkSync(join(d, "outside"), state);
    assert(!graphConnectionPresent(d));
    await assert.rejects(
      getVerifiedGraphBearer(d, never),
      expected("GRAPH_PRIVATE_STORAGE"),
    );
    unlinkSync(state);
    chmodSync(graph, 0o755);
    await assert.rejects(
      getVerifiedGraphBearer(d, never),
      expected("GRAPH_PRIVATE_STORAGE"),
    );
    rmSync(graph, { recursive: true });
    mkdirSync(join(d, "other"), { mode: 0o700 });
    symlinkSync(join(d, "other"), graph);
    assert(lstatSync(graph).isSymbolicLink());
    assert(!graphConnectionPresent(d));
    await assert.rejects(
      getVerifiedGraphBearer(d, never),
      expected("GRAPH_PRIVATE_STORAGE"),
    );
    assert.equal(calls, 0);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("Portable synthetic identity disallows default Microsoft auth or browser before any private filesystem access", async () => {
  let called = 0;
  const d = tmp();
  try {
    await assert.rejects(
      connectGraph({
        dataDir: d,
        clientId: cid,
        openBrowser: () => {
          called++;
        },
      }),
      expected("GRAPH_AUTH_REQUIRED"),
    );
    await assert.rejects(
      getVerifiedGraphBearer(d),
      expected("GRAPH_AUTH_REQUIRED"),
    );
    assert.equal(called, 0);
    assert.deepEqual(readdirSync(d), []);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
