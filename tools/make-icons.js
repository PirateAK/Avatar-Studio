#!/usr/bin/env node
/* tools/make-icons.js — renders icons/icon-192.png and icons/icon-512.png
   with no dependencies (tiny PNG encoder + manual rasteriser). */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/* ------------------------------------------------------------- PNG writer */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePNG(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;                          // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;    // bit depth
  ihdr[9] = 6;    // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------ rasterizer */
function makeCanvas(size) {
  const buf = Buffer.alloc(size * size * 4);
  const set = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    const al = a / 255;
    buf[i] = Math.round(r * al + buf[i] * (1 - al));
    buf[i + 1] = Math.round(g * al + buf[i + 1] * (1 - al));
    buf[i + 2] = Math.round(b * al + buf[i + 2] * (1 - al));
    buf[i + 3] = Math.max(buf[i + 3], a);
  };
  const rect = (x, y, w, h, c) => {
    for (let yy = Math.round(y); yy < y + h; yy++)
      for (let xx = Math.round(x); xx < x + w; xx++) set(xx, yy, c[0], c[1], c[2], c[3] ?? 255);
  };
  const circle = (cx, cy, r, c) => {
    for (let y = Math.floor(cy - r); y <= cy + r; y++)
      for (let x = Math.floor(cx - r); x <= cx + r; x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) set(x, y, c[0], c[1], c[2], c[3] ?? 255);
  };
  const triangle = (p, c) => {
    const xs = p.map(v => v[0]), ys = p.map(v => v[1]);
    const minX = Math.floor(Math.min(...xs)), maxX = Math.ceil(Math.max(...xs));
    const minY = Math.floor(Math.min(...ys)), maxY = Math.ceil(Math.max(...ys));
    const [a, b, d] = p;
    const sign = (p1, p2, p3) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
    for (let y = minY; y <= maxY; y++)
      for (let x = minX; x <= maxX; x++) {
        const pt = [x, y];
        const d1 = sign(pt, a, b), d2 = sign(pt, b, d), d3 = sign(pt, d, a);
        const neg = d1 < 0 || d2 < 0 || d3 < 0, pos = d1 > 0 || d2 > 0 || d3 > 0;
        if (!(neg && pos)) set(x, y, c[0], c[1], c[2], c[3] ?? 255);
      }
  };
  const gradientBg = (c1, c2) => {
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const t = (x + y) / (size * 2);
        set(x, y,
          Math.round(c1[0] + (c2[0] - c1[0]) * t),
          Math.round(c1[1] + (c2[1] - c1[1]) * t),
          Math.round(c1[2] + (c2[2] - c1[2]) * t), 255);
      }
  };
  return { buf, rect, circle, triangle, gradientBg };
}

/* --------------------------------------------------------------- artwork */
function renderIcon(size) {
  const c = makeCanvas(size);
  c.gradientBg([24, 26, 32], [14, 15, 19]);
  /* frame */
  c.rect(0.07 * size, 0.07 * size, 0.86 * size, 0.86 * size, [47, 55, 72]);
  c.rect(0.09 * size, 0.09 * size, 0.82 * size, 0.82 * size, [18, 19, 24]);
  /* six viewport tiles (2 wide x 3 tall), centre one highlighted */
  const x0 = 0.22 * size, y0 = 0.17 * size, tw = 0.26 * size, th = 0.17 * size, gap = 0.04 * size;
  for (let r = 0; r < 3; r++) {
    for (let col = 0; col < 2; col++) {
      const lit = r === 1 && col === 0;
      c.rect(x0 + col * (tw + gap), y0 + r * (th + gap), tw, th,
        lit ? [79, 156, 245] : [58, 62, 72]);
    }
  }
  /* little cube inside the lit tile */
  const cx = x0 + tw / 2, cy = y0 + th + (th + gap) / 2;
  const s = 0.055 * size;
  c.triangle([[cx, cy - s], [cx + s * 0.9, cy - s * 0.4], [cx - s * 0.9, cy - s * 0.4]], [232, 233, 236]);
  c.rect(cx - s * 0.9, cy - s * 0.4, s * 1.8, s * 1.1, [200, 202, 208]);
  /* sparkle */
  c.circle(0.73 * size, 0.19 * size, 0.04 * size, [99, 162, 255]);
  /* prompt bar */
  c.rect(0.22 * size, 0.79 * size, 0.56 * size, 0.086 * size, [79, 140, 245]);
  c.circle(0.275 * size, 0.833 * size, 0.02 * size, [11, 18, 32]);
  c.rect(0.32 * size, 0.817 * size, 0.35 * size, 0.032 * size, [11, 18, 32]);
  return c.buf;
}

/* ------------------------------------------------------------------ main */
const outDir = path.join(__dirname, '..', 'icons');
fs.mkdirSync(outDir, { recursive: true });
for (const size of [192, 512]) {
  const png = encodePNG(size, size, renderIcon(size));
  const file = path.join(outDir, `icon-${size}.png`);
  fs.writeFileSync(file, png);
  console.log(`wrote ${path.relative(process.cwd(), file)} (${png.length} bytes)`);
}
