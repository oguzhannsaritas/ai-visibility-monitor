// End-to-end regression for manual evidence intake. All data, browser sessions,
// credentials, captures and databases below are disposable TEST inputs.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright-core";
import { build } from "vite";
import { fileURLToPath } from "node:url";
import { startApp } from "../server/app.ts";
import { deploymentConfig } from "../server/deployment.ts";

const cloud = process.env.AVM_E2E_MODE === "cloud";
if (
  process.env.AVM_E2E_MODE &&
  !["local", "cloud"].includes(process.env.AVM_E2E_MODE)
)
  throw Error("AVM_E2E_MODE local veya cloud olmalı.");
const chrome = [
  process.env.AVM_CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
  chromium.executablePath(),
].find((p) => p && existsSync(p));
if (!chrome)
  throw Error("Chrome/Chromium bulunamadı. AVM_CHROME_PATH tanımlayın.");
const temp = mkdtempSync(join(tmpdir(), "avm-manual-e2e-")),
  file = join(temp, "test-only.sqlite");
const sha = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
const model = "QA-belirtilen-model",
  account = "Geçici araştırma hesabı",
  prompt = "Ölçüm kaydı için hangi isimler listelenmiş?",
  brand = "Kayıt Laboratuvarı",
  alias = "Yaprak Defteri";
const answer =
  "Bu yalnızca uçtan uca denetim metnidir.\n\n1. Dizi Kaydı\n2. " +
  alias +
  "\n\nSon satır: ✓";
const sourceUrl = "https://claude.ai/chat/00000000-0000-4000-8000-000000000001";
const rejectedTargets: string[] = [],
  uncaught: string[] = [];
let app: Awaited<ReturnType<typeof startApp>> | undefined,
  browser: Browser | undefined,
  ctx: BrowserContext | undefined;

async function isolate(c: BrowserContext, origin: string | null) {
  await c.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (origin && u.origin === origin) return r.continue();
    rejectedTargets.push(u.protocol + "//" + u.host);
    return r.abort("blockedbyclient");
  });
  await c.routeWebSocket("**/*", (r) => {
    rejectedTargets.push("websocket");
    return r.close();
  });
}
async function evidence(b: Browser) {
  const c = await b.newContext({
    serviceWorkers: "block",
    viewport: { width: 680, height: 310 },
    deviceScaleFactor: 1,
  });
  try {
    await isolate(c, null);
    const p = await c.newPage();
    // Use about:blank, no provider host or provider branding. These screenshots
    // prove the binary roundtrip, not provenance of any external AI answer.
    await p.setContent(
      '<!doctype html><meta charset="utf-8"><style>body{font:20px system-ui;margin:32px;background:#eef4ef;color:#203d32}header{font-size:14px}pre{white-space:pre-wrap;font:18px/1.6 system-ui}</style><header>AVM · Yalnız yerel kalite testi</header><h1></h1><pre></pre>',
    );
    const frames = [];
    for (const [kind, title, body, w, h] of [
      ["png", "Soru", prompt, 680, 310],
      ["jpeg", "Yanıt", answer, 680, 390],
    ] as const) {
      await p.setViewportSize({ width: w, height: h });
      await p.evaluate(
        ([t, v]) => {
          document.querySelector("h1")!.textContent = t;
          document.querySelector("pre")!.textContent = v;
        },
        [title, body],
      );
      const bytes = await p.screenshot({ type: kind, animations: "disabled" });
      frames.push({
        mime: "image/" + kind,
        bytes,
        width: w,
        height: h,
        name: kind === "png" ? "yerel-soru.png" : "yerel-yanit.jpg",
      });
    }
    return frames;
  } finally {
    await c.close();
  }
}

