/**
 * An image compared by likeness: the same picture, whatever copy each site
 * scaled it from, and not a different, cropped or missing one.
 *
 *   node --test packages/compare/likeness.test.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";

import { chromium } from "@playwright/test";

import { decodePng, dHash, hashDistance, likenessFindings, shootAlike } from "./likeness.mjs";

// A PNG as a screenshot is one: 8-bit RGB or RGBA, filtered per row. Written
// here so the decoder is checked against the format, not against itself.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
/** `pixel(x, y)` → [r, g, b]. `filter` is the row filter every row uses. */
function encodePng(w, h, pixel, { alpha = false, filter = 0 } = {}) {
  const bpp = alpha ? 4 : 3;
  const raw = [];
  let prev = Buffer.alloc(w * bpp);
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(w * bpp);
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x, y);
      row.set(alpha ? [r, g, b, 255] : [r, g, b], x * bpp);
    }
    const out = Buffer.alloc(w * bpp);
    for (let i = 0; i < row.length; i++) {
      const left = i >= bpp ? row[i - bpp] : 0;
      const up = prev[i];
      const upLeft = i >= bpp ? prev[i - bpp] : 0;
      const p = left + up - upLeft;
      const paeth =
        Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - upLeft)
          ? left
          : Math.abs(p - up) <= Math.abs(p - upLeft)
            ? up
            : upLeft;
      const predictor = [0, left, up, (left + up) >> 1, paeth][filter];
      out[i] = (row[i] - predictor) & 0xff;
    }
    raw.push(Buffer.from([filter]), out);
    prev = row;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(raw))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// A picture defined in the unit square, so it can be drawn at any size, as a
// site serves one upload at several: bands of colour and a disc, like artwork.
const artwork = (u, v) => {
  const disc = Math.hypot(u - 0.5, v - 0.5) < 0.18;
  if (disc) return [40, 90, 200];
  const band = Math.floor((v + 0.15 * Math.sin(u * 9)) * 4);
  return [[180, 110, 50], [110, 180, 210], [20, 170, 160], [10, 40, 60]][Math.max(0, Math.min(3, band))];
};
const other = (u, v) => (Math.floor(u * 6) + Math.floor(v * 3)) % 2 ? [230, 230, 230] : [30, 30, 30];
const draw = (picture, w, h, opts) => decodePng(encodePng(w, h, (x, y) => picture((x + 0.5) / w, (y + 0.5) / h), opts));

test("a PNG decodes to its pixels, whatever filter each row was written with", () => {
  for (const filter of [0, 1, 2, 3, 4]) {
    for (const alpha of [false, true]) {
      const img = decodePng(encodePng(3, 2, (x, y) => [x * 100, y * 200, 7], { filter, alpha }));
      assert.equal(img.width, 3);
      assert.equal(img.height, 2);
      // Always RGBA out.
      assert.deepEqual([...img.data.slice(0, 4)], [0, 0, 7, 255], `filter ${filter}`);
      assert.deepEqual([...img.data.slice((1 * 3 + 2) * 4, (1 * 3 + 2) * 4 + 4)], [200, 200, 7, 255], `filter ${filter}`);
    }
  }
});

test("a PNG the decoder does not handle fails, rather than reading as some picture", () => {
  assert.throws(() => decodePng(Buffer.from("not a png")), /not a PNG/);
  const png = encodePng(2, 2, () => [0, 0, 0]);
  // Bit depth 16, which a screenshot never is.
  png[8 + 8 + 8] = 16;
  assert.throws(() => decodePng(png), /bit depth 16/);
});

test("the same picture from two copies of different sizes is alike", () => {
  // The footer artwork: one site draws it from a 1200px copy, the other from
  // a 600px one, each scaled to the same box. Different pixels, same picture.
  const big = dHash(draw(artwork, 1200, 334));
  const small = dHash(draw(artwork, 568, 158));
  assert.ok(hashDistance(big, small) <= 4, `distance ${hashDistance(big, small)}`);
});

test("a different picture is not", () => {
  const a = dHash(draw(artwork, 568, 158));
  assert.ok(hashDistance(a, dHash(draw(other, 568, 158))) > 16);
  // Nor is the same picture cropped to its left half.
  assert.ok(hashDistance(a, dHash(draw((u, v) => artwork(u / 2, v), 568, 158))) > 10);
  // Nor an empty box where the picture should be.
  assert.ok(hashDistance(a, dHash(draw(() => [72, 79, 84], 568, 158))) > 16);
});

const shot = (where, w, h, picture) => ({ where, drawn: { w, h }, hash: dHash(draw(picture, w, h)) });

test("alike images, drawn the same size, are no finding", () => {
  assert.deepEqual(likenessFindings([shot("footer", 568, 158, artwork)], [shot("footer", 568, 158, artwork)]), []);
});

test("an image that is a different picture is a finding, named by where it sits", () => {
  const [finding] = likenessFindings([shot("footer", 568, 158, other)], [shot("footer", 568, 158, artwork)]);
  assert.equal(finding.name, "footer image");
  assert.match(finding.verdict, /^a different picture \(\d+ of 64 bits differ\) at 568x158$/);
});

test("an image drawn a different size is a finding, the picture aside", () => {
  const [finding] = likenessFindings([shot("footer", 400, 111, artwork)], [shot("footer", 568, 158, artwork)]);
  assert.equal(finding.verdict, "drawn 400x111 on ours, 568x158 on the source");
});

test("an image only one side draws is a finding", () => {
  assert.deepEqual(likenessFindings([], [shot("footer", 568, 158, artwork)]), [
    { name: "footer image", verdict: "missing from ours (1 on the source)" },
  ]);
  assert.deepEqual(likenessFindings([shot("main", 100, 50, artwork)], []), [
    { name: "main image", verdict: "only on ours (1)" },
  ]);
});

// Shooting an image scrolls to it (a lazy one only loads in view). The page
// was left there, and the full-page shot taken after it drew the page's
// fixed and sticky chrome a second time, where the scroll had stopped: a
// masthead across the content on every page, both sides, in a different place
// on each.
test("shooting the images compared by likeness leaves the page where it was", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    const png = encodePng(40, 20, (x) => [x * 6, 90, 200]).toString("base64");
    await page.setContent(
      `<body style="margin:0"><div style="height:2000px"></div><footer><img src="data:image/png;base64,${png}"></footer></body>`,
    );
    const shots = await shootAlike(page, ["footer img"], { timeout: 5000 });
    assert.equal(shots.length, 1);
    assert.deepEqual(shots[0].drawn, { w: 40, h: 20 });
    assert.equal(shots[0].where, "footer");
    assert.equal(await page.evaluate(() => window.scrollY), 0);
  } finally {
    await browser.close();
  }
});
