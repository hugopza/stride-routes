// Generates Stride's original PWA icons (SVG + PNG) with zero dependencies.
// Design: black rounded square with three forward-slanted rising bars (stride / progress).
// Usage: node scripts/generate-icons.mjs
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "public", "icons");
mkdirSync(outDir, { recursive: true });

const INK = [17, 17, 17]; // #111111
const ACCENT = [255, 255, 255]; // #FFFFFF (monochrome)

// Bars in a 512 grid: [x, topY], width 60, bottom 380, slant 44.
const BARS = [
  [108, 304],
  [202, 226],
  [296, 140],
];
const W = 60;
const BOTTOM = 380;
const SLANT = 44;

function barPolys(scale = 1, cx = 256, cy = 256) {
  const tf = ([x, y]) => [cx + (x - cx) * scale, cy + (y - cy) * scale];
  return BARS.map(([x, top]) =>
    [
      [x, BOTTOM],
      [x + W, BOTTOM],
      [x + W + SLANT, top],
      [x + SLANT, top],
    ].map(tf),
  );
}

function svg({ maskable = false } = {}) {
  const polys = barPolys(maskable ? 0.8 : 1);
  const bg = maskable
    ? `<rect width="512" height="512" fill="rgb(${INK})"/>`
    : `<rect width="512" height="512" rx="112" fill="rgb(${INK})"/>`;
  const shapes = polys
    .map((p) => `<polygon points="${p.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}" fill="rgb(${ACCENT})"/>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${bg}${shapes}</svg>\n`;
}

function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inRoundRect(x, y, r) {
  const cx = Math.min(Math.max(x, r), 512 - r);
  const cy = Math.min(Math.max(y, r), 512 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function rasterize(size, { maskable = false, rounded = true } = {}) {
  const polys = barPolys(maskable ? 0.8 : 1);
  const S = 4; // supersampling
  const px = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let pxi = 0; pxi < size; pxi++) {
      let bgHits = 0;
      let fgHits = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const x = ((pxi + (sx + 0.5) / S) / size) * 512;
          const y = ((py + (sy + 0.5) / S) / size) * 512;
          const inBg = maskable || !rounded ? true : inRoundRect(x, y, 112);
          if (!inBg) continue;
          bgHits++;
          if (polys.some((p) => inPoly(x, y, p))) fgHits++;
        }
      }
      const total = S * S;
      const a = bgHits / total;
      const f = bgHits ? fgHits / bgHits : 0;
      const i = (py * size + pxi) * 4;
      for (let c = 0; c < 3; c++) px[i + c] = Math.round(INK[c] * (1 - f) + ACCENT[c] * f);
      px[i + 3] = Math.round(a * 255);
    }
  }
  return encodePng(size, px);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

writeFileSync(join(outDir, "icon.svg"), svg());
writeFileSync(join(outDir, "icon-maskable.svg"), svg({ maskable: true }));
writeFileSync(join(outDir, "icon-192.png"), rasterize(192));
writeFileSync(join(outDir, "icon-512.png"), rasterize(512));
writeFileSync(join(outDir, "icon-maskable-512.png"), rasterize(512, { maskable: true }));
// iOS applies its own rounding: full-bleed background.
writeFileSync(join(outDir, "apple-touch-icon.png"), rasterize(180, { rounded: false }));
console.log("icons written to", outDir);
