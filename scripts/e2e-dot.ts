// Only the application's local UI and CLI are contacted. No real provider or Dot.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { chromium, type Browser } from "playwright-core";
import { build } from "vite";
import { fileURLToPath } from "node:url";
import { startApp } from "../server/app.ts";
const dir = mkdtempSync(join(tmpdir(), "avm-bridge-e2e-"));
const chatUrl = "https://chatgpt.com/dots?id=qa-person~qa-dot";
const noticeMode=process.env.AVM_E2E_MOCK_GMAIL_NOTICE==="1",
  selfMode = process.env.AVM_E2E_MOCK_GMAIL_SELF === "1",
  gmailMode = process.env.AVM_E2E_MOCK_GMAIL === "1",
  graphMode = process.env.AVM_E2E_MOCK_GRAPH === "1",
  apiMode = noticeMode || selfMode || gmailMode || graphMode,
  mailMode = apiMode || process.env.AVM_E2E_MOCK_MAIL === "1";
let calls = 0,
  appleCalls = 0,
  graphChecks = 0;
const fakeApi = apiMode
  ? {
      connected: () => true,
      check: async () => {
        graphChecks++;
        return {
          ready: true,
          code: "READY",
          stage: noticeMode?"GMAIL_DOT_NOTICE_SMTP_AUTH":selfMode
            ? "GMAIL_SELF_SMTP_AUTH"
            : gmailMode
              ? "GMAIL_ACCOUNT"
              : "GRAPH_ACCOUNT",
        };
      },
      send: async (j: { id: string; message: string }) => {
        assert.match(
          j.message,
          new RegExp(
            (noticeMode?"^AVMN1 JOB=":selfMode ? "^AVMG1 JOB=" : "^AVM1 JOB=") +
              j.id +
              " CHECK=[a-f0-9]{64}$",
          ),
        );
        calls++;
        return { state: "submitted" as const };
      },
    }
  : undefined;
