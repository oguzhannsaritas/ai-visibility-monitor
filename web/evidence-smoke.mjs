// In-memory build and loopback interception: no real DB, live site, shared dist or listener.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
const bundles = await build({
  root: fileURLToPath(new URL("./", import.meta.url)),
  configFile: false,
  plugins: [],
  esbuild: { jsx: "automatic" },
  logLevel: "error",
  build: { write: false, emptyOutDir: false },
});
const files = new Map(
  (Array.isArray(bundles) ? bundles : [bundles])
    .flatMap((r) => r.output)
    .map((item) => [
      item.fileName,
      item.type === "chunk" ? item.code : item.source,
    ]),
);
const host = "http://127.0.0.1:49318",
  id = "32111111-1111-4111-8111-111111111111";
function makePng(w, h, v) {
  const p = new PNG({ width: w, height: h });
  for (let i = 0; i < p.data.length; i += 4) {
    p.data[i] = 60;
    p.data[i + 1] = 155;
    p.data[i + 2] = v;
    p.data[i + 3] = 255;
  }
  return PNG.sync.write(p);
}
const images = [makePng(1480, 1050, 85), makePng(820, 1140, 180)];
const run = {
  id,
  promptText: "Yerel görsel denetimi",
  accountLabel: "Kaynak A",
  platform: "claude",
  source: "operator_import",
  status: "IMPORTED",
  capturedAt: "2026-01-01T08:00:00Z",
  scheduledAt: null,
  startedAt: null,
  finishedAt: null,
  observedModel: null,
  webSearch: "UNKNOWN",
  errorCode: null,
};
const state = {
  project: { id: "p", name: "Ölçümler" },
  runtime: { uiMode: "real", mode: "local" },
  runs: [run],
  prompts: [],
  entities: [],
  accounts: [],
  schedules: [],
  metrics: {
    valid: 1,
    total: 1,
    rankable: 0,
    first: 0,
    totalSuccessRate: null,
    entities: [],
  },
};
const artifacts = images.map((_, i) => ({
  url: "/api/artifacts/" + i,
  mime: "image/png",
  label: "Kaynak görüntüsü " + (i + 1),
  sha256: String(i).repeat(64),
}));
let browser;
let mutations = 0,
  outside = 0;
