/**
 * desktop/scripts/gen-icon.mjs — 零依赖生成 TPMS 应用图标（PNG + 多尺寸 ICO）
 * 仅用 node:zlib 生成合法 PNG，封装 Windows ICO（16/32/48/64/256）。
 * 产物：desktop/assets/icon.png · desktop/assets/icon.ico（入库）
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.resolve(__dirname, '..', 'assets');

// ── CRC32（PNG 规范）────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

/** RGBA 像素画布 */
function makeCanvas(size) {
  const px = new Uint8Array(size * size * 4);
  return {
    size,
    px,
    set(x, y, r, g, b, a = 255) {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      const i = (y * size + x) * 4;
      px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
    },
    fill(r, g, b, a = 255) {
      for (let i = 0; i < px.length; i += 4) { px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a; }
    },
    toPng() {
      // 每行前加 filter=0
      const raw = Buffer.alloc((size * 4 + 1) * size);
      for (let y = 0; y < size; y++) {
        raw[y * (size * 4 + 1)] = 0;
        raw.set(px.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1);
      }
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(size, 0);
      ihdr.writeUInt32BE(size, 4);
      ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', deflateSync(raw, { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
      ]);
    },
  };
}

/** TPMS 极小曲面徽标：深底 + 双色等值环带（Gyroid 感） */
function drawMark(size) {
  const c = makeCanvas(size);
  // 圆角深色底
  const cx = size / 2, cy = size / 2;
  const R = size * 0.48;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - cx, dy = y - cy;
      const d = Math.hypot(dx, dy);
      const corner = Math.hypot(Math.abs(dx) - (size * 0.36), Math.abs(dy) - (size * 0.36));
      const inRound = d <= R && (Math.abs(dx) < size * 0.36 || Math.abs(dy) < size * 0.36 || corner <= size * 0.12);
      if (!inRound) { c.set(x, y, 0, 0, 0, 0); continue; }
      // 背景深蓝黑
      let r = 10, g = 18, b = 32;
      // Gyroid 启发：sin 场等值环
      const u = (dx / R) * 3.2, v = (dy / R) * 3.2;
      const field = Math.sin(u) * Math.cos(v) + Math.sin(v) * Math.cos(1.4) + Math.cos(0.8) * Math.sin(u + v);
      const t = Math.abs(field);
      if (t < 0.35) {
        // 青色带
        const k = 1 - t / 0.35;
        r = Math.round(8 + 48 * k);
        g = Math.round(145 + 80 * k);
        b = Math.round(178 + 50 * k);
      } else if (t < 0.55) {
        r = 34; g = 211; b = 238;
      }
      c.set(x, y, r, g, b);
    }
  }
  // 中心亮环
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - cx, y - cy);
      const ring = Math.abs(d - size * 0.28);
      if (ring < size * 0.03) {
        const i = (y * size + x) * 4;
        if (c.px[i + 3] > 0) {
          c.set(x, y, 125, 211, 252);
        }
      }
    }
  }
  return c;
}

function pngFromCanvas(size) {
  return drawMark(size).toPng();
}

/** 封装 Windows ICO（PNG 压缩图像，Vista+） */
function buildIco(pngs /* [{size, buf}] */) {
  const count = pngs.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type icon
  header.writeUInt16LE(count, 4);
  const entries = [];
  const blobs = [];
  let offset = 6 + count * 16;
  for (const { size, buf } of pngs) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e[2] = 0; e[3] = 0;
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bitcount
    e.writeUInt32LE(buf.length, 8);
    e.writeUInt32LE(offset, 12);
    entries.push(e);
    blobs.push(buf);
    offset += buf.length;
  }
  return Buffer.concat([header, ...entries, ...blobs]);
}

function main() {
  mkdirSync(ASSETS, { recursive: true });
  const sizes = [16, 32, 48, 64, 256];
  const pngs = sizes.map((s) => ({ size: s, buf: pngFromCanvas(s) }));
  const iconPng = pngs.find((p) => p.size === 256).buf;
  const iconIco = buildIco(pngs);
  const pngPath = path.join(ASSETS, 'icon.png');
  const icoPath = path.join(ASSETS, 'icon.ico');
  writeFileSync(pngPath, iconPng);
  writeFileSync(icoPath, iconIco);
  const a = statSync(pngPath).size;
  const b = statSync(icoPath).size;
  if (a + b >= 50 * 1024) {
    throw new Error(`图标过大: png=${a} ico=${b}`);
  }
  // 校验 ICO 头
  if (iconIco[0] !== 0 || iconIco[1] !== 0 || iconIco[2] !== 1 || iconIco[3] !== 0) {
    throw new Error('ICO 头非法');
  }
  console.log(`✓ icon.png ${a} B · icon.ico ${b} B → ${ASSETS}`);
}

main();
