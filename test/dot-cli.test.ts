import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import png from "pngjs";
import { startApp } from "../server/app.ts";

const root = fileURLToPath(new URL("../", import.meta.url)),
  script = join(root, "scripts", "dot-job.mjs");
function cli(
  port: number,
  args: string[],
  input?: unknown,
  env: Record<string, string> = {},
): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [script, ...args], {
      cwd: root,
      env: { AVM_PORT: String(port), AVM_PORTABLE_TEST:"1", ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "",
      err = "";
    const timeout = setTimeout(() => p.kill(), 10000);
    p.stdout.on("data", (b) => {
      out += b.toString("utf8");
    });
    p.stderr.on("data", (b) => {
      err += b.toString("utf8");
    });
    p.on("error", reject);
    p.on("close", (code) => {
      clearTimeout(timeout);
      resolve({ code, out, err });
    });
    p.stdin.on("error", () => {});
    p.stdin.end(input === undefined ? "" : JSON.stringify(input));
  });
}
for (const cloud of [false, true])
  test(
    "local Dot CLI / real app / " +
      (cloud ? "ephemeral cloud auth" : "local session"),
    async () => {
      const secret = randomBytes(36).toString("base64url"),
        user = "qa-user",
        passDir = cloud ? mkdtempSync(join(root, "test", ".avm-cli-")) : null;
      let app: Awaited<ReturnType<typeof startApp>> | undefined;
      try {
        const env: Record<string, string> = {};
        if (passDir) {
          const file = join(passDir, "temporary-test-only");
          writeFileSync(file, secret, { mode: 0o600 });
          env.AVM_CLOUD_USER = user;
          env.AVM_PASSWORD_FILE = file;
        }
        const digest = createHash("sha256")
          .update(user + ":" + secret)
          .digest();
        app = await startApp({
          file: ":memory:",
          workers: false,
          port: 0,
          webDir: join(root, "web"),
          dotChatUrl: "https://chatgpt.com/dots?id=TEST_ONLY",
          ...(cloud
            ? {
                access: {
                  mode: "cloud",
                  bindHost: "127.0.0.1",
                  operator: user,
                  expectedDigest: digest,
                },
              }
            : {}),
        });
        const { origin } = app;
        const port = Number(new URL(origin).port);
        const auth: Record<string, string> = cloud
          ? {
              authorization:
                "Basic " + Buffer.from(user + ":" + secret).toString("base64"),
            }
          : {};
        const bootstrap = await fetch(origin + "/", { headers: auth });
        assert.equal(bootstrap.status, 200);
        const cookie = bootstrap.headers
          .getSetCookie()
          .find((s) => s.startsWith("avm_pilot="))!
          .split(";")[0];
        const headers = {
          ...auth,
          cookie,
          "content-type": "application/json",
          "x-avm-request": "local",
          origin,
        };
        const schema = {
          platform: "claude",
          accountLabel: "Test hesap etiketi",
          promptText: "  Değişmez soru?\nİkinci satır.  ",
        };
        const make = async () => {
          const response = await fetch(origin + "/api/dot-jobs", {
            method: "POST",
            headers,
            body: JSON.stringify({ ...schema, requestKey: randomUUID() }),
          });
          assert.equal(response.status, 201);
          return (await response.json()).job.id as string;
        };
        const id = await make(),
          id2 = await make();
        const inspect = await cli(port, ["get", id], undefined, env);
        assert.equal(inspect.code, 0, inspect.err);
        const info = JSON.parse(inspect.out).job;
        assert.equal(info.id, id);
        assert.equal(info.status, "pending");
        for (const [k, v] of Object.entries(schema)) assert.equal(info[k], v);
        assert.ok(
          !inspect.out.includes("chatgpt.com/dots") &&
            !inspect.out.includes(cookie) &&
            !inspect.out.includes(secret),
        );
        const picture = png.PNG.sync
          .write(
            Object.assign(new png.PNG({ width: 8, height: 8 }), {
              data: Buffer.alloc(8 * 8 * 4, 255),
            }),
          )
          .toString("base64");
        const answer = "Sadece geçici köprü testindeki ham yanıt.";
        const data = {
          answerText: answer,
          webSearch: "UNKNOWN",
          observedModel: null,
          capturedAt: new Date().toISOString(),
          permissionConfirmed: true,
          screenshots: [{ mime: "image/png", dataBase64: picture }],
        };
        const denied = await cli(
          port,
          ["complete", id],
          { ...data, permissionConfirmed: false },
          env,
        );
        assert.equal(denied.code, 1);
        assert.equal(JSON.parse(denied.err).code, "PERMISSION");
        const completed = await cli(port, ["complete", id], data, env);
        assert.equal(completed.code, 0, completed.err);
        const receipt = JSON.parse(completed.out).job;
        assert.equal(receipt.id, id);
        assert.equal(receipt.status, "completed");
        assert.match(receipt.resultId, /^[0-9a-f-]{36}$/i);
        for (const s of [answer, picture, cookie, secret, schema.promptText])
          assert.ok(!completed.out.includes(s));
        const retry = await cli(port, ["complete", id], data, env);
        assert.deepEqual(JSON.parse(retry.out).job, receipt);
        const blocked = await cli(
          port,
          ["block", id2],
          { reason: "Test için erişim doğrulanmadı." },
          env,
        );
        assert.equal(blocked.code, 0, blocked.err);
        assert.deepEqual(JSON.parse(blocked.out).job, {
          id: id2,
          status: "blocked",
        });
        const bad = await cli(
          port,
          ["block", id],
          { reason: "Kapalı iş" },
          env,
        );
        assert.equal(bad.code, 1);
        assert.equal(JSON.parse(bad.err).status, 409);
        if (cloud) {
          const noauth = await cli(port, ["get", id]);
          assert.equal(noauth.code, 1);
          assert.equal(JSON.parse(noauth.err).status, 401);
        }
      } finally {
        try {
          await app?.close();
        } finally {
          if (passDir) rmSync(passDir, { recursive: true, force: true });
        }
      }
    },
  );