let app: Awaited<ReturnType<typeof startApp>> | undefined;
let browser: Browser | undefined;
try {
  const webDir = join(dir, "web");
  await build({
    root: fileURLToPath(new URL("../web/", import.meta.url)),
    configFile: false,
    logLevel: "error",
    esbuild: { jsx: "automatic" },
    build: { outDir: webDir, emptyOutDir: false },
  });
  const live = await startApp({
    port: 0,
    file: ":memory:",
    webDir,
    gmailDotNotice: noticeMode?fakeApi:undefined,
    gmailSelf: selfMode ? fakeApi : undefined,
    graph: graphMode ? fakeApi : undefined,
    gmail: gmailMode ? fakeApi : undefined,
    dotChatUrl: chatUrl,
    ...(mailMode
      ? {
          dotMailConfig: {
            enabled: true as const,
            ownerVerified: true as const,
            transport: "apple-mail" as const,
            sender: "operator@example.invalid",
          },
          dotMailTransport: async (j: { id: string; message: string }) => {
            assert.ok(j.message.includes(j.id));
            appleCalls++;
            calls++;
            return { state: "submitted" as const };
          },
        }
      : {}),
  });
  app = live;
  const exe =
    process.env.AVM_CHROME_PATH ||
    [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
      chromium.executablePath(),
    ].find(existsSync);
  browser = await chromium.launch({
    executablePath: exe,
    headless: true,
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--no-first-run",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  const cliResponse = (cmd: string, id: string, data?: unknown) =>
    new Promise<Record<string, any>>((resolve, reject) => {
      const env = { ...process.env, AVM_PORT: String(live.port) };
      delete (env as Record<string, string | undefined>).AVM_PASSWORD_FILE;
      delete (env as Record<string, string | undefined>).AVM_CLOUD_USER;
      const p = spawn(process.execPath, ["scripts/dot-job.mjs", cmd, id], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      let output = "",
        err = "";
      p.stdout.on("data", (x) => (output += x));
      p.stderr.on("data", (x) => (err += x));
      p.once("error", reject);
      p.once("close", (c) => {
        if (c) reject(Error("CLI " + cmd + " " + c + " " + err));
        else {
          try {
            resolve(JSON.parse(output));
          } catch (e) {
            reject(e);
          }
        }
      });
      p.stdin.end(data === undefined ? undefined : JSON.stringify(data));
    });
  const cli = async (cmd: string, id: string, data?: unknown) =>
    (await cliResponse(cmd, id, data)).job;
  const ctx = await browser.newContext({
    serviceWorkers: "block",
    viewport: { width: 1280, height: 900 },
  });
  const external: string[] = [];
  await ctx.route("**/*", (r) => {
    if (new URL(r.request().url()).origin === live.origin) return r.continue();
    external.push("external");
    return r.abort();
  });
  await ctx.routeWebSocket("**/*", (r) => {
    external.push("websocket");
    r.close();
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(live.origin);
  await page.getByTestId("dot-prompt").waitFor();
  assert.equal(
    await page.getByTestId("nav-dot").getAttribute("aria-current"),
    "page",
  );
  const advanced = page.getByTestId("dot-advanced");
  assert.equal(
    await advanced.evaluate((el) => (el as HTMLDetailsElement).open),
    false,
  );
  if (!mailMode || apiMode) await advanced.locator(":scope > summary").click();
  await page.getByTestId("dot-platform").selectOption("claude");
  await page.getByTestId("dot-account").fill("A");
  const question = "Ölçüm için soru metni";
  await page.getByTestId("dot-prompt").fill(question);
  if (gmailMode && !selfMode && !graphMode) {
    // Retired Dotmail Gmail channel must stay inert even if an injected adapter reports connected.
    const selected = page.getByTestId("dot-transport");
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLSelectElement>(
          '[data-testid="dot-transport"]',
        )?.disabled === false,
    );
    assert.equal(
      await selected.locator('[value="gmail-smtp"]').isDisabled(),
      true,
    );
    assert.equal(await selected.inputValue(), "apple-mail");
    assert.equal(calls, 0);
    assert.equal(appleCalls, 0);
    assert.equal(graphChecks, 0);
    assert.equal(live.store.one("SELECT COUNT(*) n FROM dot_jobs")?.n, 0);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    console.log(
      "PASS: legacy Gmail→Dotmail channel remains inaccessible in the normal UI even when its adapter reports connected.",
    );
  } else {
    if (apiMode) {
      const selected = page.getByTestId("dot-transport");
      await selected.waitFor();
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLSelectElement>(
            '[data-testid="dot-transport"]',
          )?.disabled === false,
      );
      if (graphMode) await selected.selectOption("microsoft-graph");
      else if (noticeMode) assert.equal(await selected.inputValue(),"gmail-dot-notice");
      else if (selfMode)
        assert.equal(await selected.inputValue(), "gmail-self");
      else if (gmailMode) await selected.selectOption("gmail-smtp");
      await page.getByTestId("dot-mail-check").click();
      await page.getByTestId("dot-mail-check-result").waitFor();
      assert.equal(graphChecks, 1);
      assert.equal(calls, 0);
    }
    if (
      (selfMode||noticeMode) &&
      (await advanced.evaluate((el) => (el as HTMLDetailsElement).open))
    )
      await advanced.locator(":scope > summary").click();
    const waiting = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        r.url() === live.origin + "/api/dot-jobs" + (mailMode ? "/mail" : ""),
    );
    await page.getByTestId(mailMode ? "dot-mail-send" : "dot-create").click();
    const response = await waiting;
    assert.ok(response.ok());
    const made = await response.json(),
      id = made.job.id;
    assert.equal(made.job.status, "pending");
    if (mailMode) {
      await page.getByTestId("dot-mail-state").waitFor();
      if (apiMode) {
        assert.equal(
          made.job.mailTransport,
          noticeMode?"gmail-dot-notice":selfMode
            ? "gmail-self"
            : gmailMode
              ? "gmail-smtp"
              : "microsoft-graph",
        );
        assert.equal(appleCalls, 0);
        assert.match(
          await page.getByTestId("dot-mail-state").innerText(),
          noticeMode || gmailMode || selfMode ? /Gmail.*(kabul|250)/i : /Graph.*(kabul|202)/i,
        );
      }
      assert.equal(made.job.mailStatus, "submitted");
      assert.equal(calls, 1);
      assert.equal(await page.getByTestId("dot-chat").count(), 0);
      assert.equal(await page.getByTestId("dot-sent").count(), 0);
    } else {
      await page.getByTestId("dot-message").waitFor();
      assert.ok(
        (await page.getByTestId("dot-message").inputValue()).includes(question),
      );
      assert.equal(
        await page.getByTestId("dot-chat").getAttribute("href"),
        chatUrl,
      );
      const sent = page.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().endsWith("/sent"),
      );
      await page.getByTestId("dot-sent").click();
      await sent;
      assert.equal((await cli("get", id)).status, "sent_by_user");
    }
    const before = await cli("get", id);
    assert.equal(before.promptText, question);
    const privatePage = await ctx.newPage();
    await privatePage.setContent(
      "<title>Yerel görsel kontrolü</title><h1>Ölçüm için soru metni</h1><p>Bir numaralı seçenek.</p>",
    );
    const png = await privatePage.screenshot();
    await privatePage.close();
    await page.bringToFront();
    assert.equal(
      await page.evaluate(() => document.visibilityState),
      "visible",
    );
    const observation = { reads: 0, writes: 0 };
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.origin !== live.origin) return;
      if (r.method() !== "GET") {
        observation.writes++;
      } else if (
        u.pathname === "/api/dot-jobs" ||
        u.pathname === "/api/dot-jobs/" + id
      ) {
        observation.reads++;
      }
    });
    const e = {
      answerText: "Bir numaralı seçenek.",
      permissionConfirmed: true,
      capturedAt: new Date().toISOString(),
      observedModel: null,
      webSearch: "UNKNOWN",
      screenshots: [{ mime: "image/png", dataBase64: png.toString("base64") }],
    };
    if (selfMode||noticeMode) {
      assert.equal(before.mailTransport, noticeMode?"gmail-dot-notice":"gmail-self");
      assert.equal(before.mailSubject, (noticeMode?"AVM GMAIL NOTICE ":"AVM GMAIL JOB ") + id);
      assert.match(before.mailBody, noticeMode?/^AVMN1 JOB=/:/^AVMG1 JOB=/);
      await assert.rejects(cli("complete", id, e)); // An unclaimed accepted job cannot complete.
      await assert.rejects(cli("claim", id, { mailMarker: "0".repeat(64) }));
      const claim = await cliResponse("claim", id, {
        mailMarker: before.mailMarker,...(noticeMode?{mailTransport:"gmail-dot-notice"}:{}),
      });
      assert.equal(claim.claimed, true);
      assert.ok(claim.job.claimedAt);
      const duplicateClaim = await cliResponse("claim", id, {
        mailMarker: before.mailMarker,...(noticeMode?{mailTransport:"gmail-dot-notice"}:{}),
      });
      assert.equal(duplicateClaim.claimed, false);
      assert.equal(duplicateClaim.job.claimedAt, claim.job.claimedAt);
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="dot-status"]')
            ?.textContent?.includes("İşleniyor"),
        null,
        { timeout: 15000 },
      );
    }
    const closed = await cli("complete", id, e);
    assert.equal(closed.status, "completed");
    assert.equal((await cli("complete", id, e)).resultId, closed.resultId);
    // No refresh, navigation or focus event after CLI completion: wait for the visible receipt itself.
    await page
      .getByTestId("dot-result")
      .waitFor({ state: "visible", timeout: 15_000 });
    assert.match(
      await page.getByTestId("dot-status").innerText(),
      /kaydedildi|tamamlandı|hazır/i,
    );
    assert.doesNotMatch(
      await page.getByTestId("dot-receipt").innerText(),
      /sonuç bekleniyor/i,
    );
    assert.ok(
      observation.reads > 0,
      "visible receipt must receive a local GET",
    );
    assert.equal(
      observation.writes,
      0,
      "status refresh must not mutate or send",
    );
    assert.equal(calls, mailMode ? 1 : 0);
    for (const width of [320, 375, 414, 768, 1280]) {
      await page.setViewportSize({ width, height: 780 });
      assert.equal(
        await page.evaluate(
          () =>
            Math.max(
              document.documentElement.scrollWidth,
              document.body.scrollWidth,
            ) > innerWidth,
        ),
        false,
        "receipt overflow " + width,
      );
    }
    await page.getByTestId("dot-result").click();
    const detail = page.getByTestId("run-detail");
    await detail.locator("pre.answer").waitFor();
    assert.equal(await detail.locator("pre.answer").innerText(), e.answerText);
    const img = detail.getByTestId("result-evidence").locator("img").first();
    await img.scrollIntoViewIfNeeded();
    await img.evaluate(async (el: HTMLImageElement) => {
      await el.decode();
      if (!el.naturalWidth) throw Error("invalid capture");
    });
    const evidence = await page.request.get(
      live.origin + (await img.getAttribute("src")),
    );
    assert.equal(evidence.status(), 200);
    assert.ok((await evidence.body()).equals(png));
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.equal(
      live.store.one("SELECT COUNT(*) n FROM operator_imports")?.n,
      1,
    );
    console.log(
      (mailMode ? "TEK TIK / TAKLİT POSTA (gerçek gönderim yok) " : "") +
        "PASS: yerel Chrome köprüsü → korumalı get/complete CLI → atomik kayıt → tıklamasız durum güncellemesi → tam yanıt ve gerçek PNG. Harici çağrı ve kullanıcı DB erişimi yok.",
    );
  }
} finally {
  try {
    await browser?.close();
  } finally {
    try {
      await app?.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
