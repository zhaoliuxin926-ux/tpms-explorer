// node tpms/.verify/build_binding_e2e.mjs
// 构建请求绑定与高清终态回归（2026-12-20 第三轮任务书 T2「精确校正、高清终态与缓存」）。
//
// 缺陷背景（第三轮 T0 时间线证据）：结果处理器的一次性割线校正按返回 R 登记键，却调普通 L2 重建消费——
// 校正 iso 被丢弃；由过期 L2 请求登记的待校正参数被高清结果消费后又调起一次 L2 重建，约 1.2 s 后
// 迟到的 L2 帧覆盖高清帧。全新构建路径的界面终态 = L2 帧（76.0%），缓存回访路径终态 = 高清帧（75.6%）。
//
// 本门禁钉住（判据见第三轮运行目录 ACCEPTANCE.md 第 2 节，不事后放宽）：
//   B1 校正成功例   冷启动：校正请求回原设计、原 R、原档位（同 R 第二次请求，iso = 求根器斜率一步割线）；
//                   校正帧反馈更接近目标且 iso 真实落地；终态 = 高清校正帧；总请求数 2（不无限重试）
//   B2 无需校正例  schwarz k=4：高清档只发 1 次请求，终态 correction = within-tolerance
//   B3 未支持例    梯度双壳（非 exact 路径）：请求走体素二分（targetPorosity 有限），不发校正，帧 isoSource = none
//   B4 旧响应晚到  ① 重放旧 id 结果；② 伪造「当前 id + 错误 R」结果（绕过桥层 id 检查）——均不得改写画面帧；
//                   ③ 改参后取消：旧设计在飞请求的响应不得落屏，终态 = 新设计的定案帧
//   B10 校正被弃用  伪造一条误差更大的校正帧结果：保留基准帧（iso 来源仍是解析值），画面登记与缓存条目的
//                   选择原因同为 secant-not-closer（不停留在 pending）；回访零请求、原因与读数同冷路径
//   B5 连续回访    自动 → 10 mm → 2 mm → 10 mm → 自动 × 3 轮：各设计终态逐字段相同，回访零 Worker 请求
//   B6 快速连续改参 × 3 轮（不同起点连发到同一设计）：终态与独立复算（Node 同规则）一致、三轮相同
//   B7 同名容器替换 同名、同三角数、同最长边、不同形状的两个容器：键里的内容指纹不同，第二个容器真实重建，不命中第一个的缓存
//   B8 低档不覆盖高档 全程逐帧：同一设计已生效帧的档位序只增不减
//   B9 只改材料     零 Worker 请求、画面帧不降档不变，材料相关指标按新材料刷新且与独立复算一致
// 每个终态都等到明确的调度终态（状态区 data-build-state="settled"）并再静默 ≥1.5 s（跨过原覆盖窗口）复查。
// 记录的是实际 Worker 请求 / 结果与状态区登记的每次画面帧（MutationObserver），不是提示文字。
// 依赖：部署物（默认 docs/platform；TPMS_E2E_DEPLOY=<目录>）+ tpms/.verify/node_modules/playwright + Chrome；
//       缺浏览器或 Playwright → 退出 2（阻塞，不得记为通过）。留证：TPMS_BINDING_KEEP=<目录>（ui-timeline.json）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEPLOY = process.env.TPMS_E2E_DEPLOY ? path.resolve(process.env.TPMS_E2E_DEPLOY) : path.join(here, '../../docs/platform');
const keepDir = process.env.TPMS_BINDING_KEEP ? path.resolve(process.env.TPMS_BINDING_KEEP) : null;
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
/** 留证快照（每例结束后刷新一次）：页面在后续用例中被导航或关闭时，finally 里仍能写出已采集的请求与帧序列 */
let evidence = null, refreshEvidence = null;
async function run(name, fn) {
  try { record(name, true, await fn()); }
  catch (e) { record(name, false, String(e?.message ?? e).split('\n').slice(0, 3).join(' ')); }
  try { if (refreshEvidence) await refreshEvidence(); } catch { /* 留证失败不影响判定 */ }
}
const RANK = { preview: 0, l2: 1, hd: 2, export: 3 };
const hdR = (k) => 19 + k * 14;   // hdResolution（gyroid / schwarz solid_network：14 格/周期）
const num = (s) => Number(String(s ?? '').replace(/[^\d.eE+-]/g, ''));
const designOf = (key) => { const p = String(key).split('|'); if (p.length > 3) p[3] = 'R'; return p.join('|'); };
const f6 = (v) => (Number.isFinite(v) ? v.toFixed(6) : String(v));

/** 独立复算：与界面同一规则（解析 iso* → 实测反馈 → 斜率一步割线，钳制域与步长同求根器），Node 进程内构建 */
function oracle(type, k, pf, R) {
  const w = core.getDefaultWeights(type);
  const { iso, slope, band } = core.solveIsoAnalytic(core.getTpmsFunction(type, undefined), pf, w, undefined, `ui:${type}:`);
  core.globalBufferPool.reset();
  const r = core.buildSurface({ type, iso, periods: k, resolution: R, targetPorosity: undefined, weights: w, structureMode: 'solid_network', containerShape: 'cube', thickness: 1, gradientDir: 'none', hybrid: { enabled: false }, customFormula: '', preview: false, coloring: 'none' });
  const fb = core.correctionFeedback(r);
  let next = NaN;
  if (Math.abs(fb - pf) > 0.005 && Number.isFinite(slope) && Math.abs(slope) > 1e-6) {
    next = iso + (pf - fb) / slope;
    const bLo = band ? band[0] : -1.6, bHi = band ? band[1] : 1.6;
    next = Math.max(bLo, Math.min(bHi, next - iso > 0.35 ? iso + 0.35 : next < iso - 0.35 ? iso - 0.35 : next));
  }
  const attempted = Number.isFinite(next) && Math.abs(next - iso) > 1e-4;
  const pick = (x) => ({ porosity: x.porosityEstimate, area: x.surfaceArea, env: x.envelopeVolume });
  if (!attempted) return { iso, slope, fb, next: null, attempted, R, porosity: r.porosityEstimate, porosity2: null, frame: pick(r) };
  core.globalBufferPool.reset();
  const r2 = core.buildSurface({ type, iso: next, periods: k, resolution: R, targetPorosity: undefined, weights: w, structureMode: 'solid_network', containerShape: 'cube', thickness: 1, gradientDir: 'none', hybrid: { enabled: false }, customFormula: '', preview: false, coloring: 'none' });
  return { iso, slope, fb, next, attempted, R, porosity: r.porosityEstimate, porosity2: r2.porosityEstimate, frame: pick(r2) };
}
/** 手写二进制 STL（轴对齐盒；与平台无关） */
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