test("invalid target/input is rejected before any connection; redirects never carry secrets or lead to another request", async () => {
  let hit = 0;
  const srv = createServer((_req, res) => {
    hit++;
    res
      .writeHead(302, {
        location: "/do-not-follow",
        "set-cookie": "sensitive-test-marker=1",
      })
      .end("sensitive-test-marker");
  });
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const target = srv.address();
  assert.ok(target && typeof target !== "string");
  const port = target.port,
    id = randomUUID();
  try {
    const invalid = await cli(port, ["get", "../api/state"]);
    assert.equal(invalid.code, 1);
    assert.equal(hit, 0);
    const fields = await cli(port, ["complete", id], {
      permissionConfirmed: true,
      password: "private-test-value",
    });
    assert.equal(fields.code, 1);
    assert.equal(hit, 0);
    assert.ok(!fields.err.includes("private-test-value"));
    const badPort = await cli(port, ["get", id], undefined, {
      AVM_PORT: "http://example.invalid/",
    });
    assert.equal(badPort.code, 1);
    assert.equal(hit, 0);
    const redirect = await cli(port, ["get", id]);
    assert.equal(redirect.code, 1);
    assert.equal(JSON.parse(redirect.err).code, "REDIRECT");
    assert.equal(hit, 1);
    assert.ok(!redirect.err.includes("sensitive-test-marker"));
  } finally {
    await new Promise<void>((ok) => {
      srv.closeAllConnections();
      srv.close(() => ok());
    });
  }
});

test("get only exposes canonical local mail marker + allowed state; chat jobs remain readable", async () => {
  const id = randomUUID(),
    marker = "97a0".repeat(16);
  const job = {
    id,
    status: "pending",
    platform: "claude",
    accountLabel: "Synthetic QA",
    promptText: "Yerel örnek soru.",
  };
  type Envelope = {
    job: Record<string, unknown>;
    mailMarker?: unknown;
    mailBody?: unknown;
  };
  let envelope: Envelope = { job },
    methods: string[] = [];
  const mock = createServer((req, res) => {
    methods.push(req.method || "");
    if (req.url === "/")
      return res
        .writeHead(200, {
          "set-cookie":
            "avm_pilot=" +
            "q".repeat(48) +
            "; Path=/; HttpOnly; SameSite=Strict",
        })
        .end();
    if (req.url !== "/api/dot-jobs/" + id) return res.writeHead(404).end();
    return res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(envelope));
  });
  mock.listen(0, "127.0.0.1");
  await once(mock, "listening");
  const addr = mock.address();
  assert.ok(addr && typeof addr !== "string");
  try {
    const get = () => cli(addr.port, ["get", id]);
    for (const state of ["submitting", "submitted", "unsent", "uncertain"]) {
      envelope = {
        job: { ...job, mailStatus: state },
        mailMarker: marker,
        mailBody: "private-ignored-content",
      };
      const r = await get();
      assert.equal(r.code, 0, r.err);
      const out = JSON.parse(r.out).job;
      assert.equal(out.mailMarker, marker);
      assert.equal(out.mailStatus, state);
      assert.equal(out.promptText, job.promptText);
      assert.ok(!r.out.includes("private-ignored-content"));
    }
    for (const state of ["completed", "blocked"]) {
      envelope = {
        job: { ...job, status: state, mailStatus: "submitted" },
        mailMarker: marker,
      };
      const r = await get();
      assert.equal(JSON.parse(r.out).job.status, state); // history is readable, never executes.
    }
    for (const optional of [{}, { mailMarker: null }]) {
      envelope = { job: { ...job, mailStatus: null }, ...optional };
      const r = await get();
      assert.equal(r.code, 0, r.err);
      const out = JSON.parse(r.out).job;
      assert.equal(out.mailMarker, undefined);
      assert.equal(out.mailStatus, undefined);
    }
    for (const v of [
      "",
      marker.slice(1),
      marker.toUpperCase(),
      marker + "\n",
      "a".repeat(63) + "z",
      42,
    ]) {
      envelope = { job, mailMarker: v };
      const r = await get();
      assert.equal(r.code, 1);
      assert.equal(JSON.parse(r.err).code, "RESPONSE");
    }
    for (const v of ["mailed", "SUBMITTED", true]) {
      envelope = { job: { ...job, mailStatus: v }, mailMarker: marker };
      const r = await get();
      assert.equal(r.code, 1);
      assert.equal(JSON.parse(r.err).code, "RESPONSE");
    }
    envelope = {
      job: { ...job, mailMarker: "b".repeat(64) },
      mailMarker: marker,
    };
    assert.equal((await get()).code, 1);
    assert.ok(methods.every((x) => x === "GET"));
  } finally {
    await new Promise<void>((ok) => {
      mock.closeAllConnections();
      mock.close(() => ok());
    });
  }
});
