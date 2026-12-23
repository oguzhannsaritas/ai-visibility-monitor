import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  deploymentConfig,
  authenticated,
  isLoopback,
  readReviews,
  readiness,
} from "../server/deployment.ts";
import { startApp } from "../server/app.ts";
test("Cloud fails closed: production cannot silently default to local or public unauthenticated bind", () => {
  assert.throws(() => deploymentConfig({ NODE_ENV: "production" }));
  assert.throws(() =>
    deploymentConfig({ NODE_ENV: "production", AVM_MODE: "local" }),
  );
  assert.throws(() =>
    deploymentConfig({ AVM_MODE: "local", AVM_BIND_HOST: "0.0.0.0" }),
  );
  assert.equal(deploymentConfig({}).bindHost, "127.0.0.1");
  assert.equal(isLoopback("172.17.0.1"), false);
});
test("Provider review is factual metadata only; recorded/expired reviews cannot switch on a live adapter", (t) => {
  const d = mkdtempSync(join(tmpdir(), "avm-preflight-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const f = join(d, "review.json");
  const entry = {
    platform: "claude",
    plan: "Local QA label",
    approvalReference: "internal-test-placeholder",
    workflow: "Example only, no real account",
    expiresOn: "2028-06-01",
  };
  writeFileSync(f, JSON.stringify([entry]));
  const rows = readReviews(f);
  const parsed = readiness(rows, Date.parse("2027-01-01"));
  assert.equal(parsed[0].review, "RECORDED_NOT_ACTIVATED");
  assert.ok(
    parsed.every((p) => !p.providerEnabled && p.adapter === "NOT_INSTALLED"),
  );
  assert.equal(readiness(rows, Date.parse("2029-01-01"))[0].review, "EXPIRED");
  writeFileSync(f, JSON.stringify([{ ...entry, token: "test" }]));
  assert.throws(() => readReviews(f));
  assert.throws(() => readReviews("relative.json"));
  assert.equal(readiness([])[0].review, "NOT_RECORDED");
});
test("Cloud: root and artifacts require credentials; cookie alone fails; same-origin writes and worker-only fixture remain isolated", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "avm-cloud-")),
    secret = randomBytes(36).toString("base64url"),
    f = join(dir, "operator"),
    web = join(dir, "web");
  mkdirSync(web);
  writeFileSync(
    join(web, "index.html"),
    "<!doctype html><title>Fixture</title>",
  );
  writeFileSync(f, secret);
  const access = deploymentConfig({ AVM_MODE: "cloud", AVM_PASSWORD_FILE: f }),
    auth = "Basic " + Buffer.from("operator:" + secret).toString("base64");
  assert.ok(authenticated(auth, access));
  assert.ok(!authenticated("Basic Zm9vOmJhcg==", access));
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  t.after(async () => {
    if (app) await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  app = await startApp({
    port: 0,
    access,
    file: join(dir, "db"),uiMode:"qa",
    workers: false,
    webDir: web,
  });
  const base = app.origin;
  const noAuth = await fetch(base);
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.headers.get("set-cookie"), null);
  assert.equal((await fetch(base + "/api/artifacts/fake")).status, 401);
  assert.equal((await fetch(base + "/healthz")).status, 200);
  assert.ok(
    (await (await fetch(base + "/fixture")).text()).includes(
      "/fixture/client.js",
    ),
  );
  const home = await fetch(base, { headers: { Authorization: auth } });
  assert.equal(home.status, 200);
  const cookie = home.headers.get("set-cookie")!.split(";")[0];
  assert.equal(
    (await fetch(base + "/api/state", { headers: { Cookie: cookie } })).status,
    401,
  );
  const h = { Authorization: auth, Cookie: cookie };
  const state = await (await fetch(base + "/api/state", { headers: h })).json();
  assert.equal(state.runtime.mode, "cloud");
  assert.equal(state.providers.length, 3);
  assert.ok(
    state.providers.every(
      (x: { providerEnabled: boolean }) => !x.providerEnabled,
    ),
  );
  const bad = await fetch(base + "/api/prompts", {
    method: "POST",
    headers: {
      ...h,
      "Content-Type": "application/json",
      "X-AVM-Request": "local",
      Origin: "https://invalid.example",
    },
    body: "{}",
  });
  assert.equal(bad.status, 403);
  const locked = await fetch(base + "/api/accounts", {
    method: "POST",
    headers: {
      ...h,
      "Content-Type": "application/json",
      "X-AVM-Request": "local",
    },
    body: JSON.stringify({ platform: "claude", label: "test" }),
  });
  assert.equal(locked.status, 403);
});
