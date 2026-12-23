import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { existsSync } from "node:fs";
import jpeg from "jpeg-js";
import pngjs from "pngjs";
import { chromium } from "playwright-core";
import {
  validateScreenshots,
  validateScreenshotsAsync,
} from "../server/image-intake.ts";
import { ApiError } from "../server/types.ts";

const width = 91,
  height = 37,
  pixels = Buffer.alloc(width * height * 4);
for (let i = 0; i < pixels.length; i += 4) {
  pixels[i] = i % 197;
  pixels[i + 1] = (i >> 3) % 151;
  pixels[i + 2] = 181;
  pixels[i + 3] = 255;
}
const input = { width, height, data: pixels };
const png = pngjs.PNG.sync.write(
    Object.assign(new pngjs.PNG({ width, height }), { data: pixels }),
  ),
  jpg = jpeg.encode(input, 85).data;
const wire = (mime: string, b: Buffer) => ({
  mime,
  dataBase64: b.toString("base64"),
});
const rejects = (value: unknown, status = 400) =>
  assert.throws(
    () => validateScreenshots(value),
    (e) => e instanceof ApiError && e.status === status,
  );
function chunk(kind: string, d: Buffer) {
  const out = Buffer.alloc(12 + d.length);
  out.writeUInt32BE(d.length, 0);
  out.write(kind, 4, "latin1");
  d.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + d.length)), out.length - 4);
  return out;
}
function pngChunkAt(b: Buffer, kind: string) {
  for (let p = 8; p + 12 <= b.length; p += 12 + b.readUInt32BE(p))
    if (b.toString("latin1", p + 4, p + 8) === kind) return p;
  throw Error("fixture chunk not found");
}

test("native pixel decoders: retain exact PNG + JPEG bytes, type, dimensions and SHA-256", () => {
  const result = validateScreenshots([
    wire("image/png", png),
    wire("image/jpeg", jpg),
  ]);
  for (const [i, b] of [png, jpg].entries()) {
    const r = result[i];
    assert.ok(r.bytes.equals(b));
    assert.equal(r.width, width);
    assert.equal(r.height, height);
    assert.equal(r.sha256, createHash("sha256").update(b).digest("hex"));
  }
  assert.equal(result[1].mime, "image/jpeg");
});
test("exact MIME, canonical base64, unique files, count/byte quotas", () => {
  for (const v of [
    null,
    {},
    [],
    ["bad"],
    [wire("IMAGE/PNG", png)],
    [wire("image/webp", png)],
    [wire("image/jpeg", png)],
    [wire("image/png", jpg)],
    [{ mime: "image/png", dataBase64: "!!!!" }],
    [
      {
        mime: "image/png",
        dataBase64: "data:image/png;base64," + png.toString("base64"),
      },
    ],
    [wire("image/png", png), wire("image/png", png)],
  ])
    rejects(v);
  rejects(Array(5).fill(wire("image/png", png)), 413);
  rejects([wire("image/png", Buffer.alloc(3 * 1024 * 1024 + 1))], 413);
  const near = { mime: "image/png", dataBase64: "A".repeat(4 * 1024 * 1024) };
  rejects([near, near, wire("image/png", png)], 413);
});
test("PNG validates CRC, precise IDAT end, raster bounds and final IEND; metadata is rejected, not silently stripped", () => {
  const badCRC = Buffer.from(png);
  badCRC[pngChunkAt(png, "IDAT") + 9] ^= 1;
  const header = Buffer.from(png.subarray(16, 29));
  header.writeUInt32BE(15000, 0);
  header.writeUInt32BE(15000, 4);
  const big = Buffer.concat([
    png.subarray(0, 8),
    chunk("IHDR", header),
    png.subarray(33),
  ]);
  rejects([wire("image/png", big)], 413);
  const id = pngChunkAt(png, "IDAT"),
    end = id + 12 + png.readUInt32BE(id);
  const extraCompressionBytes = Buffer.concat([
    png.subarray(0, id),
    chunk(
      "IDAT",
      Buffer.concat([png.subarray(id + 8, end - 4), Buffer.from([0])]),
    ),
    png.subarray(end),
  ]);
  for (const b of [
    png.subarray(0, -1),
    Buffer.concat([png, Buffer.from("tail")]),
    badCRC,
    extraCompressionBytes,
    Buffer.concat([
      png.subarray(0, 33),
      chunk("tEXt", Buffer.from("note\0test")),
      png.subarray(33),
    ]),
  ])
    rejects([wire("image/png", b)]);
});
test("baseline JPEG validates terminating EOI exactly, exact entropy boundary and metadata policy", () => {
  const eoi = jpg.length - 2;
  for (const b of [
    jpg.subarray(0, -1),
    Buffer.concat([jpg, Buffer.from("tail")]),
    Buffer.concat([
      jpg.subarray(0, eoi),
      Buffer.from("extra"),
      jpg.subarray(eoi),
    ]),
    Buffer.concat([
      jpg.subarray(0, 2),
      Buffer.from([255, 254, 0, 3, 65]),
      jpg.subarray(2),
    ]),
  ])
    rejects([wire("image/jpeg", b)]);
});
test("HTTP worker serializes jobs, returns actual Buffer, handles abort and releases its slot", async () => {
  const value = [wire("image/png", png), wire("image/jpeg", jpg)];
  const first = validateScreenshotsAsync(value);
  await assert.rejects(
    validateScreenshotsAsync(value),
    (e) => e instanceof ApiError && e.status === 429,
  );
  const r = await first;
  assert.equal(r.length, 2);
  assert.ok(Buffer.isBuffer(r[1].bytes));
  assert.ok(r[1].bytes.equals(jpg));
  const ctl = new AbortController();
  const active = validateScreenshotsAsync(value, ctl.signal);
  ctl.abort();
  await assert.rejects(
    active,
    (e) => e instanceof ApiError && e.status === 400,
  );
  await assert.rejects(
    validateScreenshotsAsync([wire("image/png", jpg)]),
    (e) => e instanceof ApiError && e.status === 400,
  );
  assert.equal(
    (await validateScreenshotsAsync([wire("image/png", png)]))[0].height,
    height,
  );
});
test(
  "real Chrome local screenshot: full original PNG and Chromium ICC JPEG accepted",
  { skip: process.env.AVM_TEST_BROWSER !== "1", timeout: 25000 },
  async () => {
    const executablePath = [
      process.env.AVM_CHROME_PATH,
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
      chromium.executablePath(),
    ].find((p) => p && existsSync(p));
    assert.ok(executablePath, "Chrome/Chromium bulunamadı.");
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      chromiumSandbox: true,
      args: ["--disable-background-networking"],
    });
    try {
      const context = await browser.newContext({
        viewport: { width: 450, height: 255 },
        deviceScaleFactor: 1,
        serviceWorkers: "block",
      });
      await context.route("**/*", (r) => r.abort());
      const p = await context.newPage();
      await p.setContent(
        '<!doctype html><meta charset="utf-8"><h1>Yerel test</h1><p>Canlı sağlayıcı yok.</p>',
      );
      for (const type of ["png", "jpeg"] as const) {
        const b = await p.screenshot({ type });
        const [row] = validateScreenshots([wire("image/" + type, b)]);
        assert.equal(row.width, 450);
        assert.equal(row.height, 255);
        assert.ok(row.bytes.equals(b));
      }
    } finally {
      await browser.close();
    }
  },
);
