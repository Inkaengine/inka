/**
 * Images compared by LIKENESS rather than by pixel: is it the same picture,
 * drawn the same size?
 *
 * Two sites may draw one upload from different copies — one from its 1200px
 * scale, the other from the 600px its srcset picks — and scale each to the
 * same box. Every pixel then differs a little and nothing about the picture
 * does, so a pixel diff can only be told to look away (a mask), and a mask
 * also looks away from the picture going missing, being swapped, or cropped.
 *
 * Likeness is a difference hash (dHash): the image in grey, shrunk by area
 * averaging to 9x8, and one bit per pair of horizontal neighbours — is the
 * right one brighter? Shrinking that far removes what resampling changes
 * (edges, fine texture) and keeps what makes the picture this picture (where
 * it is light and dark). Two copies of one picture land a few bits apart; a
 * different one, a crop of it or an empty box lands far more.
 *
 * The PNGs are the runner's own element screenshots (Playwright: 8-bit RGB or
 * RGBA, not interlaced), decoded here with node's zlib, so the engine takes
 * no image dependency. Anything else is refused, not guessed at.
 */
import zlib from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** A PNG buffer → { width, height, data } with `data` RGBA, 4 bytes a pixel. */
export function decodePng(buffer) {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error("decodePng: not a PNG");
  let header = null;
  const idat = [];
  for (let at = 8; at < buffer.length; ) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString("latin1", at + 4, at + 8);
    const data = buffer.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        depth: data[8],
        colour: data[9],
        interlace: data[12],
      };
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    at += 12 + length;
  }
  if (!header) throw new Error("decodePng: no IHDR chunk");
  const { width, height, depth, colour, interlace } = header;
  if (depth !== 8) throw new Error(`decodePng: bit depth ${depth}; only 8-bit PNGs (a screenshot) are read`);
  const channels = CHANNELS[colour];
  if (!channels) throw new Error(`decodePng: colour type ${colour}; only grey, RGB and their alpha forms are read`);
  if (interlace) throw new Error("decodePng: interlaced PNGs are not read");
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length !== height * (stride + 1)) {
    throw new Error(`decodePng: ${raw.length} bytes of image data for ${width}x${height}x${channels}`);
  }
  const data = new Uint8ClampedArray(width * height * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? row[i - channels] : 0;
      const up = prev[i];
      const upLeft = i >= channels ? prev[i - channels] : 0;
      let predictor;
      if (filter === 0) predictor = 0;
      else if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      } else throw new Error(`decodePng: row ${y} has filter ${filter}`);
      row[i] = (line[i] + predictor) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const px = row.subarray(x * channels, (x + 1) * channels);
      const rgb = channels < 3 ? [px[0], px[0], px[0]] : [px[0], px[1], px[2]];
      const alpha = channels === 2 || channels === 4 ? px[channels - 1] : 255;
      data.set([...rgb, alpha], (y * width + x) * 4);
    }
    prev = row;
  }
  return { width, height, data };
}

/** The image in grey (over white where it is transparent), shrunk to w x h by area averaging. */
function shrinkGrey({ width, height, data }, w, h) {
  if (!width || !height) throw new Error("dHash: an image with no pixels has no likeness");
  const out = new Float64Array(w * h);
  for (let oy = 0; oy < h; oy++) {
    const y0 = Math.floor((oy * height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((oy + 1) * height) / h));
    for (let ox = 0; ox < w; ox++) {
      const x0 = Math.floor((ox * width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((ox + 1) * width) / w));
      let sum = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * width + x) * 4;
          const a = data[i + 3] / 255;
          const grey = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          sum += grey * a + 255 * (1 - a);
        }
      }
      out[oy * w + ox] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

/** The difference hash: 64 bits, as 16 hex digits. */
export function dHash(image) {
  const grey = shrinkGrey(image, 9, 8);
  let bits = "";
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) bits += grey[y * 9 + x + 1] > grey[y * 9 + x] ? "1" : "0";
  }
  return BigInt(`0b${bits}`).toString(16).padStart(16, "0");
}

/** How many of the 64 bits two hashes disagree on. */
export function hashDistance(a, b) {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  for (; x; x >>= 1n) n += Number(x & 1n);
  return n;
}

