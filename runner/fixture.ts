import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute } from "node:path";
import { chromium, type Browser } from "playwright-core";

export type FixtureScenario =
  "success" | "captcha" | "auth" | "partial" | "ui_changed";
export type FixtureStage = "WAITING_RESPONSE" | "CAPTURING";
type FailureCode =
  | "CAPTCHA_REQUIRED"
  | "AUTH_REQUIRED"
  | "TIMED_OUT"
  | "UI_CHANGED"
  | "BROWSER_UNAVAILABLE"
  | "CANCELLED"
  | "INVALID_TARGET"
  | "FAILED";

export class FixtureError extends Error {
  code: FailureCode;
  constructor(code: FailureCode, detail: string) {
    super(detail);
    this.name = "FixtureError";
    this.code = code;
  }
}

const MODEL = "fixture-tr-v1";
const scenarios = new Set([
  "success",
  "captcha",
  "auth",
  "partial",
  "ui_changed",
]);
const allowedPaths = new Set([
  "/fixture",
  "/fixture/client.js",
  "/fixture/style.css",
]);
const sample = [
  "Yerel test için hazırlanmış sabit yanıt:",
  "",
  "1. ExampleBrand — örnek listedeki ilk marka.",
  "2. Infoset — örnek listedeki ikinci marka.",
  "3. Örnek Marka — başka bir liste öğesi.",
  "",
  "Bu liste otomasyon test verisidir. Sağlayıcı araştırması veya gerçek model önerisi değildir.",
].join("\n");

export function isFixtureOrigin(origin: string, expectedPort: number): boolean {
  if (
    !Number.isInteger(expectedPort) ||
    expectedPort < 1 ||
    expectedPort > 65535
  )
    return false;
  const expected =
    "http://127.0.0.1" + (expectedPort === 80 ? "" : ":" + expectedPort);
  return origin === expected;
}

