// Genuine web -> app HTTP endpoint -> persistent queue -> isolated Chrome -> DB -> UI.
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { chromium } from "playwright-core";
import { startApp } from "../server/app.ts";
import { deploymentConfig } from "../server/deployment.ts";
const testDir = mkdtempSync(join(tmpdir(), "avm-e2e-"));
const browserPath =
  process.env.AVM_CHROME_PATH ||
  [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    chromium.executablePath(),
  ].find(existsSync);
if (!browserPath) throw Error("Chrome bulunamadı. AVM_CHROME_PATH tanımlayın.");
let app: Awaited<ReturnType<typeof startApp>> | undefined;
let b: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  const cloud = process.env.AVM_E2E_MODE === "cloud",
    password = randomBytes(36).toString("base64url"),
    secretFile = join(testDir, "test-only-password");
  if (cloud) writeFileSync(secretFile, password, { mode: 0o600 });
  const access = cloud
      ? deploymentConfig({
          AVM_MODE: "cloud",
          AVM_CLOUD_USER: "operator",
          AVM_PASSWORD_FILE: secretFile,
        })
      : undefined,
    anonymousCode = cloud ? 401 : 403;
  app = await startApp({ port: 0, uiMode: "qa", access, file: join(testDir, "db.sqlite") });
  const { origin } = app;
  assert.equal((await fetch(origin + "/api/state")).status, anonymousCode);
  b = await chromium.launch({
    executablePath: browserPath,
    headless: true,
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--no-default-browser-check",
    ],
  });
  const page = await b.newPage({
    ...(cloud
      ? {
          httpCredentials: {
            username: "operator",
            password,
            origin,
            send: "always" as const,
          },
        }
      : {}),
    viewport: { width: 1400, height: 950 },
  });
  const uncaught: string[] = [];
  page.on("pageerror", (e) => uncaught.push(e.message));
  await page.route("**/*", (r) =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  );
  await page.goto(origin);
  await page.getByTestId("run-now").first().click();
  async function waitForTotals(success: number, blocked: number) {
    const limit = Date.now() + 45000;
    let last: string[] = [];
    do {
      const response = await page.request.get(origin + "/api/state");
      assert.equal(response.status(), 200);
      const snapshot = await response.json();
      last = snapshot.runs.map((r: { status: string }) => r.status);
      if (
        last.filter((s) => s === "SUCCEEDED").length === success &&
        last.filter((s) => s === "CAPTCHA_REQUIRED").length === blocked
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 150));
    } while (Date.now() < limit);
    throw new Error("Beklenen terminal durumlar gelmedi: " + last.join(","));
  }
  await waitForTotals(1, 0);
  await page.getByTestId("nav-history").click();
  await page.getByTestId("open-run").first().click();
  const details = page.getByTestId("run-detail");
  await details.locator("pre.answer").waitFor();
  assert.match(
    await details.locator("pre.answer").innerText(),
    /^.*yerel test|Yerel test/is,
  );
  const imgs = page.getByTestId("result-evidence").locator("img");
  assert.equal(await imgs.count(), 2);
  for (const im of await imgs.all()) {
    await im.scrollIntoViewIfNeeded();
    await im.evaluate(async (x: HTMLImageElement) => {
      await x.decode();
      if (x.naturalWidth < 250 || x.naturalHeight < 90)
        throw Error("PNG dimensions too small");
    });
  }
  const state = app.store.state(),
    run = state.runs[0],
    d = app.store.detail(run.id);
  assert.equal(run.source, "fixture");
  assert.equal(run.observedModel, "fixture-tr-v1");
  assert.equal(d.answer!.text, await details.locator("pre.answer").innerText());
  assert.equal(d.mentions[0].rank, 1);
  assert.equal(state.metrics.valid, 1);
  for (const a of d.artifacts) {
    const blob = await page.request.get(origin + a.url);
    assert.equal(blob.status(), 200);
    const buf = await blob.body();
    assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(createHash("sha256").update(buf).digest("hex"), a.sha256);
    assert.equal((await fetch(origin + a.url)).status, anonymousCode);
  }
  const write = async (path: string, data: unknown) =>
    page.request.post(origin + path, {
      data,
      headers: { "X-AVM-Request": "local" },
    });
  assert.equal(
    (
      await write("/api/accounts", { label: "Live", platform: "claude" })
    ).status(),
    403,
  );
  assert.equal(
    (
      await page.request.post(origin + "/api/prompts", {
        data: { label: "bad", text: "bad" },
      })
    ).status(),
    403,
  );
  const a = await (
    await write("/api/accounts", {
      platform: "fixture",
      scenario: "captcha",
      label: "Doğrulama testi",
    })
  ).json();
  const s = await (
    await write("/api/schedules", {
      label: "İki hesap",
      promptId: "p-default",
      accountIds: [a.id, "a-local"],
      intervalHours: 1,
      enabled: false,
    })
  ).json();
  assert.ok(a.id && s.id, "Fixture account and schedule must be created");
  assert.equal(
    (await write("/api/schedules/" + s.id + "/run", {})).status(),
    202,
  );
  await waitForTotals(2, 1);
  assert.equal(app.store.all("SELECT run_id FROM answers").length, 2);
  const failed = app.store.one(
    "SELECT id FROM runs WHERE status='CAPTCHA_REQUIRED'",
  )!;
  assert.equal(app.store.detail(failed.id).artifacts.length, 0);
  assert.equal(app.store.detail(failed.id).answer, null);
  assert.deepEqual(uncaught, []);
  await b.close();
  b = undefined;
  await app.close();
  app = undefined;
  const restart = await startApp({
    port: 0,uiMode:"qa",
    file: join(testDir, "db.sqlite"),
    workers: false,
    access,
  });
  try {
    assert.equal(restart.store.all("SELECT id FROM artifacts").length, 4);
    assert.equal(restart.store.state().runs.length, 3);
  } finally {
    await restart.close();
  }
  console.log(
    (cloud ? "CLOUD AUTH " : "LOCAL ") +
      "PASS: panelden elle tetikleme, gerçek Chrome + tam DOM + 2 PNG + SHA-256, API koruması, 2 hesapta CAPTCHA izolasyonu ve yeniden başlatma. Harici platforma istek yok.",
  );
} finally {
  if (b) await b.close();
  if (app) await app.close();
  rmSync(testDir, { recursive: true, force: true });
}