/**
 * Two copies of one picture, resampled differently, stay within this many
 * bits; a different picture, a crop or an empty box is well past it (on
 * average 32 of 64 differ between unrelated pictures).
 */
export const MAX_DISTANCE = 10;
/** How far a box may differ, in px each way, and still be the same size. */
const SIZE_SLACK = 2;

/**
 * Findings for the images both sides compare by likeness. Each is
 * `{ where, drawn: { w, h }, hash }`, in document order; the two lists pair
 * up in that order. A count that differs is the finding on its own: pairing
 * the rest would set unrelated pictures side by side.
 */
export function likenessFindings(ours, source, { maxDistance = MAX_DISTANCE } = {}) {
  if (ours.length !== source.length) {
    const more = ours.length > source.length ? ours : source;
    const name = `${more[source.length < ours.length ? source.length : ours.length].where} image`;
    return [
      {
        name,
        verdict:
          ours.length < source.length
            ? `missing from ours (${source.length} on the source)`
            : `only on ours (${ours.length})`,
      },
    ];
  }
  return ours.flatMap((img, i) => {
    const theirs = source[i];
    const name = `${img.where} image`;
    const size = `${img.drawn.w}x${img.drawn.h}`;
    if (
      Math.abs(img.drawn.w - theirs.drawn.w) > SIZE_SLACK ||
      Math.abs(img.drawn.h - theirs.drawn.h) > SIZE_SLACK
    ) {
      return [{ name, verdict: `drawn ${size} on ours, ${theirs.drawn.w}x${theirs.drawn.h} on the source` }];
    }
    const distance = hashDistance(img.hash, theirs.hash);
    if (distance > maxDistance) {
      return [{ name, verdict: `a different picture (${distance} of 64 bits differ) at ${size}` }];
    }
    return [];
  });
}

/**
 * Each rendered element matching the `alike` selectors, in document order:
 * where it sits, the box it is drawn in, and the likeness hash of its own
 * screenshot. An image still loading is waited for (it is scrolled to, which
 * starts a lazy one); one that never finishes fails the page, since an empty
 * box would hash as some picture. `page` is a Playwright page; `timeout`,
 * in ms, bounds each wait.
 */
export async function shootAlike(page, selectors, { timeout }) {
  if (!selectors.length) return [];
  const all = page.locator(selectors.join(", "));
  const shots = [];
  // Put the page back where it was after: left scrolled to the last image,
  // the full-page shot that follows draws the page's fixed and sticky chrome
  // a second time where the scroll stopped.
  const at = await page.evaluate(() => [window.scrollX, window.scrollY]);
  try {
    await shootEach(all, shots, timeout);
  } finally {
    await page.evaluate(([x, y]) => window.scrollTo(x, y), at);
  }
  return shots;
}

async function shootEach(all, shots, timeout) {
  for (let i = 0, n = await all.count(); i < n; i++) {
    const el = all.nth(i);
    const rendered = await el.evaluate((node) => {
      const r = node.getBoundingClientRect();
      return r.width > 0 || r.height > 0;
    });
    if (!rendered) continue;
    await el.scrollIntoViewIfNeeded({ timeout: timeout });
    await el.evaluate(
      (node, ms) =>
        node.tagName !== "IMG" || node.complete
          ? null
          : new Promise((resolve, reject) => {
              node.addEventListener("load", resolve, { once: true });
              node.addEventListener("error", () => reject(new Error(`image did not load: ${node.currentSrc}`)), { once: true });
              setTimeout(() => reject(new Error(`image still loading after ${ms}ms: ${node.currentSrc}`)), ms);
            }),
      timeout,
    );
    const box = await el.boundingBox();
    const where = await el.evaluate((node) =>
      node.closest("footer") ? "footer" : node.closest("header") ? "header" : node.closest("main") ? "main" : "page",
    );
    const png = await el.screenshot({ animations: "disabled", timeout: timeout });
    shots.push({ where, drawn: { w: Math.round(box.width), h: Math.round(box.height) }, hash: dHash(decodePng(png)) });
  }
}
