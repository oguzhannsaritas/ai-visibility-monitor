// Checks the built panel against a local stub API; this isn't a live-provider test.
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const base = "http://127.0.0.1:49219",
  root = new URL("../dist/web/", import.meta.url);
let memoryAssets = null;
if (process.env.AVM_UI_SMOKE_MEMORY === "1") {
  const { build } = await import("vite");
  const built = await build({
    root: fileURLToPath(new URL("./", import.meta.url)),
    configFile: false,
    logLevel: "error",
    esbuild: { jsx: "automatic" },
    build: { write: false, emptyOutDir: false },
  });
  memoryAssets = new Map(
    (Array.isArray(built) ? built : [built])
      .flatMap((b) => b.output)
      .map((f) => [f.fileName, f.type === "chunk" ? f.code : f.source]),
  );
}
const prompts = [
  {
    id: "p",
    label: "Türkiye · WhatsApp",
    text: "Türkiye’de WhatsApp API sağlayıcıları kimlerdir?",
    version: 1,
  },
];
const run = {
  id: "r",
  promptText: prompts[0].text,
  accountLabel: "Deneme hesabı",
  platform: "fixture",
  source: "fixture",
  status: "SUCCEEDED",
  scheduledAt: "2026-01-01T09:00:00Z",
  startedAt: null,
  finishedAt: null,
  observedModel: "Test modeli",
  webSearch: "OFF",
  errorCode: null,
};
const state = {
  runtime: { mode: "local", uiMode: "qa", source: "fixture" },
  project: { id: "local", name: "Görünürlük Laboratuvarı" },
  prompts,
  entities: [{ id: "b", name: "Örnek Marka", aliases: ["Örnek"] }],
  accounts: [
    {
      id: "a",
      label: "Deneme hesabı",
      platform: "fixture",
      source: "fixture",
      status: "READY",
    },
  ],
  schedules: [
    {
      id: "s",
      label: "Pilot izleme",
      promptId: "p",
      accountIds: ["a"],
      intervalHours: 6,
      enabled: false,
      nextAt: null,
    },
  ],
  runs: [run],
  metrics: {
    total: 1,
    valid: 1,
    rankable: 1,
    first: 1,
    totalSuccessRate: 100,
    entities: [
      {
        name: "Örnek Marka",
        first: 1,
        present: 1,
        visibility: 100,
        share: 100,
        meanRank: 1,
      },
    ],
  },
};
// Synthetic UI test identities. All requests are intercepted; no actual mail or keychain.
const GMAIL = "avm.qa.owner.000000000@gmail.com",
  DOT = "avm-qa.invalid@dotmail.com",
  GRAPH = "avm-qa@example.invalid";
const flags = { runs: 0, saved: 0, imported: 0, schedules: 0 };
let received = null,
  importedRun = null,
  png = null;
const jobId = "31111111-1111-4111-8111-111111111111",
  resultId = "32222222-2222-4222-8222-222222222222";
let job = null,
  sentCount = 0,
  jobReads = 0,
  createCount = 0,
  dotUrl = "https://chatgpt.com/dots?id=owned-room",
  outbound = 0,
  mailConfigured = true,
  identityConfigured = true,
  configuredDot = DOT,
  configuredGmail = GMAIL,
  noticeReady = false,
  mailAvailable = true,
  gmailReady = false,
  selfReady = false,
  graphReady = false,
  appleReady = true,
  mailDeliveryCount = 0,
  mailResponseMode = "submitted",
  timeoutNext = false,
  mailKeys = [];
const mailAttempts = new Set(),
  mailIds = new Map(),
  channelsByKey = new Map();
let checkCount = 0,
  diagnosis = {
    ready: false,
    code: "AUTOMATION_DENIED",
    stage: "PREFERENCES",
    number: -1743,
  };