let page;
try {
  let ready = false; let lastErr = '';
  for (let i = 0; i < 200; i++) {
    if (server.exitCode !== null) throw Error(`测试静态服务器已退出（code ${server.exitCode}）`);
    try { if ((await fetch(base)).ok) { ready = true; break; } } catch (e) { lastErr = String(e?.cause?.code ?? e.message); }
    await delay(100);
  }
  assert.ok(ready, `测试服务器未就绪（${base}，部署物 ${DEPLOY}，最后一次探测错误：${lastErr || '非 200'}）`);
  page = await browser.newPage({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  await page.addInitScript(() => {
    const Native = window.Worker;
    const pending = new Map();
    const FRAME_ATTRS = ['data-build-state', 'data-frame-tier', 'data-frame-resolution', 'data-frame-iso', 'data-frame-iso-source', 'data-frame-correction', 'data-frame-closed', 'data-frame-key'];
    window.__tpBuilds = [];   // 实际 Worker build 请求与 result 消息（含被桥层丢弃的）
    window.__tpMsgs = [];     // 最近若干条结果消息（连同其 Worker，供重放 / 伪造）
    window.__tpFrames = [];   // 状态区登记的每一次画面帧变化
    window.__tpInjecting = false;
    const log = (e) => window.__tpBuilds.push(e);
    const wrap = (fn, self) => (ev) => {
      try {
        const d = ev.data;
        if (d && typeof d.type === 'string' && (d.type === 'result' || d.type === 'error' || d.type === 'cancelled')) {
          log({ kind: d.type, id: d.id, injected: window.__tpInjecting, t: Math.round(performance.now()), R: d.resolution, mmPerWc: pending.get(d.id), isoUsed: d.isoUsed, porosity: d.porosityEstimate, tris: d.triCount, closed: d.meshClosed });
        }
      } catch { /* 记录失败不影响页面 */ }
      return fn.call(self, ev);
    };
    window.Worker = class extends Native {
      constructor(...a) {
        super(...a);
        super.addEventListener('message', (ev) => {
          try {
            const d = ev.data;
            if (d && d.type === 'result' && d.positions) { window.__tpMsgs.push({ worker: this, data: d }); if (window.__tpMsgs.length > 6) window.__tpMsgs.shift(); }
          } catch { /* ignore */ }
        });
      }
      postMessage(msg, ...rest) {
        if (msg && msg.type === 'build') {
          const p = msg.params || {};
          pending.set(msg.id, p.mmPerWc);
          log({ kind: 'build', id: msg.id, t: Math.round(performance.now()), R: p.resolution, iso: p.iso, periods: p.periods, mmPerWc: p.mmPerWc, target: p.targetPorosity, hasSdf: !!p.containerMeshSdf, preview: !!p.preview });
        }
        const r = super.postMessage(msg, ...rest);
        if (msg && msg.type === 'build' && typeof window.__tpAfterBuildPost === 'function') window.__tpAfterBuildPost(msg.id, this);
        return r;
      }
      addEventListener(type, listener, options) {
        if (type === 'message' && typeof listener === 'function') return super.addEventListener(type, wrap(listener, this), options);
        return super.addEventListener(type, listener, options);
      }
      set onmessage(fn) { super.onmessage = typeof fn === 'function' ? wrap(fn, this) : fn; }
      get onmessage() { return super.onmessage; }
    };
    const record = () => {
      const el = document.getElementById('stat-toggle');
      if (!el) return;
      const ds = el.dataset;
      const f = { t: Math.round(performance.now()), state: ds.buildState ?? '', tier: ds.frameTier ?? '', R: ds.frameResolution ?? '', iso: ds.frameIso ?? '', src: ds.frameIsoSource ?? '', corr: ds.frameCorrection ?? '', closed: ds.frameClosed ?? '', key: ds.frameKey ?? '' };
      const last = window.__tpFrames.at(-1);
      if (last && ['tier', 'R', 'iso', 'src', 'corr', 'closed', 'key'].every((k) => last[k] === f[k])) { last.state = f.state; last.tState = f.t; return; }
      window.__tpFrames.push(f);
    };
    new MutationObserver((muts) => { if (muts.some((m) => m.target.id === 'stat-toggle')) record(); }).observe(document, { subtree: true, attributes: true, attributeFilter: FRAME_ATTRS });
  });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Number((document.querySelector('#stat-tris')?.textContent || '').replace(/[^\d.]/g, '')) > 0, undefined, { timeout: 90_000 });

  const builds = () => page.evaluate(() => window.__tpBuilds);
  const frames = () => page.evaluate(() => window.__tpFrames);
  refreshEvidence = async () => { evidence = { builds: await builds(), frames: await frames() }; };
  await refreshEvidence();
  const stats = () => page.evaluate(() => ({
    porosity: document.getElementById('stat-porosity')?.textContent ?? '', young: document.getElementById('stat-young')?.textContent ?? '',
    sv: document.getElementById('stat-sv')?.textContent ?? '', perm: document.getElementById('stat-perm')?.textContent ?? '',
    tris: document.getElementById('stat-tris')?.textContent ?? '', width: document.getElementById('sw-value')?.textContent ?? '',
    material: document.getElementById('stat-material')?.textContent ?? '', mc: document.getElementById('meshcont-status')?.textContent ?? '',
  }));
  const frame = () => page.evaluate(() => { const ds = document.getElementById('stat-toggle')?.dataset ?? {}; return { tier: ds.frameTier ?? '', R: ds.frameResolution ?? '', iso: ds.frameIso ?? '', src: ds.frameIsoSource ?? '', corr: ds.frameCorrection ?? '', closed: ds.frameClosed ?? '', key: ds.frameKey ?? '' }; });
  const setVal = (id, value) => page.evaluate(([id, value]) => {
    const el = document.getElementById(id);
    el.value = String(value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, [id, value]);
  const click = (sel) => page.locator(sel).evaluate((el) => el.click());
  /**
   * 等明确的调度终态并复查：状态区 data-build-state="settled"，且此后 quietMs 内
   * 画面帧 / Worker 请求 / 结果数量都不再变化（跨过原 L2 覆盖窗口 ≈1.2 s）。
   */
  async function settle(quietMs = 1500, timeout = 180_000) {
    const t0 = Date.now(); let sig = null; let changedAt = Date.now();
    for (;;) {
      const b = await builds(); const fr = await frames(); const f = await frame(); const s = await stats();
      const cur = JSON.stringify([b.length, fr.length, f, s.porosity, s.young, s.sv, s.perm, s.tris]);
      const now = Date.now();
      if (cur !== sig) { sig = cur; changedAt = now; }
      const st = await page.evaluate(() => document.getElementById('stat-toggle')?.dataset.buildState ?? null);
      // 旧构建没有终态信号（data-build-state 缺失）：退化为「静默 ≥ quietMs + 1.5 s 跨窗复查」，让实质性断言照常执行
      const quiet = now - changedAt;
      if (quiet >= quietMs && (st === 'settled' || (st === null && quiet >= quietMs + 1500))) return { stats: s, frame: f, nBuilds: b.length, nFrames: fr.length };
      if (now - t0 > timeout) throw new Error(`界面未在 ${timeout} ms 内到终态（buildState=${st}，最近帧 ${JSON.stringify(f)}）`);
      await delay(100);
    }
  }
  const since = async (n0, kind) => (await builds()).slice(n0).filter((e) => e.kind === kind && !e.injected);
  const expectFinal = (f, o, tag) => {
    assert.equal(f.tier, 'hd', `${tag}：终态档位 ${f.tier}`);
    assert.equal(f.R, String(o.R), `${tag}：终态 R ${f.R} ≠ ${o.R}`);
    assert.equal(f.src, 'analytic', `${tag}：终态 iso 来源 ${f.src}`);
    assert.ok(Math.abs(Number(f.iso) - o.iso) <= 1e-9, `${tag}：终态 iso ${f.iso} ≠ 解析 ${o.iso}`);
    assert.equal(f.corr, 'within-tolerance', `${tag}：终态校正状态 ${f.corr}（复算 |反馈−目标| = ${Math.abs(o.fb - PF).toFixed(6)}）`);
  };
  const expectSecant = (f, o, tag) => {
    assert.equal(f.tier, 'hd', `${tag}：终态档位 ${f.tier}`);
    assert.equal(f.R, String(o.R), `${tag}：终态 R ${f.R} ≠ ${o.R}`);
    assert.equal(f.src, 'secant', `${tag}：终态 iso 来源 ${f.src}`);
    assert.equal(f.corr, 'secant-closer', `${tag}：终态校正状态 ${f.corr}`);
    assert.ok(o.next !== null && Math.abs(Number(f.iso) - o.next) <= 1e-4, `${tag}：终态 iso ${f.iso} ≠ 独立复算 ${o.next}`);
  };
  const PF = 0.75;

  // ── B1 冷启动：校正成功例（gyroid k=3，75%）──
  const O_cold = oracle('gyroid', 3, PF, hdR(3));
  await run('B1 冷启动校正成功例：校正回原设计原 R、iso 落地、终态 = 高清校正帧、共 2 次请求', async () => {
    const st = await settle();
    const b = (await builds()).filter((e) => !e.injected);
    const reqs = b.filter((e) => e.kind === 'build'); const res = b.filter((e) => e.kind === 'result');
    const fr = (await frames()).filter((x) => x.key);   // 只看已登记的画面帧
    assert.equal(reqs.length, 2, `冷启动应恰好 2 次请求（基准 + 校正），实际 ${JSON.stringify(reqs.map((r) => [r.R, r.iso]))}`);
    assert.ok(reqs.every((r) => r.R === hdR(3)), `冷启动不得出现非高清档请求（校正须回原 R）：${reqs.map((r) => r.R)}`);
    assert.ok(Math.abs(reqs[0].iso - O_cold.iso) <= 1e-9, `首次请求 iso ${reqs[0].iso} ≠ 解析 ${O_cold.iso}`);
    assert.ok(reqs[0].mmPerWc === reqs[1].mmPerWc && reqs[0].periods === reqs[1].periods, '校正请求的周期数 / 尺度因子应与原请求一致');
    assert.ok(O_cold.next !== null && Math.abs(reqs[1].iso - O_cold.next) <= 1e-4, `校正请求 iso ${reqs[1].iso} ≠ 独立复算 ${O_cold.next}`);
    assert.equal(res.length, 2, `应收到 2 条结果，实际 ${res.length}`);
    assert.ok(Math.abs(res[1].isoUsed - reqs[1].iso) <= 1e-9, `校正帧回报 iso ${res[1].isoUsed} 未落在请求 iso ${reqs[1].iso}`);
    assert.ok(Math.abs(res[1].porosity - PF) < Math.abs(res[0].porosity - PF), `校正帧应更接近目标：${res[1].porosity} vs ${res[0].porosity}`);
    assert.ok(Math.abs(res[0].porosity - O_cold.porosity) <= 2e-3, `基准帧孔隙率 ${res[0].porosity} 与独立复算 ${O_cold.porosity} 相差过大`);
    assert.ok(O_cold.porosity2 !== null && Math.abs(res[1].porosity - O_cold.porosity2) <= 2e-3, `校正帧孔隙率 ${res[1].porosity} 与独立复算 ${O_cold.porosity2} 相差过大`);
    assert.equal(fr.length, 2, `画面帧序列应恰为 2（基准 pending → 校正帧），实际 ${JSON.stringify(fr)}`);
    assert.ok(fr[0].corr === 'pending' && fr[0].R === String(hdR(3)), `首帧应为同 R 基准帧（pending）：${JSON.stringify(fr[0])}`);
    expectSecant(fr[1], O_cold, '冷启动');
    assert.equal(st.frame.key, fr[1].key, '终态帧应是最后一帧');
    assert.equal(st.stats.porosity, (res[1].porosity * 100).toFixed(1) + '%', `界面孔隙率 ${st.stats.porosity} ≠ 校正帧 ${(res[1].porosity * 100).toFixed(1)}%`);
    return `R${hdR(3)}：iso ${O_cold.iso.toFixed(6)} → ${reqs[1].iso.toFixed(6)}；反馈 ${res[0].porosity.toFixed(6)} → ${res[1].porosity.toFixed(6)}（目标 0.75）；界面 ${st.stats.porosity} / ${st.stats.young} / ${st.stats.tris}`;
  });

  // ── B2 无需校正例（schwarz k=4）──
  // 【2026-12-22】两次改参放进同一个同步任务：分两步时，前一步（周期）排下的重建定时器若在后一步之前触发
  // （慢机上两步之间主线程卡顿超过 350 ms），会多发一对上一类型的请求，高清档请求数变成 2（宿舍机出现 1 次）
  const n_B2 = (await builds()).length;
  await page.evaluate(() => {
    const el = document.getElementById('cell-size');
    el.value = '4';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('[data-type="schwarz"]').click();
  });
  const O_nc = oracle('schwarz', 4, PF, hdR(4));
  await run('B2 无需校正例（schwarz k=4）：高清档只发 1 次请求，终态 correction = within-tolerance', async () => {
    assert.equal(O_nc.attempted, false, `复算表明该设计需要校正（|反馈−目标| = ${Math.abs(O_nc.fb - PF).toFixed(6)}），换用例`);
    const st = await settle();
    const reqs = await since(n_B2, 'build');
    const hdReqs = reqs.filter((r) => r.R === hdR(4));
    assert.equal(hdReqs.length, 1, `高清档请求数 ${hdReqs.length} ≠ 1：${JSON.stringify(reqs.map((r) => [r.R, r.iso]))}`);
    assert.ok(Math.abs(hdReqs[0].iso - O_nc.iso) <= 1e-9, `高清请求 iso ${hdReqs[0].iso} ≠ 解析 ${O_nc.iso}`);
    expectFinal(st.frame, O_nc, 'schwarz k=4');
    return `R${hdR(4)}：iso ${O_nc.iso.toFixed(6)}，反馈 ${O_nc.fb.toFixed(6)}（目标 0.75）；全部请求 ${JSON.stringify(reqs.map((r) => r.R))}；界面 ${st.stats.porosity}`;
  });

  // ── B3 未支持例（梯度双壳：非 exact 路径）──
  await click('[data-type="gyroid"]');
  await settle();
  const n_B3 = (await builds()).length;
  await click('[data-structure="gradient_shell"]');
  await run('B3 未支持例（梯度双壳）：请求走体素二分、不发校正，帧 isoSource = none', async () => {
    const st = await settle();
    const reqs = await since(n_B3, 'build');
    assert.ok(reqs.length >= 1, '应有重建请求');
    assert.ok(reqs.every((r) => Number.isFinite(r.target)), `非 exact 路径的请求应带有限 targetPorosity（体素二分）：${JSON.stringify(reqs.map((r) => r.target))}`);
    const hdReqs = reqs.filter((r) => r.R === hdR(4));
    assert.equal(hdReqs.length, 1, `高清档请求数 ${hdReqs.length} ≠ 1（不得派发校正）`);
    assert.equal(st.frame.tier, 'hd');
    assert.equal(st.frame.src, 'none', `终态 iso 来源 ${st.frame.src}`);
    assert.equal(st.frame.corr, '', `非 exact 路径不应有校正记录：${st.frame.corr}`);
    return `请求 ${JSON.stringify(reqs.map((r) => [r.R, r.target]))}；终态 R${st.frame.R}，界面 ${st.stats.porosity}`;
  });
  await click('[data-structure="solid_network"]');
  await settle();

  // ── B4 旧响应晚到 ──
  await run('B4① 重放旧 id 的结果消息：画面帧与读数不变', async () => {
    const before = { frames: (await frames()).length, ...(await stats()) };
    const replayed = await page.evaluate(() => {
      const msgs = window.__tpMsgs.filter((m) => m.data.type === 'result');
      window.__tpInjecting = true;
      try { for (const m of msgs) m.worker.dispatchEvent(new MessageEvent('message', { data: m.data })); }
      finally { window.__tpInjecting = false; }
      return msgs.length;
    });
    assert.ok(replayed >= 1, '没有可重放的结果消息');
    assert.ok(before.frames > 0, '页面没有登记任何画面帧（状态区帧来源信号缺失）——无法证明画面帧不变');
    await delay(700);
    const after = { frames: (await frames()).length, ...(await stats()) };
    assert.equal(after.frames, before.frames, `重放后多出画面帧（${before.frames} → ${after.frames}）`);
    assert.deepEqual(after, before, `重放后读数变化：${JSON.stringify([before, after])}`);
    return `重放 ${replayed} 条；画面帧 ${before.frames} → ${after.frames}；读数不变`;
  });
  await run('B4② 伪造「当前 id + 错误 R」结果（绕过桥层 id 检查）：请求绑定核对丢弃，真实结果照常落屏', async () => {
    const n0 = (await builds()).length;
    const f0 = (await frames()).length;
    await page.evaluate(() => {
      window.__tpAfterBuildPost = (id, worker) => {
        const last = window.__tpMsgs.filter((m) => m.data.type === 'result').at(-1);
        if (!last) return;
        window.__tpAfterBuildPost = null;
        // 延后一个宏任务：等主线程把该请求登记为在飞（activeBuild）后再送达，确保走到请求绑定核对而非“无在飞请求”分支
        setTimeout(() => {
          const forged = { ...last.data, id, resolution: 7, buildTimeMs: 0 };
          window.__tpInjecting = true;
          try { worker.dispatchEvent(new MessageEvent('message', { data: forged })); }
          finally { window.__tpInjecting = false; }
        }, 0);
      };
    });
    await setVal('porosity', '70');
    const st = await settle();
    const fr = (await frames()).slice(f0);
    assert.ok(fr.length >= 1, '改参后应有画面帧');
    assert.ok(fr.every((f) => f.R !== '7'), `伪造的 R7 结果被应用到画面：${JSON.stringify(fr)}`);
    assert.ok(fr.every((f) => f.key.includes('|70|')), `改参后出现其它设计的画面帧：${JSON.stringify(fr.map((x) => x.key.split('|').slice(0, 6)))}`);
    const res = (await since(n0, 'result')).filter((r) => r.R === hdR(4));
    assert.ok(res.length >= 1, '真实高清结果未到达');
    assert.equal(st.frame.tier, 'hd');
    return `改参后画面帧 ${JSON.stringify(fr.map((f) => [f.tier, f.R, f.src, f.corr]))}；伪造帧未落屏`;
  });
  await run('B4③ 改参后取消：旧设计在飞请求的响应不落屏，终态 = 新设计定案帧（与独立复算一致）', async () => {
    // 先回到 75%（缓存命中），再触发 72%（在飞）并立即改 78%
    await setVal('porosity', '75'); await settle();
    const n0 = (await builds()).length; const f0 = (await frames()).length;
    await setVal('porosity', '72');
    const t0 = Date.now();
    for (;;) { // 等 72% 的高清请求真正发出（在飞）
      const reqs = (await since(n0, 'build')).filter((r) => r.R === hdR(4));
      if (reqs.length >= 1) break;
      if (Date.now() - t0 > 30_000) throw new Error('72% 的高清请求未发出');
      await delay(10);
    }
    await setVal('porosity', '78');
    const st = await settle();
    const O78 = oracle('gyroid', 4, 0.78, hdR(4));
    const fr = (await frames()).slice(f0);
    const idx78 = fr.findIndex((f) => f.key.includes('|78|'));
    assert.ok(idx78 >= 0, '未见到 78% 设计的画面帧');
    assert.ok(fr.slice(idx78).every((f) => f.key.includes('|78|')), `78% 之后出现其它设计的帧：${JSON.stringify(fr.slice(idx78).map((f) => f.key.split('|').slice(0, 6)))}`);
    if (O78.attempted) expectSecant(st.frame, O78, '78%'); else expectFinal(st.frame, O78, '78%');
    assert.ok(st.frame.key.includes('|78|'), `终态不是 78% 设计：${st.frame.key.split('|').slice(0, 6)}`);
    const seq = fr.map((f) => [f.key.split('|')[4], f.tier, f.R, f.corr]);
    return `帧序列 ${JSON.stringify(seq)}；终态 iso ${st.frame.iso}（复算 ${O78.attempted ? f6(O78.next) : f6(O78.iso)}）`;
  });

  // ── B10 校正使误差扩大 ⇒ 保留基准候选并登记选择原因（伪造一条更差的校正帧结果）──
  let B10 = null;
  for (const p of [0.76, 0.74, 0.8]) {   // 本页尚未缓存、且复算表明需要校正的设计
    const o = oracle('gyroid', 3, p, hdR(3));
    if (o.attempted && o.next !== null) { B10 = { p, o }; break; }
  }
  await run('B10 校正使误差扩大 ⇒ 保留基准帧并登记选择原因；回访后原因与读数相同（冷路径 = 缓存路径）', async () => {
    assert.ok(B10, '候选设计都不需要校正，换用例');
    try {
      const R = hdR(3), pPct = Math.round(B10.p * 100);
      await setVal('cell-size', '3'); await settle();
      const n0 = (await builds()).length;
      await page.evaluate((R) => {
        let n = 0;
        window.__tpAfterBuildPost = (id, worker) => {
          const b = window.__tpBuilds.at(-1);
          if (!b || b.kind !== 'build' || b.R !== R) return;
          if (++n !== 2) return;   // 同 R 的第 2 次请求 = 割线校正请求
          window.__tpAfterBuildPost = null;
          setTimeout(() => {
            const d = window.__tpMsgs.filter((m) => m.data.type === 'result').at(-1)?.data;   // 基准帧的真实结果
            if (!d) return;
            const worse = d.porosityEstimate - 0.05;   // 比基准离目标更远
            const forged = { ...d, id, isoUsed: b.iso, porosityEstimate: worse, rawIndexSolidFraction: 1 - worse, meshSolidFraction: 1 - worse, buildTimeMs: 0 };
            window.__tpInjecting = true;
            try { worker.dispatchEvent(new MessageEvent('message', { data: forged })); } finally { window.__tpInjecting = false; }
          }, 0);
        };
      }, R);
      await setVal('porosity', String(pPct));
      const st = await settle();
      const all = (await builds()).slice(n0);
      const reqs = all.filter((e) => e.kind === 'build' && e.R === R);
      assert.equal(reqs.length, 2, `应恰为 2 次同 R 请求（基准 + 校正）：${JSON.stringify(reqs.map((r) => [r.R, r.iso]))}`);
      assert.ok(Math.abs(reqs[0].iso - B10.o.iso) <= 1e-9 && Math.abs(reqs[1].iso - B10.o.next) <= 1e-4, `请求 iso ${reqs.map((r) => r.iso)} ≠ 解析 / 独立复算 ${B10.o.iso} / ${B10.o.next}`);
      assert.equal(all.filter((e) => e.injected).length, 1, '伪造结果应恰为 1 条');
      const f = st.frame;
      assert.equal(f.tier, 'hd'); assert.equal(f.R, String(R));
      assert.equal(f.src, 'analytic', `误差扩大时应保留基准帧，实际 iso 来源 ${f.src}（校正帧落屏了）`);
      assert.ok(Math.abs(Number(f.iso) - B10.o.iso) <= 1e-9, `画面 iso ${f.iso} ≠ 基准 ${B10.o.iso}`);
      assert.equal(f.corr, 'secant-not-closer', `画面登记的选择原因「${f.corr}」——应为 secant-not-closer，不得停留在 pending`);
      const baseRes = all.find((e) => e.kind === 'result' && !e.injected && e.R === R);
      assert.ok(baseRes && Math.abs(baseRes.porosity - B10.o.porosity) <= 2e-3, `基准帧孔隙率 ${baseRes?.porosity} 与独立复算 ${B10.o.porosity} 相差过大`);
      assert.equal(st.stats.porosity, (baseRes.porosity * 100).toFixed(1) + '%', `界面孔隙率 ${st.stats.porosity} ≠ 保留的基准帧`);
      const sig = (x) => JSON.stringify([x.frame.tier, x.frame.R, x.frame.iso, x.frame.src, x.frame.corr, x.frame.closed, x.stats.porosity, x.stats.young, x.stats.sv, x.stats.perm, x.stats.tris]);
      const cold = sig(st);
      // 回访：先到未缓存设计，再回来——基准帧已补入缓存，应零 Worker 请求且原因 / iso / 读数与冷路径相同
      await setVal('porosity', String(pPct === 74 ? 73 : pPct + 1)); await settle();
      const n1 = (await builds()).length;
      await setVal('porosity', String(pPct));
      const st2 = await settle();
      assert.equal((await since(n1, 'build')).length, 0, '回访出现 Worker 请求（基准帧应已补入缓存）');
      assert.equal(sig(st2), cold, `缓存回访终态与冷路径不同\n  冷 ${cold}\n  热 ${sig(st2)}`);
      return `R${R} 目标 ${B10.p}：基准反馈 ${baseRes.porosity.toFixed(6)}，伪造校正帧 ${(baseRes.porosity - 0.05).toFixed(6)} 被弃用；画面 iso ${f.iso}（解析）、原因 ${f.corr}；界面 ${st.stats.porosity}；回访零请求、终态相同`;
    } finally {
      // 无论本例是否通过，都撤掉钩子并回到后续用例的起点（k=4、75%），避免连锁失败掩盖真实原因
      await page.evaluate(() => { window.__tpAfterBuildPost = null; });
      await setVal('cell-size', '4'); await setVal('porosity', '75'); await settle();
    }
  });

  // ── B5 连续回访 × 3 轮 ──
  await setVal('porosity', '75'); await settle();
  const term = {};      // 各设计终态（帧字段 + 读数）
  const terminalOf = (st) => JSON.stringify([st.frame.tier, st.frame.R, st.frame.iso, st.frame.src, st.frame.corr, st.frame.closed, st.frame.key, st.stats.porosity, st.stats.young, st.stats.sv, st.stats.perm, st.stats.tris, st.stats.width]);
  await run('B5 连续回访 × 3 轮（自动 → 10 mm → 2 mm → 10 mm → 自动）：各设计终态逐字段相同，回访零 Worker 请求', async () => {
    const rounds = []; let lastSt = null;
    for (let round = 1; round <= 3; round++) {
      const visits = [];
      for (const [name, act] of [['10', () => setVal('sw-mm', '10')], ['2', () => setVal('sw-mm', '2')], ['10b', () => setVal('sw-mm', '10')], ['auto', () => click('#sw-auto')]]) {
        const n0 = (await builds()).length;
        await act();
        const st = await settle();
        lastSt = st;
        const reqs = await since(n0, 'build'); const res = await since(n0, 'result');
        const key = name === '10b' ? '10' : name;
        const sig = terminalOf(st);
        if (term[key] === undefined) { term[key] = sig; visits.push(`${name}:建`); }
        else {
          assert.equal(sig, term[key], `第 ${round} 轮回访 ${name}：终态与首次不同\n  首次 ${term[key].slice(0, 400)}\n  本次 ${sig.slice(0, 400)}`);
          assert.equal(reqs.length, 0, `第 ${round} 轮回访 ${name}：出现 ${reqs.length} 次 Worker 请求（应命中完整有效的高清缓存）`);
          assert.equal(res.length, 0, `第 ${round} 轮回访 ${name}：出现 ${res.length} 条 Worker 结果`);
          visits.push(`${name}:缓存`);
        }
      }
      rounds.push(visits.join(' → '));
    }
    assert.ok(Object.keys(term).length === 3, `应记录 3 个设计的终态，实际 ${Object.keys(term)}`);
    const auto = JSON.parse(term.auto);
    assert.equal(auto[auto.length - 1], lastSt.stats.width, '最后一访应回到自动档');
    return rounds.join(' ‖ ') + '；终态（档位/R/iso/界面孔隙率）自动 ' + `${auto[0]} R${auto[1]} iso ${Number(auto[2]).toFixed(6)} ${auto[7]}` + '；10 mm ' + JSON.parse(term['10'])[7] + '；2 mm ' + JSON.parse(term['2'])[7];
  });

  // ── B6 快速连续改参 × 3 轮 ──
  const O74 = oracle('gyroid', 4, 0.74, hdR(4));   // 目标设计（gyroid k=4、74%、10 mm）的独立复算，B6 / B9 共用
  await run('B6 快速连续改参 × 3 轮（三条不同连发序列收束到 porosity 74% + 10 mm）：终态与独立复算一致、三轮相同', async () => {
    const sigs = []; const seqs = [];
    const starts = [['70', '72', '74'], ['80', '60', '74'], ['90', '50', '74']];
    for (let i = 0; i < 3; i++) {
      await setVal('sw-mm', '2'); await setVal('porosity', '80'); await settle(); // 先离开目标设计（连发前不在 74% / 10 mm）
      const f0 = (await frames()).length;
      await page.evaluate((vals) => {
        for (const v of vals) {
          const el = document.getElementById('porosity'); el.value = v;
          el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const w = document.getElementById('sw-mm'); w.value = '10';
        w.dispatchEvent(new Event('input', { bubbles: true })); w.dispatchEvent(new Event('change', { bubbles: true }));
      }, starts[i]);
      const st = await settle(2000);
      const sig = terminalOf(st); sigs.push(sig);
      seqs.push((await frames()).slice(f0).map((f) => [f.key.split('|')[4], f.key.includes('SW10') ? '10' : 'x', f.tier, f.R, f.corr]).map((a) => a.join(':')).join(' '));
      assert.ok(st.frame.key.includes('|74|') && st.frame.key.includes('|SW10|'), `第 ${i + 1} 轮终态不是目标设计：${st.frame.key.split('|').slice(0, 6)}`);
      if (O74.attempted) expectSecant(st.frame, O74, `第 ${i + 1} 轮`); else expectFinal(st.frame, O74, `第 ${i + 1} 轮`);
      if (i > 0) assert.equal(sig, sigs[0], `第 ${i + 1} 轮终态与第 1 轮不同`);
    }
    return `终态 R${hdR(4)} iso ${(await frame()).iso}（复算 ${O74.attempted ? f6(O74.next) : f6(O74.iso)}）；逐轮帧序列 ${JSON.stringify(seqs)}`;
  });

  // ── B9 只改材料 ──
  await run('B9 只改材料：零 Worker 请求、画面帧不变，材料相关指标按新材料刷新且与独立复算一致', async () => {
    const before = await settle();
    const n0 = (await builds()).length; const f0 = (await frames()).length;
    await click('[data-material="polymer"]');
    const after = await settle();
    const reqs = await since(n0, 'build'); const res = await since(n0, 'result');
    assert.equal(reqs.length, 0, `只改材料不应派发 Worker 请求，实际 ${JSON.stringify(reqs.map((r) => r.R))}`);
    assert.equal(res.length, 0, `只改材料不应有 Worker 结果，实际 ${res.length}`);
    assert.equal((await frames()).length, f0, '只改材料不应登记新的画面帧（几何缓存命中，同一帧）');
    assert.equal(after.frame.key, before.frame.key, '画面帧应是同一设计同一帧');
    assert.equal(after.frame.tier, 'hd', `只改材料后不得降档：${after.frame.tier} R${after.frame.R}`);
    for (const k of ['porosity', 'sv', 'perm', 'tris', 'width']) assert.equal(after.stats[k], before.stats[k], `${k}: ${after.stats[k]} vs ${before.stats[k]}`);
    assert.ok(after.stats.material.includes('PLLA'), `材料标签：${after.stats.material}`);
    assert.notEqual(after.stats.young, before.stats.young, `E* 应随材料变化：${before.stats.young} → ${after.stats.young}`);
    const pm = core.computePhysicsMetrics('gyroid', O74.frame.porosity, O74.frame.area, O74.frame.env, 'polymer', 'solid_network');
    assert.ok(Math.abs(num(after.stats.young) - pm.youngsModulusGPa) <= 0.005 + 1e-9, `界面 E* ${after.stats.young} vs 独立复算 ${pm.youngsModulusGPa.toFixed(4)} GPa`);
    await click('[data-material="auto"]');
    const back = await settle();
    assert.equal(back.stats.young, before.stats.young, '改回原材料后 E* 应恢复');
    assert.equal((await since(n0, 'build')).length, 0, '改回原材料同样零 Worker 请求');
    return `E* ${before.stats.young}（${before.stats.material}） → ${after.stats.young}（${after.stats.material}，复算 ${pm.youngsModulusGPa.toFixed(4)}） → ${back.stats.young}；孔隙率 / Sv / κ / 三角数不变；全程 0 次 Worker 请求`;
  });

  // ── B7 同名容器替换 ──
  const cube = boxStl(40, 40, 40), slab = boxStl(40, 20, 40);
  const hashCube = core.fingerprintBytes(cube.buffer.slice(cube.byteOffset, cube.byteOffset + cube.byteLength));
  const hashSlab = core.fingerprintBytes(slab.buffer.slice(slab.byteOffset, slab.byteOffset + slab.byteLength));
  await run('B7 同名容器替换（同名 shell.stl、同 12 三角、同最长边 40 mm、不同形状）：内容指纹区分缓存，第二个容器真实重建', async () => {
    assert.notEqual(hashCube, hashSlab, '两个样本的指纹不应相同');
    // 【2026-12-22】等待条件须先离开上传前的状态行：上一个容器启用后状态行本就以「已启用 —— 重建中」结尾，第二个
    // 同名容器上传时，首次轮询若抢在文件读入之前（状态行此时才转为「计算中」）就会立刻返回，随后 settle() 在 SDF Worker
    // 出结果前判静默 → 请求列表为空（慢 runner 偶发；main CI #525 的 Linux 专项败于此）
    // 【2026-12-23】等待上限 60 s → 150 s：容器 SDF（76³ 采样 × 12 三角）在 8 GB 慢机上实测约 42 s，
    // 系统负载高时偶发超过 60 s（P3 验收首轮 B7 即败于此，随后新旧部署物各 13/13）——超时上限不应贴着实测耗时
    const upload = async (buf) => {
      const before = await page.evaluate(() => document.getElementById('meshcont-status')?.textContent ?? '');
      await page.setInputFiles('#meshcont-file', { name: 'shell.stl', mimeType: 'application/octet-stream', buffer: buf });
      await page.waitForFunction((prev) => { const t = document.getElementById('meshcont-status')?.textContent ?? ''; return t !== prev && t.includes('已启用'); }, before, { timeout: 150_000 });
    };
    await upload(cube);
    const stA = await settle();
    assert.ok(stA.frame.key.includes(`|MC12:${hashCube}:`), `立方壳帧键缺内容指纹：${stA.frame.key.slice(-80)}`);
    assert.ok(stA.stats.mc.includes('40.00 × 40.00 × 40.00'), `状态行：${stA.stats.mc}`);
    assert.equal(stA.frame.src, 'none', '外部容器是非 exact 路径');
    const n0 = (await builds()).length; const f0 = (await frames()).length;
    await upload(slab);
    const stB = await settle();
    const reqs = await since(n0, 'build');
    assert.ok(reqs.length >= 1 && reqs.every((r) => r.hasSdf), `第二个容器必须真实重建（携带容器 SDF 的请求 ≥1），实际 ${JSON.stringify(reqs.map((r) => [r.R, r.hasSdf]))}`);
    const fr = (await frames()).slice(f0);
    assert.ok(fr.length >= 1 && fr.every((f) => f.key.includes(`|MC12:${hashSlab}:`)), `第二个容器的画面帧必须全部带自己的指纹：${JSON.stringify(fr.map((f) => f.key.slice(-60)))}`);
    assert.ok(!stB.frame.key.includes(hashCube), '第二个容器的终态帧不得带第一个容器的指纹');
    assert.ok(stB.stats.mc.includes('40.00 × 20.00 × 40.00'), `状态行：${stB.stats.mc}`);
    const tA = num(stA.stats.tris), tB = num(stB.stats.tris);
    assert.ok(tB < tA * 0.6, `薄板壳三角数 ${tB}k 应明显少于立方壳 ${tA}k（命中旧缓存则相同）`);
    assert.ok(Math.abs(num(stA.stats.porosity) - num(stB.stats.porosity)) <= 0.5, `同一 TPMS 的孔隙率不应随容器外形明显变化：${stA.stats.porosity} vs ${stB.stats.porosity}`);
    return `立方壳 ${tA}k 三角 / κ ${stA.stats.perm} → 薄板壳 ${tB}k / κ ${stB.stats.perm}；指纹 ${hashCube.slice(0, 8)} → ${hashSlab.slice(0, 8)}；请求 ${JSON.stringify(reqs.map((r) => r.R))}`;
  });
  await run('B7b 移除容器：回到无容器设计的缓存定案帧（帧不带容器段）；随后改到未缓存设计真实重建、因子回到显式总宽规则', async () => {
    const n0 = (await builds()).length; const f0 = (await frames()).length;
    await click('#meshcont-remove');
    const st = await settle();
    const fr = (await frames()).slice(f0);
    assert.ok(fr.length >= 1 && fr.every((f) => !f.key.includes('|MC')), `移除后的帧不得带容器段：${JSON.stringify(fr.map((f) => f.key.slice(-50)))}`);
    assert.ok(st.stats.mc.includes('已移除外部容器'), `状态行：${st.stats.mc}`);
    assert.ok(st.frame.key.includes('|SW10|') && st.frame.key.includes('|74|'), `移除后应回到移除前的无容器设计：${st.frame.key.split('|').slice(0, 6)}`);
    const n1 = (await builds()).length;
    await setVal('porosity', '73');
    const st2 = await settle();
    const reqs = await since(n1, 'build');
    const expectF = 10 / (2 * Math.PI);   // 显式总宽 10 mm：mm/wc = 总宽 / 2π（wc 域全宽 2π）
    assert.ok(reqs.length >= 1 && reqs.every((r) => !r.hasSdf && Math.abs(r.mmPerWc - expectF) <= 1e-12), `移除后的请求应不带容器 SDF、因子 = 总宽/(2π·周期数)：${JSON.stringify(reqs.map((r) => [r.R, r.hasSdf, r.mmPerWc]))}`);
    assert.equal(st2.frame.tier, 'hd');
    return `移除：回到 ${st.stats.porosity} / ${st.stats.tris}（缓存定案帧）；改 73%：请求 ${JSON.stringify(reqs.map((r) => [r.R, r.mmPerWc.toFixed(5)]))}；终态 ${st2.stats.porosity} / ${st2.stats.sv}`;
  });

  // ── B8 低档不覆盖高档（全程逐帧）──
  await run('B8 低档不覆盖高档：全程同一设计的已生效帧档位序只增不减', async () => {
    const fr = (await frames()).filter((x) => x.key);
    assert.ok(fr.length >= 10, `只登记了 ${fr.length} 个画面帧（状态区帧来源信号缺失）——无法逐帧核对`);
    const byDesign = new Map(); const violations = [];
    for (const f of fr) {
      if (!f.key) continue;   // 尚无画面帧时的发布
      const d = designOf(f.key); const r = RANK[f.tier];
      assert.ok(r !== undefined, `未知档位 ${f.tier}`);
      const prev = byDesign.get(d);
      if (prev !== undefined && r < prev.rank) violations.push(`${d.split('|').slice(0, 6).join('|')}：${prev.tier} → ${f.tier}`);
      if (prev === undefined || r >= prev.rank) byDesign.set(d, { rank: r, tier: f.tier });
    }
    assert.deepEqual(violations, [], `出现降档覆盖：${violations.join('；')}`);
    const tiers = {}; for (const f of fr) tiers[f.tier] = (tiers[f.tier] ?? 0) + 1;
    return `${fr.length} 帧 / ${byDesign.size} 个设计；档位分布 ${JSON.stringify(tiers)}`;
  });
} catch (e) {
  record('流程异常', false, String(e?.message ?? e).split('\n')[0]);
} finally {
  if (keepDir && evidence) {
    try {
      writeFileSync(path.join(keepDir, 'ui-timeline.json'), JSON.stringify({ deploy: DEPLOY, recordedAt: new Date().toISOString(), ...evidence, results }, null, 2));
    } catch { /* 留证失败不影响判定 */ }
  }
  await browser?.close();
  server.kill();
}
const fails = results.filter((r) => !r.ok).length;
console.log(`\nRESULT: ${results.length - fails} PASS / ${fails} FAIL  (BUILD BINDING E2E)`);
if (fails) process.exitCode = 1;