try {
  browser = await chromium.launch(
    process.env.AVM_CHROME
      ? { executablePath: process.env.AVM_CHROME, headless: true }
      : { channel: "chrome", headless: true },
  );
  const context = await browser.newContext({
      viewport: { width: 980, height: 740 },
      serviceWorkers: "block",
    }),
    page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await context.routeWebSocket("**/*", (r) => {
    outside++;
    r.close();
  });
  await context.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== host) {
      outside++;
      return route.abort();
    }
    if (route.request().method() !== "GET") {
      mutations++;
      return route.abort();
    }
    if (u.pathname === "/api/state") return route.fulfill({ json: state });
    if (u.pathname === "/api/runs/" + id)
      return route.fulfill({
        json: {
          run,
          artifacts,
          answer: {
            text: "Kaynakta görünen yanıt",
            url: null,
            sha256: "c".repeat(64),
          },
          mentions: [],
          events: [],
        },
      });
    for (let i = 0; i < images.length; i++)
      if (u.pathname === "/api/artifacts/" + i)
        return route.fulfill({ contentType: "image/png", body: images[i] });
    const name = u.pathname === "/" ? "index.html" : u.pathname.slice(1);
    if (!files.has(name)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: name.endsWith(".js")
        ? "text/javascript"
        : name.endsWith(".css")
          ? "text/css"
          : "text/html",
      body: files.get(name),
    });
  });
  await page.goto(host + "/#history");
  await page.getByTestId("open-run").click();
  const thumbs = page.getByTestId("open-evidence"),
    light = page.getByTestId("evidence-viewer"),
    img = page.getByTestId("evidence-original");
  // Opening a detail starts an async /api/runs request; count() is a snapshot, not a wait.
  await thumbs.nth(1).waitFor({ state: "visible" });
  assert.equal(await thumbs.count(), 2);
  const detail = page.getByTestId("run-detail");
  const metadata = detail.locator("details.simple-details");
  assert.equal(
    await metadata.evaluate((e) => e.open),
    false,
    "technical evidence details hidden initially",
  );
  assert.equal(await metadata.getByText("Yanıt parmak izi").isVisible(), false);
  assert.equal(await detail.locator("pre.answer").isVisible(), true);
  await metadata.locator(":scope > summary").click();
  assert.equal(await metadata.getByText("Yanıt parmak izi").isVisible(), true);
  for (const sha of ["c".repeat(64), ...artifacts.map((a) => a.sha256)])
    assert.equal(
      await metadata
        .locator("code")
        .getByText(sha, { exact: true })
        .isVisible(),
      true,
    );
  await metadata.locator(":scope > summary").click();
  await thumbs.first().focus();
  await page.keyboard.press("Enter");
  await light.waitFor();
  assert.equal(
    await page
      .getByTestId("evidence-close")
      .evaluate((e) => e === document.activeElement),
    true,
  );
  assert.equal(await img.getAttribute("src"), artifacts[0].url);
  await img.evaluate((e) => e.decode());
  assert.equal(await img.evaluate((e) => e.naturalWidth), 1480);
  assert.equal(await page.getByTestId("evidence-prev").isDisabled(), true);
  assert.equal(
    await img.evaluate(
      (e) => e.getBoundingClientRect().width <= e.parentElement.clientWidth,
    ),
    true,
  );
  await page.getByTestId("evidence-zoom").click();
  assert.equal(
    await img.evaluate((e) => e.getBoundingClientRect().width),
    1480,
  );
  assert.equal(
    await page
      .getByTestId("evidence-stage")
      .evaluate((e) => e.scrollWidth > e.clientWidth),
    true,
  );
  await page.keyboard.press("ArrowRight");
  await img.evaluate((e) => e.decode());
  assert.equal(await img.getAttribute("src"), artifacts[1].url);
  assert.equal(
    await page.getByTestId("evidence-zoom").getAttribute("aria-pressed"),
    "false",
  );
  assert.equal(await page.getByTestId("evidence-next").isDisabled(), true);
  await page.keyboard.press("ArrowLeft");
  await page.getByTestId("evidence-next").click();
  await page.getByTestId("evidence-prev").click();
  await page.keyboard.press("Escape");
  await light.waitFor({ state: "detached" });
  assert.equal(await page.getByTestId("run-detail").isVisible(), true);
  assert.equal(
    await thumbs.first().evaluate((e) => e === document.activeElement),
    true,
  );
  await thumbs.nth(1).click();
  await light.waitFor();
  await page.mouse.click(2, 2);
  await light.waitFor({ state: "detached" });
  assert.equal(
    await thumbs.nth(1).evaluate((e) => e === document.activeElement),
    true,
  );
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const width of [320, 375, 414, 768, 1280]) {
      await page.setViewportSize({ width, height: width < 768 ? 568 : 900 });
      assert.equal(
        await page
          .getByTestId("run-detail")
          .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
        true,
        "detail overflow " + width,
      );
      await thumbs.nth(1).click();
      await light.waitFor();
      await img.evaluate((e) => e.decode());
      assert.equal(
        await img.evaluate(
          (e) => e.getBoundingClientRect().width <= e.parentElement.clientWidth,
        ),
        true,
        "fit " + width,
      );
      assert.equal(
        await light.evaluate((e) => e.clientWidth >= e.scrollWidth),
        true,
        "viewer overflow " + width,
      );
      await page.getByTestId("evidence-close").click();
      await light.waitFor({ state: "detached" });
      assert.equal(
        await thumbs.nth(1).evaluate((e) => e === document.activeElement),
        true,
      );
    }
  }
  await page.keyboard.press("Escape");
  await detail.waitFor({ state: "detached" });
  assert.equal(
    await page
      .getByTestId("open-run")
      .evaluate((e) => e === document.activeElement),
    true,
  );
  assert.equal(context.pages().length, 1);
  assert.equal(mutations, 0);
  assert.equal(outside, 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS • in-memory evidence viewer: original pixels and same-origin URL; fit / 100%, 2-image previous/next and arrows, edge controls; Escape, backdrop, close, focus restoration; hidden raw hashes available on demand; light/dark preference 320/375/414/768/1280px; no new tab, no external requests or mutations.",
  );
} finally {
  await browser?.close();
}
