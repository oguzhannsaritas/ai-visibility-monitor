import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import {
  fixturePage,
  fixtureScript,
  fixtureStyle,
  captureFixture,
  isFixtureOrigin,
  type FixtureScenario,
} from "../runner/fixture.ts";

test("runner only accepts its literal loopback origin and expected port", async () => {
  assert.equal(isFixtureOrigin("http://127.0.0.1:4317", 4317), true);
  for (const value of [
    "http://127.0.0.1:4318",
    "http://localhost:4317",
    "http://127.0.0.1:4317/path",
    "http://127.0.0.1:4317/",
    "https://example.com",
    "http://user@127.0.0.1:4317",
  ]) {
    assert.equal(isFixtureOrigin(value, 4317), false, value);
  }
  await assert.rejects(
    captureFixture({
      origin: "https://example.invalid",
      expectedPort: 4317,
      prompt: "test",
      accountId: "fixture",
      scenario: "success",
      onStage() {},
    }),
    { code: "INVALID_TARGET" },
  );
});

test("fixture HTML and JavaScript expose explicit completion and test-data provenance", () => {
  assert.match(fixturePage(), /Canlı sağlayıcı değil/);
  assert.match(fixturePage(), /\/fixture\/client\.js/);
  assert.match(fixtureScript(), /status\.dataset\.state='complete'/);
  assert.ok(fixtureStyle().length > 0);
});

test(
  "browser evidence, failure isolation and cancellation (real Chrome; opt-in)",
  { skip: process.env.AVM_TEST_BROWSER !== "1", timeout: 65000 },
  async () => {
    const srv: Server = createServer((req, res) => {
      const assets: Record<string, [string, string]> = {
        "/fixture": ["text/html", fixturePage()],
        "/fixture/client.js": ["text/javascript", fixtureScript()],
        "/fixture/style.css": ["text/css", fixtureStyle()],
      };
      const asset = assets[req.url || ""];
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'none'; object-src 'none'; form-action 'none'",
      );
      if (req.method !== "GET" || !asset) {
        res.writeHead(404).end();
        return;
      }
      res
        .writeHead(200, { "Content-Type": asset[0] + "; charset=utf-8" })
        .end(asset[1]);
    });
    srv.listen(0, "127.0.0.1");
    try {
      await once(srv, "listening");
      const address = srv.address();
      assert.ok(address && typeof address !== "string");
      const origin = "http://127.0.0.1:" + address.port;
      const stages: string[] = [];
      const base = {
        origin,
        expectedPort: address.port,
        prompt: "Türkiye’de hangi şirketler var? <b>Bu yalnızca metin.</b>",
        accountId: "fixture-a",
        onStage: (s: string) => stages.push(s),
      };
      const result = await captureFixture({ ...base, scenario: "success" });
      assert.deepEqual(stages, ["WAITING_RESPONSE", "CAPTURING"]);
      assert.equal(result.url, origin + "/fixture");
      assert.equal(result.observedModel, "fixture-tr-v1");
      assert.equal(result.webSearch, "OFF");
      assert.match(result.text, /1\. ExampleBrand/);
      assert.match(result.text, /2\. Infoset/);
      assert.equal(result.screenshots.length, 2);
      for (const { bytes } of result.screenshots) {
        assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a");
        assert.ok(bytes.readUInt32BE(16) > 300);
        assert.ok(bytes.readUInt32BE(20) > 100);
      }
      assert.ok(
        !result.screenshots[0].bytes.equals(result.screenshots[1].bytes),
      );
      const failureCodes: Partial<Record<FixtureScenario, string>> = {
        captcha: "CAPTCHA_REQUIRED",
        auth: "AUTH_REQUIRED",
        partial: "TIMED_OUT",
        ui_changed: "UI_CHANGED",
      };
      for (const [scenario, code] of Object.entries(failureCodes)) {
        stages.length = 0;
        await assert.rejects(
          captureFixture({ ...base, scenario: scenario as FixtureScenario }),
          { code },
        );
        assert.ok(!stages.includes("CAPTURING"));
      }
      const ctl = new AbortController();
      ctl.abort();
      await assert.rejects(
        captureFixture({ ...base, scenario: "success", signal: ctl.signal }),
        { code: "CANCELLED" },
      );
    } finally {
      await new Promise<void>((resolve) => {
        srv.closeAllConnections();
        srv.close(() => resolve());
      });
    }
  },
);
