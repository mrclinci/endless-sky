// Generates the app icons as PNG without any dependencies.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const inPoly = (x, y, pts) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
// plane silhouette in unit coords (0..1), nose pointing up-right
const planeShape = [[0.5, 0.18], [0.555, 0.3], [0.56, 0.45], [0.86, 0.58], [0.86, 0.64], [0.56, 0.57], [0.55, 0.74], [0.65, 0.81], [0.65, 0.85], [0.5, 0.82], [0.35, 0.85], [0.35, 0.81], [0.45, 0.74], [0.44, 0.57], [0.14, 0.64], [0.14, 0.58], [0.44, 0.45], [0.445, 0.3]];
const rot = (p, a) => { const c = Math.cos(a), s = Math.sin(a); const x = p[0] - 0.5, y = p[1] - 0.5; return [0.5 + x * c - y * s, 0.52 + x * s + y * c]; };
const shape = planeShape.map((p) => rot(p, 0.6));
function sample(u, v) {
  // sky gradient
  let r = 70 + (150 - 70) * v, g = 150 + (215 - 150) * v, b = 240 + (255 - 240) * v;
  const sun = Math.hypot(u - 0.24, v - 0.24);
  if (sun < 0.12) { r = 255; g = 214; b = 74; } else if (sun < 0.17) { const t = (sun - 0.12) / 0.05; r = r * t + 255 * (1 - t); g = g * t + 236 * (1 - t); b = b * t + 160 * (1 - t); }
  const cloud = [[0.3, 0.86, 0.13], [0.48, 0.82, 0.16], [0.68, 0.87, 0.13], [0.84, 0.9, 0.1]];
  for (const [cx, cy, cr] of cloud) if (Math.hypot(u - cx, v - cy) < cr) { r = 255; g = 255; b = 255; }
  if (inPoly(u, v, shape)) { r = 255; g = 92; b = 110; }
  return [r, g, b];
}
function render(size) {
  const buf = Buffer.alloc(size * size * 4), SS = 3;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let R = 0, G = 0, B = 0;
    for (let i = 0; i < SS; i++) for (let j = 0; j < SS; j++) { const [r, g, b] = sample((x + (i + 0.5) / SS) / size, (y + (j + 0.5) / SS) / size); R += r; G += g; B += b; }
    const k = (y * size + x) * 4, n = SS * SS;
    buf[k] = R / n; buf[k + 1] = G / n; buf[k + 2] = B / n; buf[k + 3] = 255;
  }
  return png(size, size, buf);
}
mkdirSync('public/icons', { recursive: true });
writeFileSync('public/icons/icon-192.png', render(192));
writeFileSync('public/icons/icon-512.png', render(512));
writeFileSync('public/icons/apple-touch-icon.png', render(180));
console.log('icons written');
