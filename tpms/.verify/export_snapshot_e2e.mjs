// node tpms/.verify/export_snapshot_e2e.mjs
// 正式导出快照与非水密提示回归（2026-12-20 第三轮任务书 T3「正式导出与非水密提示」）。
//
// 缺陷背景（第三轮 T0 实测）：JSON / BibTeX 不经导出级重建与交付门审计，直接取画面帧与全局指标——冷路径终态是
// 未校正 L2 帧（76.0% / 4.55 GPa），交付包却是 R128 帧（75.1%）；配图只确保显示档、不审计；NL 助手导出直接审计
// 画面帧；各出口各取各的结果。另有导出侧跨 R 复用界面最后一次 exact 帧的 iso（HD 档校正 iso 用到 R128 交付帧
// 会过校正：T2 构建上交付包孔隙率 0.744886，目标 0.75）。
//
// 本门禁钉住（判据见第三轮运行目录 ACCEPTANCE.md 第 3 节，不事后放宽）：
//   X1 冷启动 → JSON → BibTeX → ZIP → STL：首个 JSON 即与最终正式网格相符（同 meshHash / R / iso / 指标），不依赖先点 ZIP
//   X2 新页面 → ZIP → 配图 → BibTeX → JSON：与 X1 同一设计结果一致（排除时间戳与文件名）；配图 PNG tEXt 元数据 CRC 自洽
//   X3 缓存回访 → 导出无旧数据；下载期间改总宽 ⇒ 取消（无延迟下载），最终可重新导出；防抖窗内导出取新设计
//   X4 已知非水密圆柱 → 触发拦截（零下载）→ JSON / BibTeX 为诊断导出并标未验收 → 恢复立方体后提示自动复位、可交付
//   X5 20 mm 外部壳 → STL / 3MF / ZIP → VTK / GLB / G-code / CFD-STL / 周期 RVE（各格式独立读回）→ 下载期间换容器 ⇒ 取消 →
//     移除 → 普通 10 mm：两套分母各自独立积分核对，全部网格类分支同为容器原文件尺度；体素类 / 脚本分支 fail-closed；
//     容器包交离线验收工具退出 0（工具 1.1.0 起）；分享提示说明容器不随链接（移除后恢复普通提示）
//   X6 逆设计写回 → JSON → ZIP：指标与交付包一致，离线验收工具退出 0
//   X7 NL 助手导出走同一管线：STL 闭合（独立边配对审计）
// 独立核对：STL 由本测试自行读回（包围盒、有向体积积分、边配对审计），不采信生成器的自评；PNG tEXt 用测试自带的
// CRC32 复核；BibTeX 做结构解析。依赖：部署物（默认 docs/platform；TPMS_E2E_DEPLOY=<目录>）+ Playwright + Chrome；
// 缺浏览器或 Playwright → 退出 2（阻塞，不得记为通过）。留证：TPMS_SNAPSHOT_KEEP=<目录>（下载原件 + summary.json）。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readLocalEntries } from './stored_zip_fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEPLOY = process.env.TPMS_E2E_DEPLOY ? path.resolve(process.env.TPMS_E2E_DEPLOY) : path.join(here, '../../docs/platform');
const keepDir = process.env.TPMS_SNAPSHOT_KEEP ? path.resolve(process.env.TPMS_SNAPSHOT_KEEP) : null;
if (keepDir) mkdirSync(keepDir, { recursive: true });
const core = await import(pathToFileURL(path.join(here, '../agent/core-loader.mjs')).href).then((m) => m.loadCore());

let chromium;
try { ({ chromium } = await import('playwright')); }
catch (e) { console.error('BLOCKED 无法加载 playwright（tpms/.verify/node_modules）：' + e.message.split('\n')[0]); process.exit(2); }

const reservation = createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const base = 'http://127.0.0.1:' + port;
const server = spawn(process.execPath, [path.join(here, 'static-server.mjs'), String(port), DEPLOY], { stdio: 'ignore', windowsHide: true });
const chrome = process.env.TPMS_CHROME_PATH || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined);
let browser;
try { browser = await chromium.launch({ ...(chrome ? { executablePath: chrome } : { channel: 'chrome' }), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }); }
catch (e) { server.kill(); console.error('BLOCKED 无法启动 Chrome：' + String(e.message).split('\n')[0]); process.exit(2); }

const results = [];
function record(name, ok, detail) { results.push({ name, ok, detail: detail ?? null }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); }
async function run(name, fn) {
  try { record(name, true, await fn()); }
  catch (e) { record(name, false, String(e?.message ?? e).split('\n').slice(0, 3).join(' ')); }
}
const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300);
const f6 = (v) => (Number.isFinite(v) ? v.toFixed(6) : String(v));
const E_DISC = 2e-5;   // 预设判据：STL 独立积分与清单网格孔隙率之差