try {
  const secret = randomBytes(36).toString("base64url"),
    passwordPath = join(temp, "test-only-password");
  if (cloud) writeFileSync(passwordPath, secret, { mode: 0o600 });
  const access = cloud
    ? deploymentConfig({
        AVM_MODE: "cloud",
        AVM_BIND_HOST: "127.0.0.1",
        AVM_CLOUD_USER: "qa-operator",
        AVM_PASSWORD_FILE: passwordPath,
      })
    : deploymentConfig({ AVM_MODE: "local" });
  // Intentionally omit uiMode: this test verifies the DEFAULT startApp path.
  const webDir = join(temp, "web");
  await build({
    root: fileURLToPath(new URL("../web/", import.meta.url)),
    configFile: false,
    logLevel: "error",
    esbuild: { jsx: "automatic" },
    build: { outDir: webDir, emptyOutDir: false },
  });
  const boot = () => startApp({ port: 0, file, access, webDir });
  app = await boot();
  const privateStatus = cloud ? 401 : 403;
  const origin = app.origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal((await fetch(origin + "/api/state")).status, privateStatus);
  browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    chromiumSandbox: true,
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--no-first-run",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  const shots = await evidence(browser);
  const newSession = async (origin: string) => {
    ctx = await browser!.newContext({
      serviceWorkers: "block",
      viewport: { width: 1360, height: 920 },
      ...(cloud
        ? {
            httpCredentials: {
              username: "qa-operator",
              password: secret,
              origin,
              send: "always" as const,
            },
          }
        : {}),
    });
    await isolate(ctx, origin);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => uncaught.push(e.message));
    page.setDefaultTimeout(10000);
    assert.equal((await page.goto(origin))?.status(), 200);
    await page.getByTestId("dot-prompt").waitFor();
    assert.equal(
      await page.getByTestId("nav-dot").getAttribute("aria-current"),
      "page",
    );
    assert.equal(await page.getByTestId("open-ask").isVisible(), false);
    return page;
  };
  const page = await newSession(origin);
  const initial = await (await page.request.get(origin + "/api/state")).json();
  assert.equal(initial.runtime.uiMode, "real");
  assert.equal(initial.runtime.mode, cloud ? "cloud" : "local");
  assert.deepEqual(initial.runs, []);
  assert.deepEqual(initial.schedules, []);
  assert.deepEqual(initial.accounts, []);
  assert.equal(initial.metrics.valid, 0);
  assert.equal(await page.getByTestId("run-now").count(), 0);
  assert.equal(await page.getByTestId("nav-schedules").count(), 0);
  assert.equal((await page.request.get(origin + "/fixture")).status(), 404);
  assert.equal(
    (await page.request.get(origin + "/api/schedules")).status(),
    404,
  );
  // Configure a test-only brand alias on this fresh ephemeral database.
  assert.equal(
    (
      await page.request.post(origin + "/api/entities", {
        headers: { "X-AVM-Request": "local" },
        data: { name: brand, aliases: [alias] },
      })
    ).status(),
    201,
  );
  await page.getByTestId("more-actions").locator(":scope > summary").click();
  await page.getByTestId("open-ask").click();
  const official = {
    claude: "https://claude.ai/",
    chatgpt: "https://chatgpt.com/",
    gemini: "https://gemini.google.com/",
  };
  for (const [platform, href] of Object.entries(official)) {
    await page.getByTestId("ask-platform").selectOption(platform);
    const a = page.getByTestId("ask-provider-home");
    assert.equal(await a.getAttribute("href"), href);
    assert.match((await a.getAttribute("rel")) || "", /noopener/);
    assert.equal(await a.getAttribute("target"), "_blank");
    assert.equal(await a.getAttribute("referrerpolicy"), "no-referrer");
  }
  // Inspect the links only: never follow them or touch the OS clipboard.
  await page.getByTestId("ask-platform").selectOption("claude");
  await page.getByTestId("ask-account").fill(account);
  await page.getByTestId("ask-prompt").fill(prompt);
  await page.getByTestId("ask-next").click();
  const form = page.getByTestId("form-import");
  await form.waitFor();
  assert.equal(
    await form.getByTestId("import-platform").inputValue(),
    "claude",
  );
  assert.equal(await form.getByTestId("import-account").inputValue(), account);
  assert.equal(await form.getByTestId("import-prompt").inputValue(), prompt);
  await form.getByTestId("import-answer").fill(answer);
  await form.getByTestId("import-model").fill(model);
  await form.getByTestId("import-search").selectOption("OFF");
  await form.getByTestId("import-source-url").fill(sourceUrl);
  await form
    .getByTestId("import-files")
    .setInputFiles(
      shots.map((s) => ({ name: s.name, mimeType: s.mime, buffer: s.bytes })),
    );
  await form.getByTestId("import-permission").check();
  const importing = page.waitForResponse(
    (r) =>
      r.url() === origin + "/api/imports" && r.request().method() === "POST",
  );
  await form.getByTestId("submit-import").click();
  const imported = await importing;
  assert.equal(imported.status(), 201, await imported.text());
  const { id, source } = await imported.json();
  assert.ok(id);
  assert.equal(source, "operator_import");

  async function inspectVisible(p: Page, site: string) {
    const detail = p.getByTestId("run-detail");
    await detail.locator("pre.answer").waitFor();
    assert.equal(await detail.locator("pre.answer").textContent(), answer);
    assert.equal(await detail.locator(".prompt-text").textContent(), prompt);
    assert.equal(
      await detail.getByTestId("detail-source").getAttribute("data-source"),
      "operator_import",
    );
    assert.ok((await detail.innerText()).includes(model));
    const response = await p.request.get(site + "/api/runs/" + id);
    assert.equal(response.status(), 200);
    const d = await response.json();
    assert.equal(d.run.accountLabel, account);
    assert.equal(d.run.platform, "claude");
    assert.equal(d.run.source, "operator_import");
    assert.equal(d.run.status, "IMPORTED");
    assert.equal(d.run.promptText, prompt);
    assert.equal(d.run.observedModel, model);
    assert.equal(d.run.webSearch, "OFF");
    assert.equal(d.answer.text, answer);
    assert.equal(d.answer.url, sourceUrl);
    assert.equal(d.answer.sha256, sha(answer));
    assert.equal(d.mentions.length, 1);
    const mention = d.mentions[0];
    assert.equal(mention.name, brand);
    assert.equal(mention.alias, alias);
    assert.equal(mention.rank, 2);
    assert.equal(answer.slice(mention.start, mention.end), alias);
    const gallery = detail.getByTestId("result-evidence").locator("img");
    assert.equal(await gallery.count(), shots.length);
    assert.equal(d.artifacts.length, shots.length);
    for (const [index, s] of shots.entries()) {
      const a = d.artifacts[index];
      assert.equal(a.mime, s.mime);
      assert.equal(a.sha256, sha(s.bytes));
      assert.equal(a.byteSize, s.bytes.length);
      assert.equal(a.width, s.width);
      assert.equal(a.height, s.height);
      const url = new URL(a.url, site);
      assert.equal(url.origin, site);
      const image = gallery.nth(index);
      await image.scrollIntoViewIfNeeded();
      assert.deepEqual(
        await image.evaluate(async (t: HTMLImageElement) => {
          await t.decode();
          return [t.naturalWidth, t.naturalHeight];
        }),
        [s.width, s.height],
      );
      const fetched = await p.request.get(url.href);
      assert.equal(fetched.status(), 200);
      assert.ok((await fetched.body()).equals(s.bytes));
      assert.equal((await fetch(url)).status, privateStatus);
    }
    const current = await (await p.request.get(site + "/api/state")).json();
    assert.equal(current.runs.length, 1);
    assert.equal(current.metrics.valid, 1);
    assert.deepEqual(current.schedules, []);
    assert.deepEqual(current.accounts, []);
  }
  await inspectVisible(page, origin);
  assert.equal(app.store.one("SELECT count(*) n FROM runs")?.n, 0);
  assert.equal(app.store.one("SELECT count(*) n FROM schedules")?.n, 0);
  await ctx!.close();
  ctx = undefined;
  await app.close();
  app = undefined;
  app = await boot();
  const p2 = await newSession(app.origin);
  await p2.getByTestId("nav-history").click();
  await p2.getByTestId("open-run").first().waitFor();
  assert.equal(await p2.getByTestId("open-run").count(), 1);
  await p2.getByTestId("open-run").first().click();
  await inspectVisible(p2, app.origin);
  assert.deepEqual(
    rejectedTargets,
    [],
    "Panel dış bir adrese istek göndermeye çalıştı",
  );
  assert.deepEqual(uncaught, []);
  console.log(
    (cloud ? "CLOUD AUTH" : "LOCAL") +
      " REAL PASS: resmî bağlantılar yalnızca denetlendi, soru → manuel aktarım → metin, alias/sıra, model, iki orijinal PNG/JPEG → DB restart ve galeri. Gerçek hesap/servis teması yok.",
  );
} finally {
  try {
    await ctx?.close();
  } finally {
    try {
      await browser?.close();
    } finally {
      try {
        await app?.close();
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    }
  }
}