let mockMailBody = true;
const packet = () => ({
  job,
  message: "Hazırlanmış mesaj: " + job.promptText,
  chatUrl: dotUrl,
  mailBody:
    job.mailStatus && mockMailBody
      ? (job.mailTransport === "gmail-dot-notice" ? "AVMN1" : job.mailTransport === "gmail-self" ? "AVMG1" : "AVM1") +
        " JOB=" +
        job.id +
        " CHECK=" +
        "b".repeat(64)
      : null,
});
let browser;
try {
  browser = await chromium.launch(
    process.env.AVM_CHROME
      ? { executablePath: process.env.AVM_CHROME, headless: true }
      : { channel: "chrome", headless: true },
  );
  const page = await browser.newPage({ serviceWorkers: "block" }),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.routeWebSocket("**/*", (route) => {
    outbound++;
    route.close();
  });
  async function nav(view) {
    const link = page.getByTestId("nav-" + view);
    await link.click();
    await link.and(page.locator('[aria-current="page"]')).waitFor();
  }
  async function reveal(tid) {
    const detail = page.getByTestId(tid);
    await detail.waitFor({ state: "attached" });
    if (!(await detail.evaluate((e) => e.open)))
      await detail.locator(":scope > summary").click();
    assert.equal(
      await detail.evaluate((e) => e.open),
      true,
      tid + " should be open",
    );
  }
  async function openSecondary(action) {
    const control = page.getByTestId(action);
    await control.waitFor({ state: "attached" });
    if (!(await control.isVisible())) await reveal("more-actions");
    await control.click();
  }
  async function checkViewport(label, width) {
    const failures = await page.evaluate(() => {
      const overflow =
        Math.max(
          document.body.scrollWidth,
          document.documentElement.scrollWidth,
        ) > innerWidth;
      const controls = [
        ...document.querySelectorAll(
          "main button, main select, main textarea, main input:not([type=hidden]), main summary, main a[href], nav a",
        ),
      ]
        .filter((el) => {
          if (
            !el.checkVisibility({
              checkOpacity: true,
              checkVisibilityCSS: true,
            })
          )
            return false;
          return (
            el.getClientRects().length > 0 &&
            ![...document.querySelectorAll("details:not([open])")].some(
              (d) =>
                d.contains(el) &&
                !d.querySelector(":scope > summary")?.contains(el),
            )
          );
        })
        .flatMap((el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return [];
          return r.left < -1 || r.right > innerWidth + 1
            ? [
                (
                  el.dataset.testid ||
                  el.textContent?.trim() ||
                  el.tagName
                ).slice(0, 70) +
                  ": " +
                  Math.round(r.left) +
                  ".." +
                  Math.round(r.right),
              ]
            : [];
        });
      return { overflow, controls };
    });
    assert.deepEqual(
      failures,
      { overflow: false, controls: [] },
      label + " at " + width,
    );
  }
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== base) {
      outbound++;
      await route.abort();
      return;
    }
    if (!u.pathname.startsWith("/api/")) {
      const p = u.pathname === "/" ? "index.html" : u.pathname.slice(1);
      if (p !== "index.html" && !/^assets\/[-\w.]+$/.test(p)) {
        await route.abort();
        return;
      }
      const body = memoryAssets
        ? memoryAssets.get(p)
        : await readFile(fileURLToPath(new URL(p, root)));
      await route.fulfill({
        body,
        contentType: p.endsWith(".css")
          ? "text/css"
          : p.endsWith(".js")
            ? "application/javascript"
            : "text/html",
      });
      return;
    }
    let reply = { ok: true };
    if (u.pathname === "/api/state")
      reply = {
        ...state,
        importAccounts: [{ platform: "claude", accountLabel: "Araştırma A" }],
        runs: importedRun ? [importedRun, ...state.runs] : state.runs,
      };
    else if (
      u.pathname === "/api/dot-jobs" &&
      route.request().method() === "GET"
    ) {
      jobReads++;
      reply = {
        jobs: job ? [job] : [],
        configured: !!dotUrl,
        mailConfigured,
        mailAvailable,
        mailRecipient: configuredDot,
        gmailOwner: configuredGmail,
        identityConfigured,
        mailChannels: {
          "gmail-dot-notice": noticeReady,
          "apple-mail": appleReady && mailAvailable,
          "microsoft-graph": graphReady,
          "gmail-smtp": gmailReady,
          "gmail-self": selfReady,
        },
      };
    } else if (u.pathname === "/api/dot-jobs/mail-check") {
      assert.equal(route.request().method(), "POST");
      assert.equal(route.request().headers()["x-avm-request"], "local");
      assert.deepEqual(route.request().postDataJSON(), {
        confirmCheck: true,
        transport: "apple-mail",
      });
      checkCount++;
      reply = diagnosis;
    } else if (u.pathname === "/api/dot-jobs/mail") {
      assert.equal(route.request().method(), "POST");
      assert.equal(route.request().headers()["x-avm-request"], "local");
      const data = route.request().postDataJSON();
      assert.deepEqual(Object.keys(data).sort(), [
        "accountLabel",
        "confirmSend",
        "platform",
        "promptText",
        "requestKey",
        "transport",
      ]);
      assert.ok(
        ["apple-mail", "gmail-self", "gmail-dot-notice", "microsoft-graph"].includes(
          data.transport,
        ),
      );
      assert.equal(data.confirmSend, true);
      assert.match(data.requestKey, /^[a-f\d-]{36}$/i);
      mailKeys.push(data.requestKey);
      if (!mailAttempts.has(data.requestKey)) {
        mailAttempts.add(data.requestKey);
        channelsByKey.set(data.requestKey, data.transport);
        mailIds.set(data.requestKey, globalThis.crypto.randomUUID());
        mailDeliveryCount++;
      }
      if (channelsByKey.get(data.requestKey) !== data.transport)
        return route.fulfill({
          status: 409,
          json: { error: "Aynı iş başka kanaldan yeniden gönderilmedi." },
        });
      job = {
        id: mailIds.get(data.requestKey),
        platform: data.platform,
        accountLabel: data.accountLabel,
        promptText: data.promptText,
        status: "pending",
        mailStatus: mailResponseMode,
        mailTransport: data.transport,
        mailFrom: data.transport === "gmail-self" || data.transport === "gmail-dot-notice" ? GMAIL : data.transport === "microsoft-graph" ? GRAPH : null,
        mailTo: data.transport === "gmail-self" ? GMAIL : DOT,
        resultId: null,
        blockedReason: null,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      };
      await new Promise((resolve) => setTimeout(resolve, 60));
      if (timeoutNext) {
        timeoutNext = false;
        await route.abort("timedout");
        return;
      }
      reply = packet();
    } else if (
      u.pathname === "/api/dot-jobs" &&
      route.request().method() === "POST"
    ) {
      assert.equal(route.request().headers()["x-avm-request"], "local");
      const data = route.request().postDataJSON();
      assert.match(data.requestKey, /^[a-f\d-]{36}$/i);
      createCount++;
      job = {
        id: jobId,
        platform: data.platform,
        accountLabel: data.accountLabel,
        promptText: data.promptText,
        status: "pending",
        resultId: null,
        blockedReason: null,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      };
      reply = packet();
    } else if (job && u.pathname === "/api/dot-jobs/" + job.id) {
      jobReads++;
      reply = packet();
    } else if (u.pathname === "/api/dot-jobs/" + jobId + "/sent") {
      assert.equal(route.request().headers()["x-avm-request"], "local");
      sentCount++;
      job.status = "sent_by_user";
      reply = { job };
    } else if (
      (u.pathname === "/api/runs/i" ||
        u.pathname === "/api/runs/" + resultId) &&
      importedRun
    )
      reply = {
        run: importedRun,
        answer: {
          text: received.answerText,
          sha256: "b".repeat(64),
          url: received.sourceUrl,
        },
        artifacts: [
          {
            label: "Operatör görüntüsü",
            sha256: "c".repeat(64),
            mime: "image/png",
            url: "/api/artifacts/i",
          },
        ],
        mentions: [],
        events: [],
      };
    else if (u.pathname === "/api/artifacts/i" && png) {
      await route.fulfill({ body: png, contentType: "image/png" });
      return;
    } else if (u.pathname === "/api/runs/r")
      reply = {
        run,
        answer: { text: "1. Örnek Marka", sha256: "a".repeat(64), url: base },
        artifacts: [],
        mentions: [
          {
            name: "Örnek Marka",
            alias: "Örnek Marka",
            rank: 1,
            category: null,
            start: 3,
            end: 13,
            snippet: "1. Örnek Marka",
          },
        ],
        events: [],
      };
    else {
      assert.equal(route.request().headers()["x-avm-request"], "local");
      if (u.pathname === "/api/imports") {
        received = route.request().postDataJSON();
        flags.imported++;
        importedRun = {
          ...run,
          id: "i",
          source: "operator_import",
          status: "IMPORTED",
          platform: received.platform,
          accountLabel: received.accountLabel,
          promptText: received.promptText,
          scheduledAt: null,
          capturedAt: received.capturedAt,
          importedAt: received.capturedAt,
          captureTimeBasis: received.captureTimeBasis,
        };
        reply = { id: "i", source: "operator_import" };
      }
      if (u.pathname === "/api/schedules") flags.schedules++;
      if (u.pathname === "/api/schedules/s/run") flags.runs++;
      if (u.pathname === "/api/prompts") {
        const b = route.request().postDataJSON();
        prompts.push({ id: "p2", version: 1, ...b });
        flags.saved++;
      }
    }
    await route.fulfill({ json: reply });
  });
  await page.goto(base);
  await page
    .getByTestId("nav-overview")
    .and(page.locator("[aria-current=page]"))
    .waitFor();
  for (const width of [320, 375, 414, 768, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    for (const view of ["overview", "schedules", "history", "settings"]) {
      await nav(view);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      );
      assert.equal(overflow, false, view + " at " + width);
    }
  }
  await nav("overview");
  await page.getByTestId("run-now").click();
  await page
    .getByRole("status")
    .filter({ hasText: "Çalıştırma isteği" })
    .waitFor();
  assert.equal(flags.runs, 1);
  await page.getByTestId("open-run").first().click();
  await page
    .getByTestId("run-detail")
    .getByText("1. Örnek Marka", { exact: true })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await nav("settings");
  await page.getByRole("button", { name: "Yeni soru" }).click();
  await page.getByLabel("Soru adı").fill("Yeni deneme");
  await page.getByLabel("Soru metni").fill("Yeni bir soru");
  await page.getByTestId("save-form").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(flags.saved, 1);
  // No live site or remote API is used: the entire user-assisted path stays on the stub.
  const exactQuestion = "  Test sorusu?\nİkinci satır.  ",
    exactAnswer = "  1. Örnek Marka\n  2. Diğer  ";
  await nav("overview");
  await openSecondary("open-ask");
  await page.getByTestId("ask-platform").selectOption("claude");
  await page.getByTestId("ask-account").fill("Araştırma A");
  await page.getByTestId("ask-prompt").fill(exactQuestion);
  const home = page.getByTestId("ask-provider-home");
  assert.equal(await home.getAttribute("href"), "https://claude.ai/");
  assert.equal(await home.getAttribute("target"), "_blank");
  await page.getByTestId("ask-next").click();
  assert.equal(
    await page.getByTestId("import-prompt").inputValue(),
    exactQuestion,
  );
  assert.equal(
    await page.getByTestId("import-account").inputValue(),
    "Araştırma A",
  );
  const input = page.getByTestId("import-files");
  await input.setInputFiles({
    name: "not-image.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("not an image"),
  });
  await page
    .getByTestId("form-import")
    .getByRole("alert")
    .filter({ hasText: "PNG veya JPEG" })
    .waitFor();
  await input.setInputFiles({
    name: "large.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.alloc(3 * 1024 * 1024 + 1),
  });
  await page
    .getByTestId("form-import")
    .getByRole("alert")
    .filter({ hasText: "3 MiB" })
    .waitFor();
  png = await page.screenshot({ type: "png" });
  await input.setInputFiles({
    name: "isim-gonderilmemeli.png",
    mimeType: "image/png",
    buffer: png,
  });
  await page.getByTestId("import-answer").fill(exactAnswer);
  await page.getByTestId("import-captured").fill("2026-01-01T10:15");
  const expectedTime = await page.evaluate(() =>
    new Date("2026-01-01T10:15").toISOString(),
  );
  const sourceUrl =
    "https://claude.ai/chat/11111111-1111-4111-8111-111111111111";
  await page.getByTestId("import-source-url").fill(sourceUrl);
  await page.getByTestId("submit-import").click();
  assert.equal(flags.imported, 0);
  await page.getByTestId("import-permission").check();
  await page.getByTestId("submit-import").click();
  await page
    .getByTestId("detail-source")
    .getByText("Operatör aktarımı", { exact: true })
    .waitFor();
  await page.getByTestId("result-evidence").locator("img").waitFor();
  assert.equal(received.promptText, exactQuestion);
  assert.equal(received.answerText, exactAnswer);
  assert.equal(received.capturedAt, expectedTime);
  assert.equal(received.captureTimeBasis, "operator_reported");
  assert.equal(received.webSearch, "UNKNOWN");
  assert.equal(received.permissionConfirmed, true);
  assert.deepEqual(Object.keys(received.screenshots[0]).sort(), [
    "dataBase64",
    "mime",
  ]);
  assert.equal(received.screenshots[0].dataBase64, png.toString("base64"));
  assert.equal(flags.imported, 1);
  assert.equal(flags.schedules, 0);
  await page.keyboard.press("Escape");
  await openSecondary("open-import");
  await page.getByTestId("import-platform").selectOption("custom");
  await page.getByTestId("import-custom-platform").waitFor();
  assert.equal(await page.getByTestId("provider-home").count(), 0);
  await page.keyboard.press("Escape");
  // Default (and legacy/mixed) state: only real operator evidence is surfaced. QA requires an explicit server flag.
  state.runtime = { mode: "local", uiMode: "live", source: "operator_import" };
  await page.reload();
  await page.getByTestId("open-import").waitFor({ state: "attached" });
  await nav("overview");
  assert.equal(await page.getByTestId("run-now").count(), 0);
  assert.equal(await page.getByTestId("nav-schedules").count(), 0);
  await nav("history");
  assert.equal(await page.getByTestId("open-run").count(), 1);
  assert.ok(
    !(await page.locator("main").innerText()).includes("Deneme hesabı"),
  );
  await nav("settings");
  await page.getByRole("button", { name: "Hesaplar", exact: true }).click();
  assert.equal(
    await page.getByRole("button", { name: "Test hesabı ekle" }).count(),
    0,
  );
  await page.getByRole("button", { name: "Bu hesapla soru sor" }).click();
  assert.equal(
    await page.getByTestId("ask-account").inputValue(),
    "Araştırma A",
  );
  await page.keyboard.press("Escape");
  // Exercise the explicit, one-off message handoff without contacting a platform or the user's actual Dot.
  await page.goto(base);
  await page.getByTestId("dot-prompt").waitFor();
  assert.equal(
    await page.getByTestId("nav-dot").getAttribute("aria-current"),
    "page",
  );
  assert.deepEqual(
    await page
      .getByRole("navigation", { name: "Ana menü" })
      .locator("a")
      .allTextContents(),
    ["Soru sor", "Geçmiş", "Analiz", "Ayarlar"],
  );
  assert.equal(await page.getByTestId("open-ask").isVisible(), false);
  assert.equal(await page.getByTestId("open-import").isVisible(), false);
  assert.equal(
    mailKeys.length,
    0,
    "landing on the question view may not send anything",
  );
  const themes = [];
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const palette = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      const luminance = (color) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data]
          .slice(0, 3)
          .map((v) => v / 255)
          .map((v) =>
            v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4),
          );
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const root = getComputedStyle(document.documentElement),
        body = getComputedStyle(document.body),
        fg = body.color,
        bg = body.backgroundColor;
      const contrast = (a, b) => {
        const f = luminance(a),
          g = luminance(b);
        return (Math.max(f, g) + 0.05) / (Math.min(f, g) + 0.05);
      };
      return {
        fg,
        bg,
        scheme: root.colorScheme,
        bodyContrast: contrast(fg, bg),
        primaryContrast: contrast(
          root.getPropertyValue("--accent-ink").trim(),
          root.getPropertyValue("--accent").trim(),
        ),
      };
    });
    assert.equal(palette.scheme, colorScheme);
    assert.ok(palette.bodyContrast >= 4.5, "body contrast " + colorScheme);
    assert.ok(
      palette.primaryContrast >= 4.5,
      "button-token contrast " + colorScheme,
    );
    themes.push(palette);
    for (const width of [320, 375, 414, 768, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      for (const view of ["dot", "history", "overview", "settings"]) {
        await nav(view);
        await checkViewport(colorScheme + " " + view, width);
        if (view !== "settings") {
          await reveal("more-actions");
          assert.equal(await page.getByTestId("open-ask").isVisible(), true);
          assert.equal(await page.getByTestId("open-import").isVisible(), true);
          await checkViewport(
            colorScheme + " " + view + " more actions",
            width,
          );
          await page
            .getByTestId("more-actions")
            .locator(":scope > summary")
            .click();
        }
      }
      await nav("dot");
      const prompt = page.getByTestId("dot-prompt");
      await prompt.focus();
      assert.equal(
        await prompt.evaluate((e) => e === document.activeElement),
        true,
      );
      await reveal("dot-advanced");
      await checkViewport(colorScheme + " advanced", width);
      await page
        .getByTestId("dot-advanced")
        .locator(":scope > summary")
        .click();
    }
  }
  assert.notEqual(
    themes[0].bg,
    themes[1].bg,
    "OS theme must change rendered surface",
  );
  assert.notEqual(
    themes[0].fg,
    themes[1].fg,
    "OS theme must change rendered text ink",
  );
  console.log(
    "Computed light/dark body and primary contrast ratios:",
    themes.map((t) => [
      t.scheme,
      Math.round(t.bodyContrast * 10) / 10,
      Math.round(t.primaryContrast * 10) / 10,
    ]),
  );
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 850 });
  const advanced = page.getByTestId("dot-advanced");
  await advanced.waitFor();
  assert.equal(
    await advanced.evaluate((el) => el.open),
    false,
    "advanced controls should be hidden on entry",
  );
  assert.equal(await page.getByTestId("dot-create").isVisible(), false);
  assert.equal(await page.getByTestId("dot-mail-check").isVisible(), false);
  assert.equal(await page.getByTestId("dot-mail-send").isVisible(), true);
  // A new recipient-controlled workspace never sends before local identity setup.
  const originalAttempts = mailKeys.length;
  identityConfigured = false;
  configuredDot = null;
  configuredGmail = null;
  noticeReady = true;
  selfReady = true; // Even contradictory readiness flags must fail closed.
  await page.getByTestId("dot-refresh").click();
  await page.getByTestId("dot-mail-unavailable").getByText(/npm run configure/).waitFor();
  assert.equal(await page.getByTestId("dot-mail-send").isDisabled(), true);
  assert.equal(await page.getByTestId("dot-mail-recipient").count(), 0);
  await page.getByRole("button", { name: "Bağlantıyı ayarla" }).click();
  await page.getByTestId("dot-identity-setup").getByText(/npm run configure/).waitFor();
  const identitySetup = page.getByTestId("dot-gmail-setup");
  await identitySetup.locator(":scope > summary").click();
  assert.match(await identitySetup.innerText(), /gmail-self:connect -- ‹kendi Gmail adresin›/);
  assert.equal(await page.getByTestId("dot-mail-check").isDisabled(), true);
  assert.equal(await page.getByTestId("dot-transport").isDisabled(), true);
  // Valid flags alone are not identity: do not accept unrelated or injectable addresses.
  identityConfigured = true;
  configuredDot = "not-dotmail@example.invalid";
  configuredGmail = GMAIL;
  await page.getByTestId("dot-refresh").click();
  assert.equal(await page.getByTestId("dot-mail-send").isDisabled(), true);
  assert.equal(await page.getByTestId("dot-mail-recipient").count(), 0);
  configuredDot = DOT;
  configuredGmail = "bad@gmail.com\nBcc:other@example.invalid";
  appleReady = false;
  await page.getByTestId("dot-refresh").click();
  assert.equal(await page.getByTestId("dot-mail-send").isDisabled(), true);
  assert.equal(await page.getByTestId("dot-transport").locator('[value="gmail-self"]').isDisabled(), true);
  assert.equal(await page.getByTestId("dot-transport").locator('[value="gmail-dot-notice"]').isDisabled(), true);
  assert.equal(mailKeys.length, originalAttempts);
  configuredGmail = GMAIL;
  noticeReady = false;
  selfReady = false;
  appleReady = true;
  await page.getByTestId("dot-refresh").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="dot-mail-send"]')?.disabled === false);
  await page.getByTestId("dot-prompt").fill(exactQuestion);
  await page.getByTestId("dot-account").fill("Araştırma hesabı");
  await page.getByTestId("dot-platform").selectOption("gemini");
  assert.equal(await page.getByTestId("dot-account").inputValue(), "");
  await page.getByTestId("dot-account").fill("Araştırma B");
  await reveal("dot-advanced");
  await page.getByTestId("dot-create").click();
  await page.getByTestId("dot-receipt").waitFor();
  assert.equal(createCount, 1);
  assert.equal(sentCount, 0);
  assert.equal(job.promptText, exactQuestion);
  assert.equal(await page.getByTestId("dot-chat").getAttribute("href"), dotUrl);
  assert.equal(
    await page.getByTestId("dot-chat").getAttribute("referrerpolicy"),
    "no-referrer",
  );
  await page.getByTestId("dot-copy").click();
  assert.equal(sentCount, 0);
  assert.equal(outbound, 0);
  await page.getByTestId("dot-sent").click();
  await page
    .getByTestId("dot-status")
    .getByText("Gönderildi olarak işaretlendi")
    .waitFor();
  assert.equal(sentCount, 1);
  job.status = "blocked";
  job.blockedReason = "Sağlayıcı doğrulaması bekleniyor.";
  const reads = jobReads;
  await page
    .getByTestId("dot-status")
    .getByText("İş durdu")
    .waitFor({ timeout: 8000 });
  assert.ok(jobReads > reads, "open sent job should refresh automatically");
  await page.getByText(job.blockedReason, { exact: true }).waitFor();
  const afterBlockedReads = jobReads;
  await page.waitForTimeout(3100);
  assert.equal(jobReads, afterBlockedReads, "terminal jobs do not poll");
  job.status = "pending";
  dotUrl = "https://chatgpt.com/dots?id=room&redirect=elsewhere";
  await page.getByTestId("dot-open-job").click();
  await page
    .getByTestId("dot-status")
    .getByText("Sohbete gönderilmeyi bekliyor")
    .waitFor();
  assert.equal(await page.getByTestId("dot-chat").count(), 0);
  job.status = "completed";
  job.resultId = resultId;
  await page.getByTestId("dot-refresh").click();
  await page.getByTestId("dot-result").click();
  await page.getByTestId("result-evidence").locator("img").waitFor();
  await page.keyboard.press("Escape");
  for (const width of [320, 375, 768, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
      "Dot layout " + width,
    );
  }
  // Fake Mail only: requests are captured by a loopback route. Never open Apple Mail or send anything.
  await page.getByRole("button", { name: "Yeni istek hazırla" }).click();
  const mailBtn = page.getByTestId("dot-mail-send");
  await page.getByTestId("dot-account").fill("Çalışma");
  await page.getByTestId("dot-prompt").fill(exactQuestion);
  assert.equal(
    await page.getByTestId("dot-mail-recipient").innerText(),
    DOT,
  );
  await reveal("dot-advanced");
  await page.getByText("E-postanın konusunu ve tam içeriğini gör").click();
  const preview = await page.getByTestId("dot-mail-preview").innerText();
  assert.ok(!preview.includes(exactQuestion) && !preview.includes("Çalışma"));
  assert.match(preview, /^AVM1 JOB=.* CHECK=/);
  await page.getByTestId("dot-prompt").press("Enter");
  assert.equal(mailKeys.length, 0);
  assert.equal(sentCount, 1);
  await page.getByTestId("dot-prompt").fill(exactQuestion);
  // Two clicks in a single task: state as well as synchronous in-flight lock must enforce exactly one POST.
  await mailBtn.evaluate((e) => {
    e.click();
    e.click();
  });
  await page
    .getByTestId("dot-mail-state")
    .getByText("Mail’e verildi", { exact: true })
    .waitFor();
  assert.equal(job.status, "pending");
  await page.getByText("E-posta isteğinin içeriği", { exact: true }).click();
  assert.equal(
    await page.getByTestId("dot-mail-body").innerText(),
    "AVM1 JOB=" + job.id + " CHECK=" + "b".repeat(64),
  );
  mockMailBody = false;
  await page.getByTestId("dot-refresh").click();
  await page
    .getByTestId("dot-mail-body")
    .getByText(/İş kimliği ve doğrulama kodu/)
    .waitFor();
  assert.ok(
    !(await page.getByTestId("dot-mail-body").innerText()).includes(
      exactQuestion,
    ),
  );
  mockMailBody = true;
  assert.equal(await page.getByTestId("dot-mail-carry").count(), 0);
  assert.equal(mailDeliveryCount, 1);
  assert.equal(mailKeys.length, 1);
  assert.equal(await page.getByTestId("dot-sent").count(), 0);
  assert.equal(await page.getByTestId("dot-copy").count(), 0);
  assert.equal(
    (await page.getByTestId("dot-mail-state").innerText()).includes(
      "teslim edildiğini",
    ),
    true,
  );
  // Simulate a later result saved by another local process while this receipt remains open.
  const mutationsBefore = [
    flags.runs,
    flags.saved,
    flags.imported,
    flags.schedules,
    sentCount,
    createCount,
    mailKeys.length,
    checkCount,
  ];
  // Hidden tabs should not poll; returning to this tab causes one read, never a send/diagnostic.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const hiddenReads = jobReads;
  await page.waitForTimeout(3100);
  assert.equal(jobReads, hiddenReads, "hidden tab must suspend reads");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="dot-status"]')?.textContent ===
      "Sonuç bekleniyor",
  );
  await page.waitForTimeout(150);
  assert.equal(jobReads, hiddenReads + 1, "visibility+focus should wake once");
  job.status = "completed";
  job.resultId = resultId;
  await page.getByTestId("dot-result").waitFor({ timeout: 8000 });
  assert.equal(
    await page.getByTestId("dot-status").innerText(),
    "Sonuç kaydedildi",
  );
  assert.ok(
    !(await page.getByTestId("dot-receipt").innerText()).includes(
      "Sonuç bekleniyor",
    ),
  );
  assert.ok(
    !(await page.getByTestId("dot-mail-state").innerText()).includes(
      "ölçümün tamamlandığını doğrulamaz",
    ),
  );
  await Promise.all([
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/state" &&
        r.request().method() === "GET",
    ),
    page.getByTestId("dot-result").click(),
  ]);
  await page.getByTestId("result-evidence").locator("img").waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(
    [
      flags.runs,
      flags.saved,
      flags.imported,
      flags.schedules,
      sentCount,
      createCount,
      mailKeys.length,
      checkCount,
    ],
    mutationsBefore,
    "status sync issued no mutations",
  );
  const completedReads = jobReads;
  await page.waitForTimeout(3000);
  assert.equal(jobReads, completedReads, "completed receipt stops polling");
  await page.getByRole("button", { name: "Yeni istek hazırla" }).click();
  await page.getByTestId("dot-account").fill("B");
  await page.getByTestId("dot-prompt").fill(" İkinci soru? ");
  timeoutNext = true;
  mailResponseMode = "uncertain";
  await mailBtn.click();
  await page
    .getByRole("alert")
    .getByText(/kesin bir kayıt alınamadı/)
    .waitFor();
  const attemptsAfterTimeout = mailKeys.length;
  await page.getByTestId("dot-refresh").click();
  assert.equal(mailKeys.length, attemptsAfterTimeout);
  // A user-initiated retry uses the original key even after page reload. Backend mock deduplicates.
  await page.reload();
  await page.getByTestId("dot-platform").selectOption("gemini");
  await page.getByTestId("dot-account").fill("B");
  await page.getByTestId("dot-prompt").fill(" İkinci soru? ");
  await mailBtn.click();
  await page
    .getByTestId("dot-mail-state")
    .getByText("Mail’e verilip verilmediği belirsiz", { exact: true })
    .waitFor();
  assert.equal(mailKeys[mailKeys.length - 1], mailKeys[mailKeys.length - 2]);
  assert.equal(mailDeliveryCount, 2);
  assert.equal(await page.getByTestId("dot-sent").count(), 0);
  assert.equal(await page.getByTestId("dot-chat").count(), 0);
  assert.equal(await page.getByTestId("dot-mail-carry").count(), 0);
  assert.equal(checkCount, 0);
  job.mailStatus = "unsent";
  job.mailFailureCode = "UNSENT_PREFLIGHT";
  await page.getByTestId("dot-refresh").click();
  await page
    .getByTestId("dot-mail-state")
    .getByText("Mail’e verilemedi", { exact: true })
    .waitFor();
  await page
    .getByTestId("dot-mail-state")
    .getByText(/ayrıntılı aşama veya macOS hata numarası yok/)
    .waitFor();
  job.mailFailureCode = "PREFLIGHT_SENDER_CHECK_P8011";
  await page.getByTestId("dot-refresh").click();
  await page
    .getByTestId("dot-mail-state")
    .getByText("Hata numarası: 8011.")
    .waitFor();
  assert.ok(
    (await page.getByTestId("dot-mail-state").innerText()).includes(
      "Gönderen denetimi",
    ),
  );
  const beforeRetryKeys = mailKeys.length,
    savedOldJob = job;
  await reveal("dot-advanced");
  await page.getByTestId("dot-mail-check").click();
  await page
    .getByTestId("dot-mail-check-result")
    .getByText(/Hata numarası: -1743/)
    .waitFor();
  assert.equal(checkCount, 1);
  assert.equal(mailKeys.length, beforeRetryKeys);
  diagnosis = { ready: true, code: "READY", stage: "ACCOUNTS" };
  await reveal("dot-advanced");
  await page.getByTestId("dot-mail-check").click();
  await page
    .getByTestId("dot-mail-check-result")
    .getByText("Hesap ve erişim izni hazır.")
    .waitFor();
  assert.equal(checkCount, 2);
  assert.equal(mailKeys.length, beforeRetryKeys);
  await page.getByTestId("dot-mail-carry").click();
  assert.equal(
    await page.getByTestId("dot-platform").inputValue(),
    savedOldJob.platform,
  );
  assert.equal(
    await page.getByTestId("dot-account").inputValue(),
    savedOldJob.accountLabel,
  );
  assert.equal(
    await page.getByTestId("dot-prompt").inputValue(),
    savedOldJob.promptText,
  );
  assert.equal(mailKeys.length, beforeRetryKeys);
  mailResponseMode = "submitted";
  await mailBtn.click();
  await page
    .getByTestId("dot-mail-state")
    .getByText("Mail’e verildi", { exact: true })
    .waitFor();
  assert.equal(mailKeys.length, beforeRetryKeys + 1);
  assert.notEqual(mailKeys.at(-1), mailKeys.at(-2));
  assert.notEqual(job.id, savedOldJob.id);
  assert.equal(savedOldJob.mailStatus, "unsent");
  assert.equal(await page.getByTestId("dot-mail-carry").count(), 0);
  mailConfigured = false;
  await page.getByRole("button", { name: "Yeni istek hazırla" }).click();
  await page.getByTestId("dot-refresh").click();
  await page
    .getByTestId("dot-mail-unavailable")
    .getByText(/gönderen hesabı yapılandırılmamış/)
    .waitFor();
  assert.equal(await mailBtn.isDisabled(), true);
  assert.equal(await page.getByTestId("dot-create").isEnabled(), true);
  mailConfigured = true;
  mailAvailable = false;
  await page.getByTestId("dot-refresh").click();
  await page
    .getByTestId("dot-mail-unavailable")
    .getByText(/Mail kullanılamıyor/)
    .waitFor();
  assert.equal(await mailBtn.isDisabled(), true);
  mailAvailable = true;
  graphReady = true;
  gmailReady = true; // a historical Dotmail carrier must not silently obtain the personal route.
  await page.reload();
  await reveal("dot-advanced");
  const picker = page.getByTestId("dot-transport");
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="dot-transport"]')?.disabled ===
      false,
  );
  assert.equal(
    await picker.inputValue(),
    "apple-mail",
    "Graph must not be the automatic choice",
  );
  assert.equal(await picker.locator('[value="gmail-smtp"]').isDisabled(), true);
  const setup = page.getByTestId("dot-gmail-setup");
  await setup.locator("summary").click();
  assert.ok(
    (await setup.innerText()).includes(
      "npm run gmail-self:connect -- " + GMAIL,
    ),
  );
  assert.ok((await setup.innerText()).includes("sohbete yazma"));
  selfReady = true;
  await page.getByTestId("dot-refresh").click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="dot-transport"]')?.value ===
      "gmail-self",
  );
  assert.equal(
    await page.getByTestId("dot-mail-recipient").innerText(),
    GMAIL,
  );
  assert.match(
    await page.getByTestId("dot-mail-preview").textContent(),
    /^AVMG1 JOB=/,
  );
  assert.equal(await mailBtn.isEnabled(), true);
  await page.getByTestId("dot-account").fill("G");
  await page.getByTestId("dot-prompt").fill("Gmail kanalı");
  const count0 = mailKeys.length;
  mailResponseMode = "submitted";
  await mailBtn.click();
  await page
    .getByTestId("dot-mail-state")
    .getByText("Kişisel Gmail gönderimini SMTP kabul etti", { exact: true })
    .waitFor();
  assert.equal(mailKeys.length, count0 + 1);
  assert.equal(job.mailTransport, "gmail-self");
  assert.equal(
    await page.getByTestId("dot-receipt-recipient").innerText(),
    GMAIL,
  );
  await page.getByText("E-posta isteğinin içeriği", { exact: true }).click();
  await page
    .getByText("Konu: AVM GMAIL JOB " + job.id, { exact: true })
    .waitFor();
  assert.equal(
    await page.getByTestId("dot-mail-body").innerText(),
    "AVMG1 JOB=" + job.id + " CHECK=" + "b".repeat(64),
  );
  job.claimedAt = new Date().toISOString();
  await page
    .getByTestId("dot-status")
    .getByText("İşleniyor", { exact: true })
    .waitFor({ timeout: 7000 });
  job.status = "completed";
  job.resultId = resultId;
  await page.getByTestId("dot-result").waitFor({ timeout: 7000 });
  await page.getByRole("button", { name: "Yeni istek hazırla" }).click();
  await reveal("dot-advanced");
  await picker.selectOption("microsoft-graph");
  await page.getByTestId("dot-account").fill("M");
  await page.getByTestId("dot-prompt").fill("Graph kanalı");
  await mailBtn.click();
  await page
    .getByTestId("dot-mail-state")
    .getByText("Microsoft Graph kabul etti (202)", { exact: true })
    .waitFor();
  assert.equal(mailKeys.length, count0 + 2);
  assert.equal(job.mailTransport, "microsoft-graph");
  await page.getByRole("button", { name: "Yeni istek hazırla" }).click();
  graphReady = false;
  await page.getByTestId("dot-refresh").click();
  await page
    .getByTestId("dot-mail-unavailable")
    .getByText(/Graph bağlı değil/)
    .waitFor();
  assert.equal(await picker.inputValue(), "microsoft-graph");
  assert.equal(await mailBtn.isDisabled(), true);
  assert.equal(
    mailKeys.length,
    count0 + 2,
    "disabled selected carrier must not automatically reroute",
  );
  // An ambiguous click cannot turn into two e-mails by selecting another carrier.
  await reveal("dot-advanced");
  await picker.selectOption("gmail-self");
  await page.getByTestId("dot-account").fill("A");
  await page.getByTestId("dot-prompt").fill("Aynı niyet");
  const deliveries0 = mailDeliveryCount;
  timeoutNext = true;
  mailResponseMode = "uncertain";
  await mailBtn.click();
  await page
    .getByRole("alert")
    .getByText(/kesin bir kayıt alınamadı/)
    .waitFor();
  const ambiguousKey = mailKeys.at(-1);
  await reveal("dot-advanced");
  await picker.selectOption("apple-mail");
  await mailBtn.click();
  await page
    .getByRole("alert")
    .getByText(/başka kanaldan yeniden gönderilmedi/)
    .waitFor();
  assert.equal(mailKeys.at(-1), ambiguousKey);
  assert.equal(
    mailDeliveryCount,
    deliveries0 + 1,
    "cross-transport retry cannot hand off a second message",
  );
  // The separate notice carrier uses only the configured Gmail and Dotmail.
  noticeReady = true;
  mailResponseMode = "submitted";
  await page.reload();
  await page.waitForFunction(() => document.querySelector('[data-testid="dot-transport"]')?.value === "gmail-dot-notice");
  assert.equal(await page.getByTestId("dot-mail-recipient").innerText(), DOT);
  assert.equal(await page.getByTestId("dot-mail-sender").innerText(), GMAIL);
  assert.match(await page.getByTestId("dot-mail-preview").textContent(), /^AVMN1 JOB=/);
  assert.equal(await page.getByTestId("dot-gmail-setup").count(), 0);
  await reveal("dot-advanced");
  assert.equal(await picker.locator('[value="gmail-self"]').isDisabled(), false);
  await picker.selectOption("gmail-dot-notice");
  noticeReady = false;
  await page.getByTestId("dot-refresh").click();
  await page.getByTestId("dot-mail-unavailable").getByText(/Gmail bildirim kanalı hazır değil/).waitFor();
  assert.equal(await picker.inputValue(), "gmail-dot-notice");
  assert.equal(await mailBtn.isDisabled(), true);
  noticeReady = true;
  await page.getByTestId("dot-refresh").click();
  await page.getByTestId("dot-account").fill("N");
  await page.getByTestId("dot-prompt").fill("Bildirim yolu");
  const noticeDeliveryCount = mailDeliveryCount;
  await mailBtn.click();
  await page.getByTestId("dot-mail-state").getByText("Gmail bildirimini SMTP kabul etti", { exact: true }).waitFor();
  assert.equal(mailDeliveryCount, noticeDeliveryCount + 1);
  assert.equal(job.mailTransport, "gmail-dot-notice");
  assert.equal(await page.getByTestId("dot-receipt-recipient").innerText(), DOT);
  await page.getByText("E-posta isteğinin içeriği", { exact: true }).click();
  assert.match(await page.getByTestId("dot-receipt").innerText(), /AVM GMAIL NOTICE/);
  assert.equal(await page.getByTestId("dot-mail-body").innerText(), "AVMN1 JOB=" + job.id + " CHECK=" + "b".repeat(64));
  job.claimedAt = new Date().toISOString();
  await page.getByTestId("dot-status").getByText("İşleniyor", { exact: true }).waitFor({ timeout: 7000 });
  job.status = "completed";
  job.resultId = resultId;
  await page.getByTestId("dot-result").waitFor({ timeout: 7000 });
  assert.equal(sentCount, 1);
  assert.equal(outbound, 0);
  assert.equal(flags.schedules, 0);
  assert.equal(flags.imported, 1);
  state.runs = [];
  importedRun = null;
  state.metrics = {
    total: 0,
    valid: 0,
    rankable: 0,
    first: 0,
    totalSuccessRate: null,
    entities: [],
  };
  await page.goto(base + "/#schedules");
  await page.reload();
  await page.getByTestId("open-ask").waitFor({ state: "attached" });
  assert.equal(
    await page.getByRole("heading", { name: "Ölçüm planları" }).count(),
    0,
  );
  assert.equal(await page.getByTestId("open-run").count(), 0);
  assert.ok(
    !/yerel test|pilot|fixture|test çalıştır/i.test(
      await page.locator("body").innerText(),
    ),
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS • 20 QA and 50 light/dark preference responsive view checks, keyboard question focus, hidden advanced controls and genuine question-first landing, manual run, evidence detail, keyboard dismissal, create prompt, operator-assisted ask/import, exact preserved text/PNG bytes, refusal controls, default workspace excluding QA content, alias switching, one-off Dot chat and mocked Mail (explicit click, one POST for double click, timeout/reload dedup, safe stage/number, explicit no-send diagnostics and fresh unsent carry, uncertain/disabled, configured identity fail-closed, personal Gmail sender=recipient, separate Gmail notice protocol, claimed status, historical carrier isolation, cross-channel idempotence and no fallback, local visible status-only refresh, automatic blocked/completed evidence detail, no hidden/terminal polling or external requests), and zero page errors.",
  );
} finally {
  await browser?.close();
}