// ───────────── 独立读回工具（不采信生成器自评）─────────────
/** 二进制 STL：包围盒 + 有向体积（散度定理）+ 边配对审计（每条无向边恰属两个三角形 ⇒ 闭合） */
function readStl(buf) {
  const n = buf.readUInt32LE(80);
  if (n === 0 || buf.length !== 84 + 50 * n) throw new Error('非预期二进制 STL');
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const edges = new Map();
  let vol6 = 0, degen = 0;
  const P = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i++) {
    const o = 84 + 50 * i + 12;
    for (let j = 0; j < 3; j++) for (let a = 0; a < 3; a++) { P[j][a] = buf.readFloatLE(o + 12 * j + 4 * a); }
    for (let j = 0; j < 3; j++) for (let a = 0; a < 3; a++) { if (P[j][a] < lo[a]) lo[a] = P[j][a]; if (P[j][a] > hi[a]) hi[a] = P[j][a]; }
    const [a, b, c] = P;
    vol6 += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cx = e1[1] * e2[2] - e1[2] * e2[1], cy = e1[2] * e2[0] - e1[0] * e2[2], cz = e1[0] * e2[1] - e1[1] * e2[0];
    if (cx * cx + cy * cy + cz * cz === 0) degen++;
    const k = (p) => p.join(',');
    const ka = k(a), kb = k(b), kc = k(c);
    for (const [u, v] of [[ka, kb], [kb, kc], [kc, ka]]) {
      const key = u < v ? u + '|' + v : v + '|' + u;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  let open = 0, nonManifold = 0;
  for (const c of edges.values()) { if (c === 1) open++; else if (c > 2) nonManifold++; }
  return {
    triCount: n, vertexKeys: edges.size, spanMm: hi.map((x, a) => x - lo[a]), solidVolumeMm3: vol6 / 6,
    openEdges: open, nonManifoldEdges: nonManifold, degenTris: degen,
  };
}
/** 3MF（XML）：单位与顶点包围盒 */
function read3mf(text) {
  const unit = /<model[^>]*\bunit="([^"]+)"/.exec(text)?.[1] ?? null;
  const vs = [...text.matchAll(/<vertex\b[^>]*\bx="([^"]+)"[^>]*\by="([^"]+)"[^>]*\bz="([^"]+)"/g)].map((m) => m.slice(1, 4).map(Number));
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const q of vs) for (let a = 0; a < 3; a++) { if (q[a] < lo[a]) lo[a] = q[a]; if (q[a] > hi[a]) hi[a] = q[a]; }
  return { unit, vertexCount: vs.length, triCount: (text.match(/<triangle\b/g) || []).length, spanMm: hi.map((x, a) => x - lo[a]) };
}
/** VTK PolyData（ASCII）：头注单位 + POINTS 包围盒 + 三角数 */
function readVtk(text) {
  const head = text.slice(0, 200).split('\n')[1] ?? '';
  const pm = /POINTS (\d+) float\n/.exec(text);
  if (!pm) throw new Error('VTK 缺 POINTS 段');
  const start = pm.index + pm[0].length, end = text.indexOf('POLYGONS', start);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let n = 0;
  for (const m of text.slice(start, end).matchAll(/([-\d.eE+]+) ([-\d.eE+]+) ([-\d.eE+]+)\n/g)) {
    for (let a = 0; a < 3; a++) { const v = Number(m[a + 1]); if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
    n++;
  }
  return { units: /units=(\w+)/.exec(head)?.[1] ?? null, vertexCount: n, triCount: Number(/POLYGONS (\d+)/.exec(text)?.[1] ?? 0), spanMm: hi.map((x, a) => x - lo[a]) };
}
/** GLB（二进制 glTF 2.0）：POSITION accessor 的 min/max（规范要求必须带）+ asset.extras.units */
function readGlb(buf) {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('非 GLB 文件');
  const jsonLen = buf.readUInt32LE(12);
  const j = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const acc = j.accessors[j.meshes[0].primitives[0].attributes.POSITION];
  return { units: j.asset?.extras?.units ?? null, version: j.asset?.version ?? null, vertexCount: acc.count, min: acc.min, max: acc.max, spanMm: acc.max.map((x, a) => x - acc.min[a]) };
}
/** ASCII STL（CFD 多区导出为文本，多个 solid）：solid 数 + 顶点包围盒 */
function readAsciiStl(text) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let n = 0;
  for (const m of text.matchAll(/vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g)) {
    for (let a = 0; a < 3; a++) { const v = Number(m[a + 1]); if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
    n++;
  }
  return { solidCount: (text.match(/^solid /gm) || []).length, vertexCount: n, triCount: n / 3, spanMm: hi.map((x, a) => x - lo[a]) };
}
/** 原生切片 G-code：G0/G1 移动的 X/Y 范围、逐层 Z 范围与层数 */
function readGcode(text) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const reX = / X(-?[\d.]+)/, reY = / Y(-?[\d.]+)/;
  let layers = 0, moves = 0;
  for (const raw of text.split('\n')) {
    if (!raw.startsWith('G0 ') && !raw.startsWith('G1 ')) continue;
    const zm = /^G1 Z(-?[\d.]+) F600$/.exec(raw);
    if (zm) { const z = Number(zm[1]); if (z < lo[2]) lo[2] = z; if (z > hi[2]) hi[2] = z; layers++; continue; }
    const xm = reX.exec(raw), ym = reY.exec(raw);
    if (xm || ym) { moves++; const x = xm ? Number(xm[1]) : NaN, y = ym ? Number(ym[1]) : NaN; if (xm) { if (x < lo[0]) lo[0] = x; if (x > hi[0]) hi[0] = x; } if (ym) { if (y < lo[1]) lo[1] = y; if (y > hi[1]) hi[1] = y; } }
  }
  return { layers, moves, spanMm: hi.map((x, a) => x - lo[a]) };
}
/** BibTeX 结构解析：@type{key, field = {value}, …}；并核对自由文本转义（% & _ # 须转义，\url{} 内除外） */
function parseBib(text) {
  const m = /^@(\w+)\{([^,\s]+),\s*\n([\s\S]*)\}\s*$/.exec(text);
  if (!m) throw new Error('BibTeX 结构无法解析');
  const fields = {};
  for (const line of m[3].split('\n')) {
    if (!line.trim()) continue;
    const f = /^\s*([a-zA-Z]+)\s*=\s*\{(.*)\},?\s*$/.exec(line);
    if (!f) throw new Error('BibTeX 行无法解析：' + line.slice(0, 60));
    fields[f[1]] = f[2];
  }
  const bare = Object.values(fields).join('\n').replace(/\\url\{[^}]*\}/g, '').replace(/\\[%&_#]/g, '');
  assert.ok(!/[%&_#]/.test(bare), 'BibTeX 含未转义的 % & _ #');
  return { type: m[1], key: m[2], fields };
}
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** PNG 块遍历：返回块类型序列与 tEXt（CRC 不符的块记为 corrupt——不得静默采信） */
function readPng(buf) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  assert.ok(sig.every((b, i) => buf[i] === b), 'PNG 签名不符');
  const types = []; const text = {}; const corrupt = [];
  for (let off = 8; off + 12 <= buf.length;) {
    const len = buf.readUInt32BE(off); const type = buf.toString('latin1', off + 4, off + 8); const end = off + 12 + len;
    if (end > buf.length) throw new Error('PNG 块越界：' + type);
    if (crc32(buf.subarray(off + 4, end - 4)) !== buf.readUInt32BE(end - 4)) corrupt.push(type);
    if (type === 'tEXt') { const z = buf.indexOf(0, off + 8); text[buf.toString('latin1', off + 8, z)] = buf.toString('latin1', z + 1, end - 4); }
    types.push(type);
    if (type === 'IEND') break;
    off = end;
  }
  return { types, text, corrupt };
}
/** 手写二进制 STL 盒（轴对齐，外向法向） */
function boxStl(sx, sy, sz) {
  const h = [sx / 2, sy / 2, sz / 2], lo = h.map((v) => -v);
  const v = [];
  for (const z of [0, 1]) for (const y of [0, 1]) for (const x of [0, 1]) v.push([x ? h[0] : lo[0], y ? h[1] : lo[1], z ? h[2] : lo[2]]);
  const faces = [[[0, 2, 3], [0, 3, 1]], [[4, 5, 7], [4, 7, 6]], [[0, 1, 5], [0, 5, 4]], [[2, 6, 7], [2, 7, 3]], [[0, 4, 6], [0, 6, 2]], [[1, 3, 7], [1, 7, 5]]];
  const tris = [];
  for (const f of faces) for (const q of f) {
    const [a, b, c] = q.map((i) => v[i]);
    const n = [b[1] * c[2] - b[2] * c[1], b[2] * c[0] - b[0] * c[2], b[0] * c[1] - b[1] * c[0]];
    tris.push([a, b, c, n]);
  }
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => {
    const p = 84 + i * 50;
    t[3].forEach((x, c) => buf.writeFloatLE(x, p + c * 4));
    for (let k = 0; k < 3; k++) t[k].forEach((x, c) => buf.writeFloatLE(x, p + 12 + k * 12 + c * 4));
  });
  return buf;
}
const runTool = (file) => {
  const r = spawnSync(process.execPath, [path.join(here, '../agent/check-delivery.mjs'), '--zip', file, '--json'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return { status: r.status, json: JSON.parse(r.stdout) };
};
const nonPass = (t) => t.json.checks.filter((c) => c.status !== 'pass').map((c) => `${c.id}:${c.status}`);
const byId = (t) => Object.fromEntries(t.json.checks.map((c) => [c.id, c]));
const analyticIso = (type, pf) => core.solveIsoAnalytic(core.getTpmsFunction(type, undefined), pf, core.getDefaultWeights(type), undefined, `ui:${type}:`).iso;

let ctx;
const pageErrors = [];   // 页面未捕获异常（finally 里也要读，故声明在 try 之外）
try {
  let ready = false; let lastErr = '';
  for (let i = 0; i < 200; i++) {
    if (server.exitCode !== null) throw Error(`测试静态服务器已退出（code ${server.exitCode}）`);
    try { if ((await fetch(base)).ok) { ready = true; break; } } catch (e) { lastErr = String(e?.cause?.code ?? e.message); }
    await delay(100);
  }
  assert.ok(ready, `测试服务器未就绪（${base}，部署物 ${DEPLOY}，最后一次探测错误：${lastErr || '非 200'}）`);
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  await ctx.addInitScript(() => { try { localStorage.setItem('tpms_onboard_v1', '1'); } catch { /* about:blank 初始文档无存储权限 */ } });

  const downloads = [];
  const watch = (c) => {
    c.on('page', (p) => {
      p.on('download', (d) => downloads.push({ page: p, name: d.suggestedFilename() }));
      p.on('pageerror', (e) => pageErrors.push('pageerror: ' + e.message.slice(0, 200)));
    });
  };
  watch(ctx);
  const newPage = async (c = ctx) => {
    const page = await c.newPage();
    // autoRotate=0：按需渲染，避免软件 WebGL 下常驻重渲染抢占 GPU 进程（多页面并行时会拖垮第二页的首帧）
    await page.goto(base + '/?autoRotate=0', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Number((document.querySelector('#stat-tris')?.textContent || '').replace(/[^\d.]/g, '')) > 0, undefined, { timeout: 90_000 });
    return page;
  };
  const setVal = (page, id, value) => page.evaluate(([id, value]) => {
    const el = document.getElementById(id);
    el.value = String(value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, [id, value]);
  const click = (page, sel) => page.locator(sel).evaluate((el) => el.click());
  const frameStatus = (page) => page.evaluate(() => { const ds = document.getElementById('stat-toggle')?.dataset ?? {}; const chip = document.getElementById('stat-validity'); return { build: ds.buildState ?? null, tier: ds.frameTier ?? '', R: ds.frameResolution ?? '', iso: ds.frameIso ?? '', validity: ds.validity ?? '', chip: chip ? chip.textContent : null, chipClass: chip ? chip.className : null }; });
  const toast = (page) => page.evaluate(() => document.getElementById('toast')?.textContent ?? '');
  const strip = (o) => { const { generatedAt, ...rest } = o; return JSON.stringify(rest); };
  const bibNorm = (text) => text.replace(/Generated on [^ ]+\. /, 'Generated on <ts>. ');
  /** 等明确的调度终态（状态区 data-build-state）并静默复查；旧构建无终态信号时退化为静默 ≥ quietMs + 1.5 s */
  async function settle(page, quietMs = 1200, timeout = 240_000) {
    const t0 = Date.now(); let sig = null; let changedAt = Date.now();
    for (;;) {
      const frame = await frameStatus(page);
      const cur = JSON.stringify([await page.evaluate(() => ['stat-porosity', 'stat-young', 'stat-sv', 'stat-perm', 'stat-tris'].map((id) => document.getElementById(id)?.textContent ?? '').join('|')), frame, downloads.length]);
      const now = Date.now();
      if (cur !== sig) { sig = cur; changedAt = now; }
      const quiet = now - changedAt;
      if (quiet >= quietMs && (frame.build === 'settled' || (frame.build === null && quiet >= quietMs + 1500))) return frame;
      if (now - t0 > timeout) throw new Error(`界面未在 ${timeout} ms 内到终态（${JSON.stringify(frame)}）`);
      await delay(100);
    }
  }
  const download = async (page, fmt, name) => {
    const waiting = page.waitForEvent('download', { timeout: 240_000 });
    await click(page, `.xm-item[data-export="${fmt}"]`);
    const dl = await waiting;
    const file = keepDir ? path.join(keepDir, name) : await dl.path();
    if (keepDir) await dl.saveAs(file);
    return file;
  };
  const readText = async (page, fmt, name) => readFileSync(await download(page, fmt, name), 'utf8');
  const readZip = async (page, name) => {
    const file = await download(page, 'pkg', name);
    const entries = readLocalEntries(readFileSync(file));
    const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
    const stlName = manifest.files.find((f) => /\.stl$/.test(f.name)).name;
    return { file, manifest, stl: readStl(Buffer.from(entries.get(stlName))), design: JSON.parse(entries.get('design.json').toString('utf8')) };
  };
  /** 正式快照三件套的交叉核对：JSON ↔ 清单 ↔ 独立 STL 积分 */
  const crossCheck = (j, pkg, envelopeMm3, spanMm, spanTol, tag) => {
    const mp = pkg.manifest.modelProvenance;
    assert.equal(j.mesh.meshHash, mp.meshHash, `${tag}：JSON 与清单 meshHash 不同源`);
    assert.equal(j.mesh.resolution, mp.resolution, `${tag}：JSON R${j.mesh.resolution} ≠ 清单 R${mp.resolution}`);
    assert.equal(j.build.resolution, mp.resolution, `${tag}：JSON build.resolution 与清单不同`);
    assert.equal(j.mesh.isoUsed, mp.isoUsed, `${tag}：JSON 与清单 iso 不同`);
    for (const k of ['svRatio', 'gibsonAshbyE', 'C1', 'permeability_mm2']) assert.equal(j.metrics[k], mp.metrics[k], `${tag}：指标 ${k} JSON ${j.metrics[k]} ≠ 清单 ${mp.metrics[k]}`);
    assert.equal(j.mesh.porosityMesh, mp.porosityMesh, `${tag}：网格孔隙率不同源`);
    assert.equal(j.mesh.validity.status, 'accepted', `${tag}：JSON validity ${j.mesh.validity.status}`);
    assert.equal(j.metrics.validity, 'accepted', `${tag}：JSON metrics.validity ${j.metrics.validity}`);
    assert.equal(mp.validity.status, 'accepted', `${tag}：清单 validity ${mp.validity.status}`);
    // 独立审计：STL 边配对闭合 + 散度定理体积 ÷ 包络 = 网格孔隙率（不采信清单 meshAudit）
    assert.deepEqual([pkg.stl.openEdges, pkg.stl.nonManifoldEdges, pkg.stl.degenTris], [0, 0, 0], `${tag}：STL 独立审计 开放边 ${pkg.stl.openEdges} 非流形边 ${pkg.stl.nonManifoldEdges} 退化面 ${pkg.stl.degenTris}`);
    const poroStl = 1 - pkg.stl.solidVolumeMm3 / envelopeMm3;
    assert.ok(Math.abs(poroStl - mp.porosityMesh) <= E_DISC, `${tag}：STL 独立积分孔隙率 ${poroStl.toFixed(8)} vs 清单 ${mp.porosityMesh.toFixed(8)}`);
    assert.ok(pkg.stl.spanMm.every((s) => Math.abs(s - spanMm) <= spanTol), `${tag}：STL 跨度 ${pkg.stl.spanMm.map((s) => s.toFixed(4)).join('/')} mm`);
    assert.deepEqual([pkg.manifest.meshAudit.openEdges, pkg.manifest.meshAudit.nonManifoldEdges, pkg.manifest.meshAudit.degenTris], [0, 0, 0], `${tag}：清单 meshAudit`);
    return poroStl;
  };
  const K = 4, PF = 0.75, ESC_R = 128;   // k=4：显示档 R75 → gyroid 非水密 → 升档 R128
  const ISO_G = analyticIso('gyroid', PF);

  // ───────────── X1 冷启动 → JSON → BibTeX → ZIP → STL ─────────────
  const page = await newPage();
  await setVal(page, 'cell-size', K);
  await setVal(page, 'sw-mm', '10');
  await settle(page);
  let J1, B1, P1;
  await run('X1 冷启动 → JSON → BibTeX → ZIP → STL：首个 JSON 即与最终正式网格相符（同 meshHash / R / iso / 指标），STL 独立积分与审计通过', async () => {
    const before = downloads.length;
    const j = JSON.parse(await readText(page, 'json', 'x1.json')); J1 = j;
    const bibRaw = await readText(page, 'bibtex', 'x1.bib');
    const bib = parseBib(bibRaw); B1 = { ...bib, raw: bibRaw };
    const pkg = await readZip(page, 'x1.zip'); P1 = pkg;
    const stlFile = await download(page, 'stl', 'x1.stl');
    const stl = readStl(readFileSync(stlFile));
    assert.equal(downloads.length - before, 4, `应恰好 4 次下载，实际 ${downloads.slice(before).map((d) => d.name).join(', ')}`);
    // JSON（v2.4）：正式快照字段齐备。旧版 JSON 侧车直接取画面帧与全局指标、不经导出级重建与交付门审计
    assert.ok(j.mesh && j.mesh.resolution, `JSON 版本 ${j.version}：侧车缺 mesh 段（未取正式快照，画面帧即读数来源）`);
    assert.equal(j.version, '2.4', `JSON 版本 ${j.version}`);
    assert.equal(j.mesh.resolution, ESC_R, `首个 JSON 的 R=${j.mesh.resolution}（应已是升档后的正式档 R${ESC_R}）`);
    assert.ok(Math.abs(j.mesh.isoUsed - ISO_G) <= 1e-9, `JSON iso ${j.mesh.isoUsed} ≠ 解析 iso* ${ISO_G}（R128 偏差 < 0.005，不应做割线）`);
    assert.equal(j.mesh.isoSource, 'analytic'); assert.equal(j.mesh.correction.attempted, false, 'R128 不应做割线校正');
    assert.equal(j.mesh.escalated, true, '应经升档重试');
    assert.equal(j.mesh.auditPassed, true);
    assert.deepEqual([j.mesh.audit.openEdges, j.mesh.audit.nonManifoldEdges, j.mesh.audit.degenTris], [0, 0, 0]);
    assert.equal(j.mesh.validity.status, 'accepted', `validity ${j.mesh.validity.status}`);
    assert.equal(j.mesh.porosityTarget, PF); assert.ok(Math.abs(j.mesh.porosityMesh - PF) <= 0.005, `网格孔隙率 ${j.mesh.porosityMesh} 偏离目标 ${PF}`);
    assert.deepEqual([j.parameters.porosity, j.parameters.cellSize, j.parameters.specimenSizeMm], [75, K, 10]);
    assert.equal(j.container, null);
    assert.equal(j.units.svRatio, '1/mm'); assert.equal(j.units.permeability, 'mm^2'); assert.equal(j.units.youngsModulus, 'GPa');
    // BibTeX：结构可解析；cite key 与几何标识同源；annote 列清 R / iso / hash / 审计 / 目标与网格孔隙率；读数与 JSON 同精度
    assert.equal(bib.type, 'misc'); assert.equal(bib.key, 'tpms_explorer_' + j.mesh.meshHash.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8), 'cite key 应由 meshHash 派生');
    for (const f of ['title', 'author', 'year', 'note', 'annote', 'url']) assert.ok(bib.fields[f], `BibTeX 缺字段 ${f}`);
    const an = bib.fields.annote;
    for (const s of [`Mesh R${ESC_R}`, `iso=${j.mesh.isoUsed.toFixed(6)}`, `mesh hash=${j.mesh.meshHash.slice(0, 16)}`, 'watertight audit passed', `Target porosity ${PF.toFixed(4)}`, `mesh porosity ${j.mesh.porosityMesh.toFixed(4)}`]) assert.ok(an.includes(s), `BibTeX annote 应含「${s}」：${an}`);
    assert.ok(!bib.fields.note.includes('UNVALIDATED'), '审计通过时不得标 UNVALIDATED');
    assert.ok(bib.fields.note.includes(`Sv=${j.metrics.svRatio.toFixed(3)} mm$^{-1}$, E*/Es=${j.metrics.gibsonAshbyE.toFixed(4)},`), 'BibTeX 指标应与 JSON 同精度同值');
    assert.ok(bib.fields.note.includes(`K=${(j.metrics.permeability_mm2 * 1e6).toFixed(2)} um$^2$`), 'BibTeX K 与 JSON 同值');
    // ZIP ↔ JSON ↔ 独立 STL
    const poro = crossCheck(j, pkg, 10 ** 3, 10, 0.2, 'X1');
    assert.deepEqual([pkg.manifest.sizeContract.totalWidthMm, pkg.manifest.sizeContract.periods, pkg.manifest.sizeContract.cellSizeMm], [10, K, 2.5]);
    assert.equal(pkg.manifest.modelProvenance.escalated, true);
    assert.equal(pkg.design.format, 'tpms-design/1.0'); assert.equal(pkg.design.validity.status, 'design-only', 'design.json 是纯参数保存，不得被当作已验收网格');
    const t = runTool(pkg.file);
    assert.equal(t.status, 0, `离线验收工具非通过项：${nonPass(t).join('，')}`);
    // 单独导出的 STL 与包内 STL 是同一网格（字节一致；体积与三角数一致）
    const stlIn = readStl(Buffer.from(readLocalEntries(readFileSync(pkg.file)).get(pkg.manifest.files.find((f) => /\.stl$/.test(f.name)).name)));
    assert.equal(stl.triCount, stlIn.triCount, `单独 STL 三角数 ${stl.triCount} ≠ 包内 ${stlIn.triCount}`);
    assert.ok(rel(stl.solidVolumeMm3, stlIn.solidVolumeMm3) <= 1e-9, '单独 STL 与包内 STL 体积不同');
    const fr = await frameStatus(page);
    assert.deepEqual([fr.tier, fr.R, fr.validity, fr.chip, fr.chipClass], ['export', String(ESC_R), 'accepted', '交付已验收', 'stat-validity ok'], `导出后状态区 ${JSON.stringify(fr)}`);
    return `JSON / 清单同源：R${ESC_R}，iso ${j.mesh.isoUsed.toFixed(6)}，meshHash ${j.mesh.meshHash.slice(0, 12)}；网格孔隙率 ${j.mesh.porosityMesh.toFixed(6)}（STL 独立积分 ${poro.toFixed(6)}，包络 1000 mm³）；STL ${stl.triCount} 三角、跨度 ${pkg.stl.spanMm.map((s) => s.toFixed(4)).join('/')} mm；工具退出 ${t.status}；BibTeX key ${bib.key}`;
  });

  // ───────────── X2 新页面 → ZIP → 配图 → BibTeX → JSON ─────────────
  // 独立浏览器上下文 = 真正的新页面（缓存 / 状态全空）。先关第一页：软件 WebGL 下两页并存会互相拖慢首帧
  await ctx.close();
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  await ctx2.addInitScript(() => { try { localStorage.setItem('tpms_onboard_v1', '1'); } catch { /* 同上 */ } });
  watch(ctx2);
  const page2 = await newPage(ctx2);
  await setVal(page2, 'cell-size', K);
  await setVal(page2, 'sw-mm', '10');
  await settle(page2);
  await run('X2 新页面 → ZIP → 配图 → BibTeX → JSON：与 X1 同一设计结果一致（排除时间戳 / 文件名）；配图 PNG tEXt 元数据与 CRC 自洽', async () => {
    const pkg = await readZip(page2, 'x2.zip');
    // 配图：PNG + JSON sidecar 两次下载
    const d1 = page2.waitForEvent('download', { timeout: 240_000 });
    await click(page2, '#btn-figure');
    const first = await d1;
    const second = await page2.waitForEvent('download', { timeout: 120_000 });
    const dls = [first, await second];   // 下载事件到达序不保证与触发序一致：按扩展名区分
    const pngDl = dls.find((d) => /.png$/i.test(d.suggestedFilename()));
    const jsonDl = dls.find((d) => /.json$/i.test(d.suggestedFilename()));
    assert.ok(pngDl && jsonDl, `配图应产生 PNG 与 JSON 两次下载：${dls.map((d) => d.suggestedFilename()).join(', ')}`);
    const save = async (d, name) => { const file = keepDir ? path.join(keepDir, name) : await d.path(); if (keepDir) await d.saveAs(file); return file; };
    const pngFile = await save(pngDl, 'x2-figure.png');
    const jsonFile = await save(jsonDl, 'x2-figure.json');
    await page2.waitForFunction(() => !document.body.classList.contains('figure-mode') && !document.getElementById('btn-figure')?.disabled, undefined, { timeout: 30_000 });
    const fig = JSON.parse(readFileSync(jsonFile, 'utf8'));
    const png = readPng(readFileSync(pngFile));
    const bibRaw = await readText(page2, 'bibtex', 'x2.bib');
    const bib = parseBib(bibRaw);
    const j = JSON.parse(await readText(page2, 'json', 'x2.json'));
    // 与 X1 同一设计：清单的契约 / 审计 / 模型口径逐字段相同
    const pick = (m) => JSON.stringify({ sizeContract: m.sizeContract, meshAudit: m.meshAudit, modelProvenance: m.modelProvenance, container: m.container });
    assert.equal(pick(pkg.manifest), pick(P1.manifest), '新页面的清单（尺寸契约 / 审计 / 模型口径）应与 X1 相同');
    assert.equal(strip(j), strip(J1), '新页面的 JSON 侧车应与 X1 相同（除 generatedAt）');
    assert.equal(strip(fig), strip(J1), '配图 sidecar 应与导出的 JSON 同源（同网格 / 同读数 / 同有效性）');
    assert.equal(fig.mesh.meshHash, pkg.manifest.modelProvenance.meshHash, '配图 sidecar 与清单 meshHash 不同源');
    assert.equal(bibNorm(bibRaw), bibNorm(B1.raw), 'BibTeX 应与 X1 相同（除时间戳）');
    // PNG：签名 / 块序列完整、无损坏块；tEXt 元数据与 sidecar 关联
    assert.equal(png.corrupt.length, 0, `PNG 损坏块：${png.corrupt.join(',')}`);
    assert.equal(png.types[0], 'IHDR'); assert.equal(png.types.at(-1), 'IEND');
    assert.deepEqual([png.text['Mesh.Resolution'], png.text['Mesh.Iso'], png.text['Mesh.Hash'], png.text['Mesh.Validity'], png.text['Mesh.Units']], [String(fig.mesh.resolution), String(fig.mesh.isoUsed), fig.mesh.meshHash, fig.mesh.validity.status, 'mm'], `PNG tEXt：${JSON.stringify(png.text)}`);
    return `清单 / JSON / 配图 sidecar / BibTeX 与 X1 逐字段一致；PNG 块 ${png.types.filter((t) => t === 'tEXt').length} 个 tEXt（CRC 全部自洽），Mesh.Hash ${png.text['Mesh.Hash'].slice(0, 12)}`;
  });

  // ───────────── X3 缓存回访 → 导出；下载期间改总宽 ─────────────
  await run('X3a 缓存回访（10 → 2 → 10 mm）后导出 JSON：同一正式网格（meshHash / R / iso 不变），无旧数据混入', async () => {
    await setVal(page2, 'sw-mm', '2'); await settle(page2);
    await setVal(page2, 'sw-mm', '10'); await settle(page2);
    const j = JSON.parse(await readText(page2, 'json', 'x3a.json'));
    for (const k of ['meshHash', 'resolution', 'isoUsed', 'porosityMesh']) assert.equal(j.mesh[k], J1.mesh[k], `回访后 JSON mesh.${k} ${j.mesh[k]} ≠ 首次 ${J1.mesh[k]}`);
    assert.equal(strip(j), strip(J1), '回访后的 JSON 应与首次完全相同（除时间戳）');
    assert.equal(j.parameters.specimenSizeMm, 10);
    return `meshHash ${j.mesh.meshHash.slice(0, 12)}，R${j.mesh.resolution}，孔隙率 ${j.mesh.porosityMesh.toFixed(6)}；回访后导出与首次 JSON 相同`;
  });
  await run('X3b 下载期间只改总宽 ⇒ 取消（提示重新导出、零下载、无延迟下载）；最终可重新导出且为新总宽', async () => {
    const before = downloads.length;
    await page2.evaluate(() => {
      const subtle = crypto.subtle, original = subtle.digest.bind(subtle);
      window.__origDigest = original;
      let release; const wait = new Promise((resolve) => { release = resolve; });
      window.__releaseDigest = release; window.__digestReached = false;
      Object.defineProperty(subtle, 'digest', { configurable: true, value: (...args) => { window.__digestReached = true; return wait.then(() => original(...args)); } });
    });
    await click(page2, '.xm-item[data-export="pkg"]');
    await page2.waitForFunction(() => window.__digestReached, undefined, { timeout: 120_000 });
    await setVal(page2, 'sw-mm', '14');
    await page2.evaluate(() => window.__releaseDigest());
    await page2.waitForFunction(() => (document.getElementById('toast')?.textContent ?? '').includes('请重新导出交付包'), undefined, { timeout: 30_000 });
    await delay(2500);   // 跨过延迟下载窗口
    assert.equal(downloads.length, before, `改总宽后不得产出交付包（含延迟下载），实际 ${downloads.slice(before).map((d) => d.name).join(', ')}`);
    await page2.evaluate(() => Object.defineProperty(crypto.subtle, 'digest', { configurable: true, value: window.__origDigest }));
    await settle(page2);
    const pkg = await readZip(page2, 'x3b.zip');
    const j = JSON.parse(await readText(page2, 'json', 'x3b.json'));
    assert.deepEqual([pkg.manifest.sizeContract.totalWidthMm, pkg.manifest.sizeContract.cellSizeMm], [14, 3.5]);
    assert.equal(j.parameters.specimenSizeMm, 14, '重新导出的 JSON 应是新总宽');
    crossCheck(j, pkg, 14 ** 3, 14, 0.2, 'X3b');
    const t = runTool(pkg.file);
    assert.equal(t.status, 0, `离线验收工具非通过项：${nonPass(t).join('，')}`);
    return `取消：toast「请重新导出交付包」、下载 0 次（含 2.5 s 延迟窗）；重新导出：总宽 ${pkg.manifest.sizeContract.totalWidthMm} mm、单胞 ${pkg.manifest.sizeContract.cellSizeMm} mm，STL 跨度 ${pkg.stl.spanMm.map((s) => s.toFixed(4)).join('/')} mm，工具退出 ${t.status}`;
  });
  await run('X3c 防抖窗内改孔隙率后立即导出 JSON：取新设计的正式快照（无上一设计的延迟数据）', async () => {
    await page2.evaluate(() => {
      const el = document.getElementById('porosity'); el.value = '72';
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('.xm-item[data-export="json"]').click();
    });
    const j = JSON.parse(await readText(page2, 'json', 'x3c.json'));
    assert.equal(j.parameters.porosity, 72, `JSON 应是新设计（72%），实际 ${j.parameters.porosity}%`);
    assert.equal(j.mesh.porosityTarget, 0.72);
    assert.notEqual(j.mesh.isoUsed, J1.mesh.isoUsed, 'iso 应随设计变化');
    assert.equal(j.mesh.validity.status, 'accepted');
    assert.equal(j.mesh.resolution, ESC_R);
    assert.ok(Math.abs(j.mesh.porosityMesh - 0.72) <= 0.005, `网格孔隙率 ${j.mesh.porosityMesh} 偏离目标 0.72`);
    return `72%：R${j.mesh.resolution}，iso ${j.mesh.isoUsed.toFixed(6)}，网格孔隙率 ${j.mesh.porosityMesh.toFixed(6)}，validity ${j.mesh.validity.status}`;
  });

  // ───────────── X4 非水密圆柱 → 拦截 → 恢复立方体 ─────────────
  await setVal(page2, 'porosity', 75); await settle(page2);
  await run('X4a 已知非水密圆柱：交付包 / STL 被拦截（零下载），拦截卡与状态区读数同步转为「网格未通过审计」', async () => {
    await click(page2, '[data-container="cylinder"]');
    await settle(page2, 2500);
    const before = downloads.length;
    await click(page2, '.xm-item[data-export="pkg"]');
    await page2.waitForFunction(() => document.getElementById('block-card')?.classList.contains('show'), undefined, { timeout: 240_000 });
    await delay(500);
    const card = await page2.evaluate(() => ({ title: document.querySelector('#block-card .bc-title, #block-card h3, #block-card b')?.textContent ?? '', buttons: [...document.querySelectorAll('#block-card button')].map((b) => b.textContent.trim()) }));
    await click(page2, '.xm-item[data-export="stl"]');
    await delay(3000);   // 拦截卡已在前一步展示；此处只核对 STL 同样零下载
    assert.equal(downloads.length, before, `非水密圆柱不得产出交付物，实际 ${downloads.slice(before).map((d) => d.name).join(', ')}`);
    const acts = card.buttons.filter((b) => b !== '✕');
    assert.ok(acts.length >= 2, `拦截卡动作按钮：${card.buttons.join(' / ')}`);
    const fr = await frameStatus(page2);
    assert.deepEqual([fr.validity, fr.chip, fr.chipClass], ['audit-failed', '网格未通过审计（读数未验收）', 'stat-validity bad'], `状态区读数 ${JSON.stringify(fr)}`);
    return `拦截卡动作：${acts.join(' / ')}；状态区：${fr.chip}；下载 0 次`;
  });
  await run('X4b 非水密圆柱的 JSON / BibTeX 为诊断导出：仍可导出，但网格与指标段标 audit-failed / 未验收', async () => {
    const j = JSON.parse(await readText(page2, 'json', 'x4.json'));
    const bibRaw = await readText(page2, 'bibtex', 'x4.bib');
    const bib = parseBib(bibRaw);
    assert.equal(j.mesh.auditPassed, false); assert.ok(j.mesh.audit.nonManifoldEdges > 0, `审计数值 ${JSON.stringify(j.mesh.audit)}`);
    assert.equal(j.mesh.validity.status, 'audit-failed'); assert.equal(j.metrics.validity, 'audit-failed', '指标段必须标未验收');
    assert.ok(j.mesh.validity.note.includes('未验收'), j.mesh.validity.note);
    assert.ok(bib.fields.annote.includes('watertight audit FAILED') && bib.fields.annote.includes('UNVALIDATED'), `BibTeX annote：${bib.fields.annote}`);
    assert.ok(bib.fields.note.includes('UNVALIDATED'), '审计未通过时 BibTeX 指标行须冠以 UNVALIDATED');
    return `JSON：audit ${JSON.stringify(j.mesh.audit)}，validity ${j.mesh.validity.status}；BibTeX：UNVALIDATED`;
  });
  await run('X4c 恢复立方体：读数提示自动复位（不再是网格未通过审计），交付包恢复可导出且已验收', async () => {
    await click(page2, '#block-card .bc-btn:last-child'); // 知道了
    await click(page2, '[data-container="cube"]');
    const fr0 = await settle(page2, 2500);
    assert.notEqual(fr0.validity, 'audit-failed', `恢复立方体后读数状态仍为 ${fr0.validity}`);
    assert.notEqual(fr0.chip, '网格未通过审计（读数未验收）', `恢复后标签 ${fr0.chip}`);
    assert.equal(await page2.evaluate(() => document.getElementById('block-card')?.classList.contains('show')), false, '拦截卡应已关闭');
    const pkg = await readZip(page2, 'x4c.zip');
    const j = JSON.parse(await readText(page2, 'json', 'x4c.json'));
    crossCheck(j, pkg, 14 ** 3, 14, 0.25, 'X4c');   // 此刻显式总宽为 X3b 设定的 14 mm
    const fr = await frameStatus(page2);
    assert.deepEqual([fr.validity, fr.chip], ['accepted', '交付已验收'], `导出后状态区 ${JSON.stringify(fr)}`);
    return `恢复后标签「${fr0.chip}」→ 导出后「${fr.chip}」；交付包 R${pkg.manifest.modelProvenance.resolution} 已验收`;
  });

  // ───────────── X5 20 mm 外部壳 → STL / 3MF / ZIP → 换容器取消 → 移除 → 普通 10 mm ─────────────
  const shell20 = boxStl(20, 20, 20), box30 = boxStl(30, 30, 30);
  // 与 build_binding_e2e B7 同源：先记录上传前的状态行，等待状态行离开旧文本后再包含「已启用」；
  // 等待上限 150 s（容器 SDF 在慢机上实测约 42 s、偶发超 60 s，2026-12-23 与 B7 同步抬高）
  const upload = async (p, buf, name) => {
    const prev = await p.evaluate(() => document.getElementById('meshcont-status')?.textContent ?? '');
    await p.setInputFiles('#meshcont-file', { name, mimeType: 'application/octet-stream', buffer: buf });
    await p.waitForFunction(
      (before) => {
        const t = document.getElementById('meshcont-status')?.textContent ?? '';
        return t !== before && t.includes('已启用');
      },
      prev,
      { timeout: 150_000 },
    );
  };
  const D20 = 10 / 0.95;   // domain.scale = 最长轴半宽 / 0.95
  let x5aSpan = null;      // X5a 的二进制 STL 跨度：X5d 其余网格类分支的对照基准
  let x5aMmPerWc = null;   // X5a 清单的 mm/wc（= d/π）：周期 RVE 盒边长 = 2π·mm/wc 的对照基准
  /** 点「分享」并读回 toast：授权剪贴板读写（否则无用户手势的点击会回退到 window.prompt） */
  const shareToast = async (p) => {
    await ctx2.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await p.bringToFront();
    await p.evaluate(() => document.getElementById('btn-share')?.click());
    await p.waitForFunction(() => /分享链接已复制/.test(document.getElementById('toast')?.textContent ?? ''), undefined, { timeout: 10_000 });
    return p.evaluate(() => document.getElementById('toast')?.textContent ?? '');
  };
  await setVal(page2, 'sw-mm', '10'); await settle(page2);
  await run('X5a 20 mm 外部壳 → STL / 3MF / ZIP / JSON：跨度 ≈ 20 mm，包络 8000 mm³ 独立积分核对；容器追溯字段齐备并明示原文件不在包内', async () => {
    await upload(page2, shell20, 'shell20.stl');
    await settle(page2, 2500);
    const stl = readStl(readFileSync(await download(page2, 'stl', 'x5a.stl')));
    x5aSpan = stl.spanMm;
    const m3 = read3mf(readFileSync(await download(page2, '3mf', 'x5a.3mf'), 'utf8'));
    const pkg = await readZip(page2, 'x5a.zip');
    const j = JSON.parse(await readText(page2, 'json', 'x5a.json'));
    const sc = pkg.manifest.sizeContract, c = pkg.manifest.container;
    x5aMmPerWc = sc.mmPerWc;
    assert.ok(stl.spanMm.every((s) => Math.abs(s - 20) <= 0.5), `STL 跨度 ${stl.spanMm.map((s) => s.toFixed(4)).join('/')} mm`);
    assert.deepEqual([stl.openEdges, stl.nonManifoldEdges, stl.degenTris], [0, 0, 0], `STL 独立审计 开放边 ${stl.openEdges} 非流形边 ${stl.nonManifoldEdges}`);
    assert.equal(m3.unit, 'millimeter', `3MF 单位 ${m3.unit}`);
    assert.ok(m3.spanMm.every((s) => Math.abs(s - 20) <= 0.5), `3MF 跨度 ${m3.spanMm.map((s) => s.toFixed(4)).join('/')} mm`);
    assert.equal(sc.totalWidthMm, null, '外部容器包的 sizeContract.totalWidthMm 应为 null（总宽不按周期推断，尺寸基准取清单 container 段）');
    assert.ok(rel(sc.mmPerWc, D20 / Math.PI) <= 1e-12, `mm/wc ${sc.mmPerWc} ≠ d/π ${D20 / Math.PI}`);
    assert.ok(rel(sc.cellSizeMm, (2 * Math.PI * sc.mmPerWc) / K) <= 1e-12, '单胞 = wc 域全宽 ÷ 周期');
    assert.equal(c.source, 'external-stl'); assert.equal(c.file, 'shell20.stl');
    assert.ok(c.extentsMm.every((v) => Math.abs(v - 20) <= 1e-6), `容器外形 ${c.extentsMm}`);
    assert.ok(rel(c.volumeMm3, 8000) <= 1e-6, `容器体积 ${c.volumeMm3}`);
    assert.ok(/不在交付包内|重新上传/.test(c.note), `清单须明示容器原文件不在包内：${c.note}`);
    assert.ok(pkg.design.notCaptured.some((x) => x.includes('容器')), 'design.json 须明示容器原文件不在设计文件内');
    assert.ok(j.container && j.container.fingerprint === c.fingerprint && /^[0-9a-f]{16}$/.test(c.fingerprint), 'JSON 与清单的容器指纹应一致（16 位十六进制）');
    assert.equal(j.reproducibility.requiresContainerFile, true, '外部容器的 JSON 须明示复现需原容器文件（分享链接不能完整恢复）');
    const poro = crossCheck(j, pkg, 8000, 20, 0.5, 'X5a');
    const t = runTool(pkg.file);
    // 工具 1.1.0（2026-12-21）起按容器口径验收：外形 20 mm + 2 体素、孔隙率分母 = 容器体积、container 段追溯字段自洽
    assert.equal(t.status, 0, `外部容器包离线验收工具非通过项：${nonPass(t).join('；')}`);
    assert.ok(t.json.checks.every((c) => c.status === 'pass'), `存在非 pass 项：${nonPass(t).join(',')}`);
    assert.match(byId(t)['zip.scope'].measured, /外部 STL 容器/);
    assert.match(byId(t)['stl.porosity_disclosure'].source, /分母 容器体积 8000\.000/);
    assert.ok(Math.abs(t.json.facts.porosity.stl - poro) <= 1e-6, `工具独立积分孔隙率 ${t.json.facts.porosity.stl} ≠ 测试侧 ${poro}`);
    // 分享链接不携带容器：提示须说明对方需重新上传同一容器文件
    const share = await shareToast(page2);
    assert.equal(share, '分享链接已复制到剪贴板（外部 STL 容器不随链接：对方需重新上传同一容器文件）');
    return `STL 跨度 ${stl.spanMm.map((s) => s.toFixed(4)).join('/')} mm / ${stl.triCount} 三角；3MF ${m3.unit}；包络 8000 mm³：网格孔隙率 ${j.mesh.porosityMesh.toFixed(6)}（STL 独立积分 ${poro.toFixed(6)}）；mm/wc ${sc.mmPerWc.toFixed(6)}；工具退出 ${t.status}（${t.json.checks.filter((c) => c.status === 'pass').length} 项全 pass）`;
  });
  await run('X5d 20 mm 外部壳 → VTK / GLB / G-code / CFD-STL / 周期 RVE：其余网格类导出分支同为容器原文件尺度（各格式独立读回，以 X5a 的 STL 跨度与 mm/wc 为基准）', async () => {
    assert.ok(x5aSpan && x5aMmPerWc != null, '需先有 X5a 的 STL 跨度与 mm/wc 作对照');
    const f = (a) => a.map((s) => s.toFixed(4)).join('/');
    const vtk = readVtk(await readText(page2, 'vtk', 'x5d.vtk'));
    const glb = readGlb(readFileSync(await download(page2, 'glb', 'x5d.glb')));
    const cfd = readAsciiStl(await readText(page2, 'cfdstl', 'x5d-cfd.stl'));
    const gc = readGcode(await readText(page2, 'gcode', 'x5d.gcode'));
    // VTK / ASCII STL 以 6 位小数落盘，GLB 为 Float32：与二进制 STL（Float32）的跨度差分别 ≤ 1e-5 / 1e-4 mm
    for (const [name, r, tol] of [['VTK', vtk, 1e-5], ['GLB', glb, 1e-4], ['CFD-STL', cfd, 1e-5]]) {
      assert.ok(r.spanMm.every((s, a) => Math.abs(s - x5aSpan[a]) <= tol), `${name} 跨度 ${f(r.spanMm)} mm 与二进制 STL ${f(x5aSpan)} mm 不符`);
      assert.ok(r.spanMm.every((s) => Math.abs(s - 20) <= 0.5), `${name} 跨度 ${f(r.spanMm)} mm 偏离 20 mm`);
    }
    assert.equal(vtk.units, 'mm', `VTK 头注单位 ${vtk.units}`);
    assert.equal(glb.units, 'millimeter', `GLB asset.extras.units ${glb.units}`);
    assert.ok(cfd.solidCount >= 1 && cfd.triCount > 0, `CFD-STL solid 数 ${cfd.solidCount} / 三角 ${cfd.triCount}`);
    // G-code（默认层高 0.2 mm、线宽 0.4 mm）：扫描线与单壁轮廓位于切片轮廓内侧，各轴跨度落在 [模型跨度 − 2 线宽, 模型跨度]；
    // Z 向首层中心高于模型底面、末层不高于模型顶面 ⇒ Z 跨度落在 [模型跨度 − 1 层高 − 线宽/2, 模型跨度]
    for (const a of [0, 1]) assert.ok(gc.spanMm[a] <= x5aSpan[a] + 0.05 && gc.spanMm[a] >= x5aSpan[a] - 0.8, `G-code ${'XY'[a]} 跨度 ${gc.spanMm[a].toFixed(4)} mm 超出 [模型 − 0.8, 模型]（模型 ${x5aSpan[a].toFixed(4)}）`);
    assert.ok(gc.spanMm[2] <= x5aSpan[2] + 0.05 && gc.spanMm[2] >= x5aSpan[2] - 0.45, `G-code Z 跨度 ${gc.spanMm[2].toFixed(4)} mm 超出 [模型 − 0.45, 模型]（模型 ${x5aSpan[2].toFixed(4)}）`);
    assert.ok(gc.layers >= 90 && gc.layers <= 110, `G-code 层数 ${gc.layers}（20 mm / 0.2 mm 应约 100 层）`);
    assert.ok(gc.moves > 1000, `G-code 移动指令 ${gc.moves} 条`);
    // 周期 RVE（rvestl，独立构建、不走正式快照）：盒 = wc 域全宽 = 2π·mm/wc（含 k=4 个周期），单胞 = 盒 ÷ 周期——
    // 与交付包 sizeContract 同源。此前该分支恒按周期数口径（显式总宽 10 mm）导出：20 mm 壳的单胞 5.263 mm 被导成 2.5 mm
    const rveBox = 2 * Math.PI * x5aMmPerWc;
    // 一次点击产生 STL + JSON 两个下载事件：两个 waitForEvent 各自监听同一事件源、不按先后消费，必须按文件名匹配
    const dlOpts = { timeout: 240_000 };
    const waitRve = [
      page2.waitForEvent('download', { ...dlOpts, predicate: (d) => /-pbc-rve\.stl$/.test(d.suggestedFilename()) }),
      page2.waitForEvent('download', { ...dlOpts, predicate: (d) => /-pbc-rve\.json$/.test(d.suggestedFilename()) }),
    ];
    await click(page2, '.xm-item[data-export="rvestl"]');
    const [dlRveStl, dlRveJson] = await Promise.all(waitRve);
    assert.ok(/-pbc-rve\.stl$/.test(dlRveStl.suggestedFilename()) && /-pbc-rve\.json$/.test(dlRveJson.suggestedFilename()), `RVE 下载文件名 ${dlRveStl.suggestedFilename()} / ${dlRveJson.suggestedFilename()}`);
    const keepAs = async (dl, name) => { const file = keepDir ? path.join(keepDir, name) : await dl.path(); if (keepDir) await dl.saveAs(file); return file; };
    const rve = readStl(readFileSync(await keepAs(dlRveStl, 'x5d-rve.stl')));
    const rveJ = JSON.parse(readFileSync(await keepAs(dlRveJson, 'x5d-rve.json'), 'utf8'));
    assert.ok(rve.spanMm.every((s) => Math.abs(s - rveBox) <= 1e-4), `周期 RVE 盒跨度 ${f(rve.spanMm)} mm ≠ 2π·mm/wc ${f([rveBox, rveBox, rveBox])} mm`);
    assert.ok(rve.triCount > 0, `周期 RVE 三角数 ${rve.triCount}`);
    assert.equal(rveJ.format, 'tpms-pbc-rve/1.0', `RVE 侧车 format ${rveJ.format}`);
    assert.equal(rveJ.params.scaleSource, 'external-stl-container', `RVE 侧车 scaleSource ${rveJ.params.scaleSource}`);
    assert.ok(rel(rveJ.params.mmPerWc, x5aMmPerWc) <= 1e-12, `RVE 侧车 mm/wc ${rveJ.params.mmPerWc} ≠ d/π ${x5aMmPerWc}`);
    assert.ok(rel(rveJ.params.boxSizeMm, rveBox) <= 1e-12 && rel(rveJ.params.cellSizeMm, rveBox / K) <= 1e-12, `RVE 侧车盒 ${rveJ.params.boxSizeMm} / 单胞 ${rveJ.params.cellSizeMm} mm`);
    // 体素类分支在外部容器下 fail-closed（既有行为，钉住不回退成静默按立方体导出）：提示并拒绝、零下载
    //（ofmesh 与 inp 同一 case 分支、同一句提示，只核对零下载）
    const dlBefore = downloads.length;
    for (const [fmt, tip] of [['inp', '暂不支持体素网格导出'], ['caesuite', '暂不支持 CAE 验证套件导出'], ['vti', '暂不支持 VTI 体素场导出'], ['py', '暂不支持脚本导出']]) {
      await click(page2, `.xm-item[data-export="${fmt}"]`);
      await page2.waitForFunction((w) => (document.getElementById('toast')?.textContent ?? '').includes(w), `外部 STL 容器${tip}`, { timeout: 15_000 });
    }
    // ofmesh 同 inp；m 同 py（同一守卫先于 py / m 分叉，提示相同——只核对零下载）
    await click(page2, '.xm-item[data-export="ofmesh"]');
    await click(page2, '.xm-item[data-export="m"]');
    await delay(1500);
    assert.equal(downloads.length, dlBefore, `体素类 / 脚本分支在外部容器下不得产生下载，实际 ${downloads.slice(dlBefore).map((d) => d.name).join(', ')}`);
    return `VTK ${f(vtk.spanMm)} mm（${vtk.triCount} 三角，units=${vtk.units}）；GLB ${f(glb.spanMm)} mm（${glb.vertexCount} 顶点，${glb.units}）；CFD-STL ${f(cfd.spanMm)} mm（${cfd.solidCount} solid / ${cfd.triCount} 三角）；G-code ${f(gc.spanMm)} mm（${gc.layers} 层，${gc.moves} 条移动）；周期 RVE 盒 ${f(rve.spanMm)} mm（${rve.triCount} 三角，单胞 ${rveJ.params.cellSizeMm.toFixed(4)} mm，scaleSource=${rveJ.params.scaleSource}）；INP / polyMesh / CAE 套件 / VTI / py / m 在外部容器下拒绝导出、零下载`;
  });
  await run('X5b 下载期间换容器 ⇒ 取消（零下载）；重新导出取新容器', async () => {
    const before = downloads.length;
    await page2.evaluate(() => {
      const subtle = crypto.subtle, original = subtle.digest.bind(subtle);
      window.__origDigest = original;
      let release; const wait = new Promise((resolve) => { release = resolve; });
      window.__releaseDigest = release; window.__digestReached = false;
      Object.defineProperty(subtle, 'digest', { configurable: true, value: (...args) => { window.__digestReached = true; return wait.then(() => original(...args)); } });
    });
    await click(page2, '.xm-item[data-export="pkg"]');
    await page2.waitForFunction(() => window.__digestReached, undefined, { timeout: 120_000 });
    const prevStatus = await page2.evaluate(() => document.getElementById('meshcont-status')?.textContent ?? '');
    await page2.setInputFiles('#meshcont-file', { name: 'box30.stl', mimeType: 'application/octet-stream', buffer: box30 });
    await page2.evaluate(() => window.__releaseDigest());
    await page2.waitForFunction(() => (document.getElementById('toast')?.textContent ?? '').includes('请重新导出交付包'), undefined, { timeout: 30_000 });
    await delay(2500);
    assert.equal(downloads.length, before, `换容器后不得产出旧容器的交付包，实际 ${downloads.slice(before).map((d) => d.name).join(', ')}`);
    await page2.evaluate(() => Object.defineProperty(crypto.subtle, 'digest', { configurable: true, value: window.__origDigest }));
    await page2.waitForFunction(
      (beforeText) => {
        const t = document.getElementById('meshcont-status')?.textContent ?? '';
        return t !== beforeText && t.includes('已启用');
      },
      prevStatus,
      { timeout: 150_000 },
    );
    await settle(page2, 2500);
    const pkg = await readZip(page2, 'x5b.zip');
    assert.ok(pkg.manifest.container.extentsMm.every((v) => Math.abs(v - 30) <= 1e-6), `重新导出应为新容器（30 mm）：${pkg.manifest.container.extentsMm}`);
    assert.ok(pkg.stl.spanMm.every((s) => Math.abs(s - 30) <= 0.75), `STL 跨度 ${pkg.stl.spanMm.map((s) => s.toFixed(4)).join('/')} mm`);
    const poro = 1 - pkg.stl.solidVolumeMm3 / 27000;
    assert.ok(Math.abs(poro - pkg.manifest.modelProvenance.porosityMesh) <= E_DISC, `30 mm 壳：STL 积分 ${poro.toFixed(6)} vs 清单 ${pkg.manifest.modelProvenance.porosityMesh.toFixed(6)}`);
    return `取消：下载 0 次；重新导出：容器 ${pkg.manifest.container.extentsMm.join('×')} mm，STL 跨度 ${pkg.stl.spanMm.map((s) => s.toFixed(4)).join('/')} mm，包络 27000 mm³`;
  });
  await run('X5c 移除容器 → 普通 10 mm：STL 跨度 ≈ 10 mm，包络 1000 mm³ 独立积分核对；清单不再带容器段', async () => {
    await click(page2, '#meshcont-remove');
    await settle(page2, 2500);
    const stl = readStl(readFileSync(await download(page2, 'stl', 'x5c.stl')));
    const pkg = await readZip(page2, 'x5c.zip');
    const j = JSON.parse(await readText(page2, 'json', 'x5c.json'));
    assert.ok(stl.spanMm.every((s) => Math.abs(s - 10) <= 0.2), `STL 跨度 ${stl.spanMm.map((s) => s.toFixed(4)).join('/')} mm`);
    assert.equal(pkg.manifest.container, null); assert.equal(pkg.manifest.sizeContract.totalWidthMm, 10); assert.equal(j.container, null);
    const poro = crossCheck(j, pkg, 1000, 10, 0.2, 'X5c');
    const t = runTool(pkg.file);
    assert.equal(t.status, 0, `离线验收工具非通过项：${nonPass(t).join('，')}`);
    assert.equal(await shareToast(page2), '分享链接已复制到剪贴板', '无容器时分享提示不应带容器说明');
    return `STL 跨度 ${stl.spanMm.map((s) => s.toFixed(4)).join('/')} mm；包络 1000 mm³：网格孔隙率 ${j.mesh.porosityMesh.toFixed(6)}（STL 独立积分 ${poro.toFixed(6)}）；工具退出 ${t.status}`;
  });

  // ───────────── X6 逆设计写回 ─────────────
  await run('X6 逆设计写回（周期 3 + 显式总宽 = 3 × 单胞）→ JSON → ZIP：指标与交付包一致，离线验收工具退出 0', async () => {
    await setVal(page2, 'inv-e', '30'); await setVal(page2, 'inv-k', '3'); await setVal(page2, 'inv-p', '80');
    await click(page2, '#btn-inv-solve');
    await page2.waitForFunction(() => (document.getElementById('inverse-result')?.textContent ?? '').includes('单胞'), undefined, { timeout: 60_000 });
    await click(page2, '#btn-inv-apply');
    const fr = await settle(page2, 2500);
    const j = JSON.parse(await readText(page2, 'json', 'x6.json'));
    const pkg = await readZip(page2, 'x6.zip');
    assert.equal(j.parameters.porosity, 80); assert.equal(j.parameters.cellSize, 3);
    const w = j.parameters.specimenSizeMm;
    assert.ok(w > 0 && Math.abs(w / 3 - 1) > 0.05, `应写入非 1 mm 单胞：总宽 ${w}`);
    assert.deepEqual([pkg.manifest.sizeContract.totalWidthMm, pkg.manifest.sizeContract.periods], [w, 3]);
    crossCheck(j, pkg, w ** 3, w, 0.2, 'X6');
    const t = runTool(pkg.file);
    assert.equal(t.status, 0, `离线验收工具非通过项：${nonPass(t).join('，')}`);
    return `总宽 ${w} mm = 3 × ${(w / 3).toFixed(3)} mm；交付包 R${pkg.manifest.modelProvenance.resolution}，网格孔隙率 ${j.mesh.porosityMesh.toFixed(6)}（目标 0.80），工具退出 ${t.status}`;
  });

  // ───────────── X7 NL 助手导出 ─────────────
  await run('X7 NL 助手「导出」走同一正式管线：下载的 STL 闭合（独立边配对审计）且与同设计交付包同一网格', async () => {
    const pkg = await readZip(page2, 'x7-ref.zip');
    const waiting = page2.waitForEvent('download', { timeout: 240_000 });
    await page2.evaluate(() => { document.getElementById('nl-input').value = '导出'; document.getElementById('nl-send').click(); });
    const dl = await waiting;
    const dlName = dl.suggestedFilename();
    const file = keepDir ? path.join(keepDir, 'x7-nl.stl') : await dl.path();
    if (keepDir) await dl.saveAs(file);
    const stl = readStl(readFileSync(file));
    assert.ok(/\.stl$/i.test(dlName), `NL 导出文件 ${dlName}`);
    assert.deepEqual([stl.openEdges, stl.nonManifoldEdges, stl.degenTris], [0, 0, 0], `NL 导出 STL 独立审计：开放边 ${stl.openEdges} 非流形边 ${stl.nonManifoldEdges}`);
    assert.equal(stl.triCount, pkg.stl.triCount, `NL 导出 STL 三角数 ${stl.triCount} ≠ 同设计交付包 ${pkg.stl.triCount}`);
    assert.ok(rel(stl.solidVolumeMm3, pkg.stl.solidVolumeMm3) <= 1e-9, 'NL 导出 STL 与交付包体积不同');
    return `${dlName}：${stl.triCount} 三角，闭合（独立审计 0 / 0 / 0），体积与同设计交付包一致`;
  });
} catch (e) {
  record('流程异常', false, String(e?.message ?? e).split('\n')[0] + (pageErrors.length ? '；页面错误：' + pageErrors.slice(0, 3).join(' | ') : ''));
} finally {
  if (pageErrors.length) console.log('页面错误：' + pageErrors.slice(0, 5).join(' | '));
  if (keepDir) writeFileSync(path.join(keepDir, 'summary.json'), JSON.stringify({ deploy: DEPLOY, recordedAt: new Date().toISOString(), results }, null, 2));
  await browser?.close();
  server.kill();
}
const fails = results.filter((r) => !r.ok).length;
console.log(`\nRESULT: ${results.length - fails} PASS / ${fails} FAIL  (EXPORT SNAPSHOT E2E)`);
if (fails) process.exitCode = 1;