export function fixturePage(): string {
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Yanıt laboratuvarı · Yerel test</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/fixture/style.css">
<script defer src="/fixture/client.js"></script></head><body><main><header class="mast"><span class="mark">AV</span><div><span class="eyebrow">AI VISIBILITY MONITOR</span><h1>Yanıt laboratuvarı</h1></div><b class="pill">YEREL TEST</b></header>
<p class="intro">Bu sayfa yalnızca kanıt toplama akışını test eder. Her soruya aynı örnek yanıtı verir; hiçbir yapay zekâ sağlayıcısına bağlanmaz.</p>
<div id="gate" role="status" hidden></div>
<section id="evidence-question" class="card"><div class="rule"><span class="eyebrow">01 / SORU</span><span class="source">YEREL TEST · SORGU</span></div>
<form id="ask"><label for="prompt">Test sorusu</label><textarea id="prompt" maxlength="50000" rows="3" placeholder="Test etmek istediğiniz soruyu yazın" required></textarea><button id="submit" type="submit">Soruyu gönder</button></form>
<div id="sent" hidden><h2>Gönderilen soru</h2><div id="user-message" class="source-text"></div><small>Gözlenen model: <span id="model-label">fixture-tr-v1</span> · Web araması: <span id="search-label">OFF</span></small></div></section>
<section id="evidence-answer" class="card" hidden><div class="rule"><span class="eyebrow">02 / YANIT</span><span class="source">YEREL TEST · FİKSTÜR</span></div><h2>Yanıt metni</h2><div id="answer-body" class="source-text" aria-live="polite"></div><footer id="answer-status" data-state="idle" role="status"></footer></section>
<small class="footnote">Kanıt kaynağı: yerel test sayfası · Canlı sağlayıcı değil</small></main></body></html>`;
}

export function fixtureStyle(): string {
  return `:root{color-scheme:light;font-family:ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#12352d;background:#f2f4ef}
*{box-sizing:border-box}body{margin:0}main{width:min(860px,calc(100% - 48px));margin:40px auto}.mast,.rule{display:flex;align-items:center;gap:14px}.mark{background:#174d3e;color:#fff;font-weight:800;font-size:17px;padding:15px;border-radius:12px;letter-spacing:-1px}.eyebrow,.source,.pill{font-weight:750;font-size:11px;letter-spacing:.1em}.source,.pill{margin-left:auto}.pill{color:#174c3c;background:#dcebdd;border:1px solid #a8c7ac;border-radius:20px;padding:7px 12px}.source{color:#536d61}.intro{line-height:1.55;color:#41594e;max-width:720px;margin:18px 0 26px}h1,h2{margin:0}h1{font-size:clamp(22px,4vw,33px);letter-spacing:-.04em}h2{font-size:19px;margin:18px 0 10px}.card,#gate{background:#fff;border:1px solid #cdd8cc;border-radius:15px;margin:14px 0;padding:24px}.rule{border-bottom:1px solid #dae2d8;padding-bottom:14px;color:#39624c}.source-text{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.65;font-size:16px}.card small,footer,.footnote{display:block;color:#53665b;font-size:12px;margin-top:18px}footer{border-top:1px dashed #cbd6cc;padding-top:12px}label{display:block;font-weight:650;margin:18px 0 7px}textarea{width:100%;padding:10px;font:inherit;resize:vertical;border:1px solid #b7c7bc;border-radius:8px}button{background:#174d3e;color:#fff;padding:10px 16px;font:inherit;font-weight:600;border:0;border-radius:8px;margin-top:12px}#gate{background:#fff7dd;color:#5d481a}[hidden]{display:none!important}`;
}

export function fixtureScript(): string {
  // All variable content (including the actual prompt) is rendered as text, not markup.
  return `"use strict";
const byId=(id)=>document.getElementById(id);
const mode=globalThis.__avmFixtureScenario || 'success';
if(mode==='captcha' || mode==='auth' || mode==='ui_changed'){
  byId('ask').hidden=true;
  const gate=byId('gate'); gate.hidden=false;
  gate.dataset.code=mode==='captcha'?'CAPTCHA_REQUIRED':mode==='auth'?'AUTH_REQUIRED':'UI_CHANGED';
  gate.textContent=mode==='captcha'?'Yerel test senaryosu: insan doğrulaması gerekiyor.':mode==='auth'?'Yerel test senaryosu: oturum açılması gerekiyor.':'Yerel test senaryosu: beklenen form mevcut değil.';
}
byId('ask').addEventListener('submit',(e)=>{
  e.preventDefault();
  if(byId('ask').hidden || !byId('prompt').value.trim())return;
  byId('user-message').textContent=byId('prompt').value;
  byId('ask').hidden=true; byId('sent').hidden=false;
  byId('evidence-answer').hidden=false;
  const status=byId('answer-status');
  status.dataset.state='streaming'; status.textContent='Yanıt hazırlanıyor…';
  byId('answer-body').textContent='Yerel test için hazırlanmış';
  if(mode==='partial')return;
  setTimeout(()=>{
    byId('answer-body').textContent=${JSON.stringify(sample)};
    status.dataset.state='complete'; status.textContent='Tamamlandı · Test modeli fixture-tr-v1';
  },140);
});
document.documentElement.dataset.fixtureReady='1';`;
}

async function chromePath(): Promise<string> {
  const configured = process.env.AVM_CHROME_PATH;
  const candidates = configured
    ? [configured]
    : [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        chromium.executablePath(),
      ];
  for (const path of candidates) {
    if (!path || !isAbsolute(path)) continue;
    try {
      await access(path, constants.X_OK);
      return path;
    } catch {
      /* try next installed binary */
    }
  }
  throw new FixtureError(
    "BROWSER_UNAVAILABLE",
    "Chrome/Chromium bulunamadı. Kurulu tarayıcının tam yolunu AVM_CHROME_PATH ile belirtin.",
  );
}

export interface FixtureOptions {
  origin: string;
  expectedPort: number;
  prompt: string;
  accountId: string;
  scenario: FixtureScenario;
  signal?: AbortSignal;
  onStage: (stage: FixtureStage) => void;
}

export async function captureFixture(opts: FixtureOptions): Promise<{
  text: string;
  url: string;
  observedModel: string;
  webSearch: "OFF";
  screenshots: Array<{ label: string; bytes: Buffer }>;
}> {
  if (
    !isFixtureOrigin(opts.origin, opts.expectedPort) ||
    !scenarios.has(opts.scenario)
  ) {
    throw new FixtureError(
      "INVALID_TARGET",
      "Runner yalnızca yapılandırılan yerel test sunucusuna erişebilir.",
    );
  }
  if (
    !opts.accountId ||
    typeof opts.prompt !== "string" ||
    !opts.prompt.trim() ||
    opts.prompt.length > 50000
  ) {
    throw new FixtureError("INVALID_TARGET", "Test hesabı veya soru geçersiz.");
  }
  let browser: Browser | undefined;
  const stop = () => {
    if (browser) void browser.close().catch(() => {});
  };
  const checkSignal = () => {
    if (opts.signal?.aborted)
      throw new FixtureError("CANCELLED", "Çalıştırma durduruldu.");
  };
  opts.signal?.addEventListener("abort", stop, { once: true });
  try {
    checkSignal();
    const executablePath = await chromePath();
    try {
      // launch() uses a new disposable profile, never the OS user's Chrome profile.
      browser = await chromium.launch({
        executablePath,
        headless: true,
        chromiumSandbox: true,
        timeout: 15000,
        args: [
          "--disable-background-networking",
          "--disable-component-update",
          "--disable-sync",
          "--no-first-run",
          "--disable-domain-reliability",
          "--no-proxy-server",
        ],
      });
    } catch {
      throw new FixtureError(
        "BROWSER_UNAVAILABLE",
        "Yalıtılmış Chrome başlatılamadı. Tarayıcıyı ve işletim sistemi izinlerini kontrol edin.",
      );
    }
    checkSignal();
    const context = await browser.newContext({
      viewport: { width: 1100, height: 920 },
      deviceScaleFactor: 1,
      locale: "tr-TR",
      acceptDownloads: false,
      serviceWorkers: "block",
      permissions: [],
      offline: false,
    });
    await context.route("**/*", (route) => {
      const r = route.request();
      const url = new URL(r.url());
      const allowed =
        r.method() === "GET" &&
        url.origin === opts.origin &&
        allowedPaths.has(url.pathname) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash;
      return allowed ? route.continue() : route.abort("blockedbyclient");
    });
    // The local test page does not use WebSockets. Never let a modified page connect to one.
    await context.routeWebSocket("**/*", (ws) => ws.close());
    await context.addInitScript((scenario) => {
      Object.defineProperty(globalThis, "__avmFixtureScenario", {
        value: scenario,
      });
    }, opts.scenario);
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    const url = opts.origin + "/fixture";
    const opened = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 6000,
    });
    if (!opened?.ok() || page.url() !== url)
      throw new FixtureError(
        "UI_CHANGED",
        "Yerel test sayfası beklenen adreste açılmadı.",
      );
    await page
      .locator('html[data-fixture-ready="1"]')
      .waitFor({ state: "attached" });
    const gate = page.locator("#gate");
    if (await gate.isVisible()) {
      const gateCode = await gate.getAttribute("data-code");
      if (gateCode === "CAPTCHA_REQUIRED" || gateCode === "AUTH_REQUIRED") {
        throw new FixtureError(
          gateCode,
          "Yerel test kontrolü etkin; doğrulama yapılmadan durduruldu.",
        );
      }
      throw new FixtureError(
        "UI_CHANGED",
        "Test sayfasındaki beklenen soru alanı değişti.",
      );
    }
    await page.locator("#prompt").fill(opts.prompt);
    await page.locator("#submit").click();
    opts.onStage("WAITING_RESPONSE");
    try {
      await page
        .locator('#answer-status[data-state="complete"]')
        .waitFor({ state: "visible", timeout: 4000 });
    } catch {
      checkSignal();
      throw new FixtureError(
        "TIMED_OUT",
        "Tamamlanma sinyali gelmedi; kısmi metin ve görsel yayınlanmadı.",
      );
    }
    const answer = page.locator("#answer-body");
    const text = await answer.innerText();
    const observedModel = (
      await page.locator("#model-label").innerText()
    ).trim();
    const webSearch = (await page.locator("#search-label").innerText()).trim();
    if (
      !text.trim() ||
      observedModel !== MODEL ||
      webSearch !== "OFF" ||
      (await page.locator("#user-message").textContent()) !== opts.prompt ||
      page.url() !== url
    ) {
      throw new FixtureError(
        "UI_CHANGED",
        "Gönderilen soru, tamamlanmış yanıt veya model bağlamı doğrulanamadı.",
      );
    }
    opts.onStage("CAPTURING");
    const screenshots = [];
    for (const [selector, label] of [
      ["#evidence-question", "01 · Gönderilen soru ve model"],
      ["#evidence-answer", "02 · Tamamlanan yanıt"],
    ]) {
      checkSignal();
      const bytes = await page
        .locator(selector)
        .screenshot({ type: "png", animations: "disabled", timeout: 8000 });
      if (
        bytes.length < 100 ||
        bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a"
      )
        throw new FixtureError("FAILED", "PNG kanıtı oluşturulamadı.");
      screenshots.push({ label, bytes });
    }
    return {
      text,
      url: page.url(),
      observedModel,
      webSearch: "OFF",
      screenshots,
    };
  } catch (err) {
    checkSignal();
    if (err instanceof FixtureError) throw err;
    throw new FixtureError(
      "UI_CHANGED",
      "Yerel sayfa okunamadı veya kanıt eksik; başarısız koşu kaydedildi.",
    );
  } finally {
    opts.signal?.removeEventListener("abort", stop);
    if (browser) await browser.close().catch(() => {});
  }
}
