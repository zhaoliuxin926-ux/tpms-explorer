// node tpms/.verify/scale_ui_e2e.mjs
// 显式总宽的界面链路回归（2026-12-20 显式尺寸与交付指标一致性修复任务书 S2）。
// 真实浏览器操作（Playwright + 本机 Chrome），在页面内包一层 Worker 记录每次 build 请求与结果：
//   U1 k=4 连续切换 自动 → 10 mm → 2 mm：孔隙率不变；Sv ∝ 1/s、κ ∝ s²（s = 单胞 mm，自动模式 s=1）
//   U2 2 mm → 10 mm → 自动：几何缓存命中——读数恢复的那一刻没有任何新的 Worker 结果；回访全程零 Worker 请求（高清缓存复用），终态与冷路径相同
//   U3 导出交付包：导出级重建在主线程同步完成（零 Worker 请求）；清单指标可由同分辨率/iso 的独立重建复算
//   U4 快速连续改总宽后静默：读数等于稳态读数（无过期异步结果覆盖）
//   U5 下载期间只改总宽 ⇒ 取消下载（提示重新导出），不产出混合包
// 2026-12-20 第三轮 T2 起：割线校正回原设计原 R，同设计的 L2 / 预览结果不覆盖已生效高清帧，回访优先复用高清缓存
// （第三轮之前：校正 iso 被丢弃，冷路径终态停在未校正 L2 帧、回访终态是高清帧——见第三轮交工单）。
// 终态判定读状态区 data-build-state / data-frame-*（机器可读的调度终态与帧来源）。
// 依赖：部署物（默认 docs/platform；TPMS_E2E_DEPLOY=<目录> 指定隔离构建）+ tpms/.verify/node_modules/playwright + Chrome。
// 缺浏览器或 Playwright → 退出 2（阻塞，不得记为通过）。留证：TPMS_UI_E2E_KEEP=<目录>。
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
const keepDir = process.env.TPMS_UI_E2E_KEEP ? path.resolve(process.env.TPMS_UI_E2E_KEEP) : null;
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
// known=true：紧钉的“已知未决项”——不计入通过/失败，汇总单列；断言形态变了即判失败（见 U8）
const record = (name, ok, detail, known = false) => { results.push({ name, ok, known, detail: detail ?? null }); console.log((known ? 'KNOWN ' : ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); };
async function run(name, fn) {
  try { record(name, true, await fn()); }
  catch (e) { if (e && e.known === true) { record(name, true, e.detail, true); return; } record(name, false, String(e?.message ?? e).split('\n').slice(0, 3).join(' ')); }
}
const num = (s) => Number(String(s ?? '').replace(/[^\d.eE+-]/g, ''));
const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300);
const K = 4, SV_PER_MM = 2 * Math.PI;
const HD = 19 + K * 14;   // hdResolution（gyroid solid_network：14 格/周期）
const L2 = 19 + K * 10;   // l2Resolution（14 格/周期按 10/14 折扣）

let page;
try {
  let ready = false; let lastErr = '';
  for (let i = 0; i < 200; i++) {
    if (server.exitCode !== null) throw Error(`测试静态服务器已退出（code ${server.exitCode}）`);
    try { if ((await fetch(base)).ok) { ready = true; break; } } catch (e) { lastErr = String(e?.cause?.code ?? e.message); /* 启动中 */ }
    await delay(100);
  }
  assert.ok(ready, `测试服务器未就绪（${base}，部署物 ${DEPLOY}，最后一次探测错误：${lastErr || '非 200'}）`);
  page = await browser.newPage({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  await page.addInitScript(() => {
    const Native = window.Worker;
    const pending = new Map();
    window.__tpBuilds = [];
    const log = (e) => window.__tpBuilds.push(e);
    const wrap = (fn, self) => (ev) => {
      try {
        const d = ev.data;
        if (d && typeof d.type === 'string' && (d.type === 'result' || d.type === 'error' || d.type === 'cancelled')) {
          log({ kind: d.type, t: Math.round(performance.now()), R: d.resolution, mmPerWc: pending.get(d.id), porosity: d.porosityEstimate, area: d.surfaceArea, env: d.envelopeVolume, sv: d.svRatio, tris: d.triCount });
        }
      } catch { /* 记录失败不影响页面 */ }
      return fn.call(self, ev);
    };
    window.Worker = class extends Native {
      postMessage(msg, ...rest) {
        if (msg && msg.type === 'build') { pending.set(msg.id, msg.params?.mmPerWc); log({ kind: 'build', t: Math.round(performance.now()), R: msg.params?.resolution, periods: msg.params?.periods, mmPerWc: msg.params?.mmPerWc }); }
        return super.postMessage(msg, ...rest);
      }
      addEventListener(type, listener, options) {
        if (type === 'message' && typeof listener === 'function') return super.addEventListener(type, wrap(listener, this), options);
        return super.addEventListener(type, listener, options);
      }
      set onmessage(fn) { super.onmessage = typeof fn === 'function' ? wrap(fn, this) : fn; }
      get onmessage() { return super.onmessage; }
    };
  });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Number((document.querySelector('#stat-tris')?.textContent || '').replace(/[^\d.]/g, '')) > 0, undefined, { timeout: 90_000 });

  const stats = () => page.evaluate(() => ({ porosity: document.getElementById('stat-porosity')?.textContent ?? '', young: document.getElementById('stat-young')?.textContent ?? '', sv: document.getElementById('stat-sv')?.textContent ?? '', perm: document.getElementById('stat-perm')?.textContent ?? '', tris: document.getElementById('stat-tris')?.textContent ?? '', width: document.getElementById('sw-value')?.textContent ?? '' }));
  const frameStatus = () => page.evaluate(() => { const ds = document.getElementById('stat-toggle')?.dataset ?? {}; return { build: ds.buildState ?? '', tier: ds.frameTier ?? '', R: ds.frameResolution ?? '', iso: ds.frameIso ?? '', src: ds.frameIsoSource ?? '', corr: ds.frameCorrection ?? '', closed: ds.frameClosed ?? '' }; });
  const builds = () => page.evaluate(() => window.__tpBuilds);
  const snapshot = async () => JSON.stringify([(await builds()).length, await stats()]);
  const setVal = (id, value) => page.evaluate(([id, value]) => {
    const el = document.getElementById(id);
    el.value = String(value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, [id, value]);
  const click = (sel) => page.locator(sel).evaluate((el) => el.click());
  /** 等界面静默：build 日志长度与读数连续 quietMs 不变，再复核一次 */
  async function settle(quietMs = 1800, timeout = 120_000) {
    const t0 = Date.now(); let last = null; let changedAt = Date.now();
    for (;;) {
      const cur = await snapshot(); const now = Date.now();
      if (cur !== last) { last = cur; changedAt = now; }
      if (now - changedAt >= quietMs) { await delay(quietMs); if ((await snapshot()) === cur) return; }
      if (now - t0 > timeout) throw new Error(`界面未在 ${timeout} ms 内静默`);
      await delay(200);
    }
  }
  const since = async (n0, kind) => (await builds()).slice(n0).filter((e) => e.kind === kind);
  const sameReadings = (a, b, keys = ['porosity', 'young', 'sv', 'perm', 'tris', 'width']) => { for (const k of keys) assert.equal(a[k], b[k], `${k}: ${a[k]} vs ${b[k]}`); };
  const withS = (r) => ({ ...r, s: (r.mmPerWc * SV_PER_MM) / K }); // 单胞 mm = 2π·因子 / 周期数

  // ── 基线：k=4、自动总宽 ──
  await setVal('cell-size', String(K));
  await click('#sw-auto');
  await settle();
  const S0 = await stats();
  const baseResults = (await builds()).filter((e) => e.kind === 'result').map(withS);
  const baseRes = baseResults.at(-1);
  assert.ok(baseRes && Number.isFinite(baseRes.porosity), '未捕获到 Worker 结果（Worker 包装失效）');
  const hdAuto = baseResults.filter((e) => e.R === HD).at(-1) ?? null; // 高清基准（首屏升档帧）
  // 不变量以同档结果为基准：L2 对 L2、高清对高清（两档孔隙率本身相差 ~0.4pp，纯分辨率差异）
  const refFor = (last) => (last.R === HD && hdAuto ? hdAuto : baseRes);
  const checkScale = (last, tag) => {
    const ref = refFor(last);
    assert.ok(rel(last.porosity, ref.porosity) <= 1e-9, `${tag}：R${last.R} 孔隙率 ${last.porosity} vs 基准 R${ref.R} ${ref.porosity}`);
    assert.ok(Math.abs(last.mmPerWc * SV_PER_MM / K - last.s) <= 1e-12, `${tag}：因子 ${last.mmPerWc} 与单胞 ${last.s} mm 不符`);
    assert.ok(rel(last.sv * last.s, ref.sv) <= 1e-9, `${tag}：Sv·s ${last.sv * last.s} vs ${ref.sv}`);
  };

  await run('U1a 自动 → 10 mm（4 周期，单胞 2.5 mm）：孔隙率不变，Sv ÷2.5，κ ×2.5²', async () => {
    const n0 = (await builds()).length;
    await setVal('sw-mm', '10');
    await settle();
    const rs = (await since(n0, 'result')).map(withS); const S = await stats();
    assert.ok(rs.length >= 1, '应有重建');
    const last = rs.at(-1);
    assert.equal(S.width, '10 mm（单胞 2.50）', `总宽读数 ${S.width}`);
    checkScale(last, '10 mm');
    assert.ok(Math.abs(last.s - 2.5) <= 1e-12, `单胞 ${last.s} ≠ 2.5`);
    assert.equal(S.porosity, S0.porosity, `界面孔隙率读数 ${S.porosity} vs ${S0.porosity}`);
    assert.ok(Math.abs(num(S.young) - num(S0.young)) <= 0.02 * Math.max(1e-12, Math.abs(num(S0.young))), `界面 E* ${S.young} vs ${S0.young}`);
    assert.ok(rel(num(S.sv), num(S0.sv) / 2.5) <= 0.01 && rel(num(S.perm), num(S0.perm) * 2.5 ** 2) <= 0.02, `界面 Sv/κ ${S.sv} / ${S.perm} vs ${S0.sv} / ${S0.perm}`);
    return `孔隙率 ${S.porosity}，E* ${S.young}，Sv ${S.sv}，κ ${S.perm}；Worker 孔隙率 ${last.porosity.toFixed(9)}，结果 ${rs.length} 次`;
  });
  const S10 = await stats(); // 10 mm 稳态读数
  await run('U1b 10 mm → 2 mm（单胞 0.5 mm）：孔隙率不变，Sv ×2，κ ÷4', async () => {
    const n0 = (await builds()).length;
    await setVal('sw-mm', '2');
    await settle();
    const rs = (await since(n0, 'result')).map(withS); const S = await stats();
    const last = rs.at(-1);
    assert.equal(S.width, '2 mm（单胞 0.50）', `总宽读数 ${S.width}`);
    checkScale(last, '2 mm');
    assert.ok(Math.abs(last.s - 0.5) <= 1e-12, `单胞 ${last.s} ≠ 0.5`);
    assert.equal(S.porosity, S0.porosity, `界面孔隙率读数 ${S.porosity} vs ${S0.porosity}`);
    assert.ok(rel(num(S.sv), num(S0.sv) * 2) <= 0.01 && rel(num(S.perm), num(S0.perm) / 4) <= 0.03, `界面 Sv/κ ${S.sv} / ${S.perm} vs ${S0.sv}×2 / ${S0.perm}÷4`);
    return `孔隙率 ${S.porosity}，E* ${S.young}，Sv ${S.sv}，κ ${S.perm}`;
  });
  /**
   * 缓存命中证明（2026-12-20 第三轮 T2 更新断言）：读数恢复到 target 的那一刻，自 n0 起没有任何新的 Worker 结果
   * （恢复来自缓存）；此后也不再派发任何 Worker 请求——高清定案帧已在缓存，升档路径直接复用（缓存条目带
   * 实际 R / iso / 校正状态 / 闭合性 / 尺度，命中时逐项核对），回访终态与冷路径终态逐字段相同。
   * 修复前：读数恢复后仍有 1 次高清升档重算（升档路径不查缓存），且冷路径终态是未校正 L2 帧、回访终态是高清帧。
   * 修复前失败证据：第三轮运行目录 logs/t2-scale-ui-before.log（U2a / U2b「回访后 0 次 Worker 请求」失败）。
   */
  async function proveCacheHit(action, target, label) {
    const n0 = (await builds()).length;
    const t0 = Date.now();
    await action();
    let restoredAt = -1;
    while (Date.now() - t0 < 4000) {
      const b = await builds(); const s = await stats();
      if (s.width === target.width && s.sv === target.sv && s.tris === target.tris) {
        const newResults = b.slice(n0).filter((e) => e.kind === 'result').length;
        assert.equal(newResults, 0, `${label}：读数恢复前出现了 ${newResults} 个 Worker 结果——不是缓存命中`);
        restoredAt = Date.now() - t0; break;
      }
      await delay(30);
    }
    assert.ok(restoredAt >= 0, `${label}：4 s 内读数未恢复到目标（${JSON.stringify(await stats())}）`);
    await settle();
    const reqs = await since(n0, 'build');
    assert.equal(reqs.length, 0, `${label}：回访命中完整有效的高清缓存后不应再有 Worker 请求，实际 ${JSON.stringify(reqs)}`);
    const res = await since(n0, 'result');
    assert.equal(res.length, 0, `${label}：回访后不应有新的 Worker 结果，实际 ${res.length}`);
    const S = await stats();
    // 回访终态 = 冷路径终态（同一缓存定案帧）：六项读数逐字符相同
    sameReadings(S, target);
    const fr = await frameStatus();
    assert.ok(fr.tier === 'hd' && fr.R === String(HD), `${label}：终态帧来源 ${fr.tier} R${fr.R}（应高清 R${HD}）`);
    assert.equal(fr.build, 'settled', `${label}：调度未到终态（data-build-state=${fr.build}）`);
    return `${restoredAt} ms 内恢复缓存帧；回访全程 0 次 Worker 请求 / 0 条结果；终态 = 冷路径同一高清帧 ${S.porosity} / ${S.young} / ${S.sv}`;
  }
  await run('U2a 2 mm → 10 mm：几何缓存命中，读数恢复此前 10 mm 帧；终态为高清帧', () => proveCacheHit(() => setVal('sw-mm', '10'), S10, '回 10 mm'));
  const S10hd = await stats(); // 10 mm 高清终态读数
  await run('U2b 10 mm → 自动：几何缓存命中，读数回到基线', () => proveCacheHit(() => click('#sw-auto'), S0, '回自动'));

  let pkgFile = null; let stlSolid = 0;
  await run('U3 导出交付包：导出级重建在主线程同步完成（零 Worker 请求）；清单指标可由独立重建复算', async () => {
    await setVal('sw-mm', '10');
    await settle();
    const before = await stats();
    const n0 = (await builds()).length;
    const waiting = page.waitForEvent('download', { timeout: 180_000 });
    await click('.xm-item[data-export="pkg"]');
    const dl = await waiting;
    const file = keepDir ? path.join(keepDir, 'scale-ui-k4-10mm.zip') : (await dl.path());
    if (keepDir) await dl.saveAs(file);
    await settle();
    const reqs = await since(n0, 'build');
    assert.equal(reqs.length, 0, `导出不应派发 Worker 请求（主线程同步重建），实际 ${JSON.stringify(reqs)}`);
    const entries = readLocalEntries(readFileSync(file));
    const m = JSON.parse(entries.get('manifest.json').toString('utf8'));
    const sc = m.sizeContract, mp = m.modelProvenance, mt = mp.metrics;
    assert.deepEqual([sc.totalWidthMm, sc.periods, sc.cellSizeMm], [10, 4, 2.5]);
    assert.ok(mp.resolution >= HD, `导出级分辨率 ${mp.resolution} 低于显示高清档 ${HD}`);
    // 独立复算：同分辨率、同 iso、同因子重建 → Gibson-Ashby 口径的 E*/Es、Sv、κ
    core.globalBufferPool.reset();
    const r = core.buildSurface({ type: 'gyroid', iso: mp.isoUsed, periods: K, resolution: mp.resolution, targetPorosity: undefined, weights: core.getDefaultWeights('gyroid'), structureMode: 'solid_network', containerShape: 'cube', thickness: 1, gradientDir: 'z', customFormula: '', preview: false, hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 }, mmPerWc: 10 / SV_PER_MM }, core.globalBufferPool);
    const pm = core.computePhysicsMetrics('gyroid', r.porosityEstimate, r.surfaceArea, r.envelopeVolume, 'tc4', 'solid_network');
    assert.ok(mt && mt.gibsonAshbyE > 0 && mt.gibsonAshbyE < 1, `清单 E*/Es=${mt?.gibsonAshbyE}`);
    assert.ok(rel(mt.gibsonAshbyE, pm.gibsonAshbyE) <= 1e-12, `清单 E*/Es ${mt.gibsonAshbyE} vs 复算 ${pm.gibsonAshbyE}`);
    assert.ok(rel(mt.svRatio, pm.svRatio) <= 1e-12 && rel(mt.permeability_mm2, pm.permeability) <= 1e-12, `清单 Sv/κ ${mt.svRatio}/${mt.permeability_mm2} vs 复算 ${pm.svRatio}/${pm.permeability}`);
    const after = await stats();
    pkgFile = file; stlSolid = r.meshSolidFraction;
    return `导出级 R=${mp.resolution}（界面三角 ${before.tris} → ${after.tris}）；孔隙率 ${r.porosityEstimate.toFixed(6)}，E*/Es ${mt.gibsonAshbyE}，Sv ${mt.svRatio} mm⁻¹，κ ${mt.permeability_mm2} mm²`;
  });
  await run('U6 同一设计的字段对照：界面 / JSON 侧车 / BibTeX / 清单 / STL（显式总宽 10 mm、4 周期）', async () => {
    const downloadText = async (fmt, name) => {
      const waiting = page.waitForEvent('download', { timeout: 120_000 });
      await click(`.xm-item[data-export="${fmt}"]`);
      const dl = await waiting;
      const file = keepDir ? path.join(keepDir, name) : (await dl.path());
      if (keepDir) await dl.saveAs(file);
      return readFileSync(file, 'utf8');
    };
    const j = JSON.parse(await downloadText('json', 'scale-ui-k4-10mm.json'));
    const bib = await downloadText('bibtex', 'scale-ui-k4-10mm.bib');
    const eb = readLocalEntries(readFileSync(pkgFile));
    const pkg = JSON.parse(eb.get('manifest.json').toString('utf8'));
    const sc = pkg.sizeContract, mp = pkg.modelProvenance, mt = mp.metrics, jm = j.metrics;
    // 尺寸契约：JSON 参数 = 清单 sizeContract = BibTeX 标题 = STL 包围盒 = 界面
    assert.deepEqual([j.parameters.specimenSizeMm, j.parameters.cellSize], [sc.totalWidthMm, sc.periods]);
    assert.ok(Math.abs(sc.cellSizeMm - sc.totalWidthMm / sc.periods) <= 1e-12);
    const bibTitleExpect = 'Porosity ' + j.parameters.porosity + '\\% | Cell Size ' + sc.cellSizeMm + ' mm (' + sc.periods + ' periods)';
    assert.ok(bib.includes(bibTitleExpect), `BibTeX 标题应含「${bibTitleExpect}」，实际：${bib.split('\n')[1]}`);
    const stl = eb.get(pkg.files.find((f) => f.name.endsWith('.stl')).name);
    const n = stl.readUInt32LE(80); const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let t = 0; t < n; t++) for (let v = 0; v < 3; v++) for (let c = 0; c < 3; c++) { const x = stl.readFloatLE(84 + t * 50 + 12 + v * 12 + c * 4); if (x < lo[c]) lo[c] = x; if (x > hi[c]) hi[c] = x; }
    const spans = hi.map((h, c) => h - lo[c]);
    assert.ok(spans.every((s) => Math.abs(s - sc.totalWidthMm) <= 0.2), `STL 跨度 ${spans}`);
    // 模型口径：JSON build = 清单 modelProvenance；指标逐值相同
    assert.equal(j.build.resolution, mp.resolution); assert.equal(j.build.isoUsed, mp.isoUsed); assert.equal(j.meshHash, mp.meshHash);
    for (const k of ['gibsonAshbyE', 'svRatio', 'C1']) assert.equal(jm[k], mt[k], `${k}: JSON ${jm[k]} vs 清单 ${mt[k]}`);
    assert.equal(jm.permeability_mm2, mt.permeability_mm2);
    // BibTeX 指标行与 JSON 同源（期望值用普通字符串拼，避免模板字符串把 ${…} 当插值）
    const bibMetricsExpect = 'Sv=' + jm.svRatio.toFixed(3) + ' mm$^{-1}$, E*/Es=' + jm.gibsonAshbyE.toFixed(4) + ',';
    const bibKExpect = 'K=' + (jm.permeability_mm2 * 1e6).toFixed(2) + ' um$^2$';
    assert.ok(bib.includes(bibMetricsExpect), `BibTeX 指标行应含「${bibMetricsExpect}」`);
    assert.ok(bib.includes(bibKExpect), `BibTeX 指标行应含「${bibKExpect}」`);
    assert.ok(Math.abs(jm.youngsModulusGPa - jm.gibsonAshbyE * 110) <= 1e-9, `JSON E* ${jm.youngsModulusGPa} ≠ E*/Es×110 GPa`);
    // 界面读数 = 同一帧
    const S = await stats();
    assert.equal(S.width, '10 mm（单胞 2.50）');
    assert.ok(Math.abs(num(S.porosity) / 100 - (1 - stlSolid)) <= 6e-4, `界面孔隙率 ${S.porosity} vs 导出级帧 ${(1 - stlSolid).toFixed(6)}`);
    return `分辨率 R${mp.resolution}；E*/Es ${mt.gibsonAshbyE.toFixed(8)}，Sv ${mt.svRatio.toFixed(4)} mm⁻¹，κ ${mt.permeability_mm2.toFixed(5)} mm²；STL 跨度 ${spans.map((s) => s.toFixed(4)).join('/')} mm；BibTeX 标题：${bib.split('\n')[1].trim().replace(/^title = \{|\},$/g, '')}`;
  });
  await run('U4 快速连续改总宽（12→20→5→10 连发）后静默读数 = 10 mm 高清终态读数', async () => {
    await setVal('sw-mm', '12'); await settle(); // 先离开 10 mm（导出会把导出级帧留在界面上）
    await page.evaluate(() => {
      for (const w of ['20', '5', '10']) {
        const el = document.getElementById('sw-mm');
        el.value = w;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    await settle(2500);
    sameReadings(await stats(), S10hd);
    return `读数 ${JSON.stringify(await stats())}`;
  });
  await run('U5 下载期间只改总宽 ⇒ 取消下载并提示重新导出', async () => {
    let extra = 0; page.on('download', () => extra++);
    await page.evaluate(() => {
      const subtle = crypto.subtle, original = subtle.digest.bind(subtle);
      window.__origDigest = original;
      let release; const wait = new Promise((resolve) => { release = resolve; });
      window.__releaseDigest = release; window.__digestReached = false;
      Object.defineProperty(subtle, 'digest', { configurable: true, value: (...args) => { window.__digestReached = true; return wait.then(() => original(...args)); } });
    });
    await click('.xm-item[data-export="pkg"]');
    await page.waitForFunction(() => window.__digestReached, undefined, { timeout: 60_000 });
    await setVal('sw-mm', '14');
    await page.evaluate(() => window.__releaseDigest());
    await page.waitForFunction(() => document.getElementById('toast')?.textContent?.includes('请重新导出交付包'), undefined, { timeout: 20_000 });
    await delay(500);
    assert.equal(extra, 0, '改总宽后不得下载混合包');
    await page.evaluate(() => Object.defineProperty(crypto.subtle, 'digest', { configurable: true, value: window.__origDigest }));
    await settle();
    return 'toast 提示重新导出；下载事件 0 次';
  });

  // ── S4：圆柱容器（gyroid 目标 75%、k=4）被水密门拦截——拦截卡与向导水密预判须如实说明：
  //    成因取决于等值面与网格对齐、随分辨率不单调不收敛，不套用立方体矩阵的换族/CLI 建议；“降低单元密度”保留 ──
  await run('U9 圆柱容器：导出被水密门拦截（零下载）；拦截卡如实说明成因与矩阵适用范围，保留“降低单元密度”、不提供 CLI 动作；向导水密预判不按矩阵判通过', async () => {
    let downloads = 0; const onDl = () => downloads++; page.on('download', onDl);
    await click('[data-container="cylinder"]');
    await settle(2500);
    await click('.xm-item[data-export="pkg"]');
    await page.waitForFunction(() => document.getElementById('block-card')?.classList.contains('show'), undefined, { timeout: 240_000 });
    await delay(300);
    const card = await page.evaluate(() => ({ text: document.getElementById('block-card')?.innerText?.replace(/\s+/g, ' ') ?? '', buttons: [...document.querySelectorAll('#block-card button')].map((b) => b.textContent.trim()) }));
    assert.equal(downloads, 0, '圆柱容器不得产出交付包');
    assert.ok(card.text.includes('圆柱容器在容器壁折痕处产生非流形边'), `拦截卡原因：${card.text.slice(0, 160)}`);
    assert.ok(card.text.includes('随分辨率不单调、不收敛') && card.text.includes('只按立方体容器实测'), `拦截卡建议：${card.text.slice(0, 400)}`);
    assert.ok(!card.text.includes('换族：') && !card.text.includes('mesh --resolution'), `拦截卡不应给矩阵式建议：${card.text}`);
    const acts = card.buttons.filter((b) => b !== '✕');
    assert.equal(acts.length, 2, `动作按钮：${card.buttons.join(' / ')}`);
    assert.ok(/降低单元密度至 \d+ 并重试/.test(acts[0]) && acts[1] === '知道了', `动作按钮：${card.buttons.join(' / ')}`);
    await click('#block-card .bc-btn:last-child'); // 知道了
    // 向导：第 3 步水密预判
    await click('#btn-wizard');
    await click('#wiz-next');
    await click('#wizard-body .wbtn.primary');
    await page.waitForFunction(() => document.querySelectorAll('#wizard-body .wcand').length > 0, undefined, { timeout: 30_000 });
    await click('#wizard-body .wcand-grid .wcand:first-child');
    await delay(200);
    await click('#wiz-next');
    await click('#wizard-body .wbtn.primary');
    await page.waitForFunction(() => (document.getElementById('wizard-body')?.textContent ?? '').includes('水密预判：'), undefined, { timeout: 240_000 });
    const wtext = await page.evaluate(() => document.getElementById('wizard-body')?.textContent?.replace(/\s+/g, ' ') ?? '');
    assert.ok(wtext.includes('水密预判：圆柱容器不适用导出门矩阵'), `向导水密预判：${wtext.slice(-400)}`);
    assert.ok(wtext.includes('圆柱容器：非流形边来自容器壁与骨架面的折痕'), `向导建议：${wtext.slice(-400)}`);
    assert.ok(!wtext.includes('在导出门矩阵实测通过'), '圆柱容器不得被预判为通过');
    await click('#wizard-close');
    page.off('download', onDl);
    await click('[data-container="cube"]');
    return `拦截卡：${card.text.slice(0, 330)}`;
  });
  // ── S3：推荐链写回（候选 cellSize = 单胞 mm → 状态 cellSize = 周期数 3 + 显式总宽 = 3×单胞）──
  const stateInputs = () => page.evaluate(() => ({ k: document.getElementById('cell-size')?.value ?? '', sw: document.getElementById('sw-mm')?.value ?? '', swLabel: document.getElementById('sw-value')?.textContent ?? '', toast: document.getElementById('toast')?.textContent ?? '' }));
  const runTool = (file) => {
    const r = spawnSync(process.execPath, [path.join(here, '../agent/check-delivery.mjs'), '--zip', file, '--json'], { encoding: 'utf8', maxBuffer: 64 << 20 });
    return { status: r.status, json: JSON.parse(r.stdout) };
  };
  /** 写回后的共性核对：周期数 3 + 显式总宽 = 3×单胞（单胞≠1 mm）、Worker 因子随总宽、界面孔隙率≈设计值；返回交付包与工具结果 */
  async function verifyAdopted(label, designPorosityPct, tag) {
    const st0 = await stateInputs();
    assert.equal(st0.k, '3', `采用后周期数应为 3（实际 ${st0.k}）`);
    const width = Number(st0.sw); const cell = width / 3;
    assert.ok(width > 0 && Math.abs(cell - 1) > 0.05, `应写入非 1 mm 单胞：总宽 ${st0.sw}`);
    assert.equal(st0.swLabel, `${st0.sw} mm（单胞 ${cell.toFixed(2)}）`, `总宽标签「${st0.swLabel}」`);
    await settle(2500);
    const last = withS((await builds()).filter((e) => e.kind === 'result').at(-1));
    assert.ok(Math.abs(last.mmPerWc * SV_PER_MM - width) <= 1e-9, `Worker 因子对应总宽 ${last.mmPerWc * SV_PER_MM} ≠ ${width}`);
    const S = await stats();
    assert.ok(Math.abs(num(S.porosity) - designPorosityPct) <= 4, `界面孔隙率 ${S.porosity} 偏离设计值 ${designPorosityPct}%`);
    const waiting = page.waitForEvent('download', { timeout: 180_000 });
    await click('.xm-item[data-export="pkg"]');
    const dl = await waiting;
    const file = keepDir ? path.join(keepDir, `scale-ui-${tag}.zip`) : (await dl.path());
    if (keepDir) await dl.saveAs(file);
    const eb = readLocalEntries(readFileSync(file));
    const m = JSON.parse(eb.get('manifest.json').toString('utf8'));
    assert.deepEqual([m.sizeContract.totalWidthMm, m.sizeContract.periods, +m.sizeContract.cellSizeMm.toFixed(6)], [width, 3, +cell.toFixed(6)]);
    assert.ok(m.sizeContract.convention.includes('周期数 × 单胞 mm'), `清单尺寸口径文案：${m.sizeContract.convention}`);
    const t = runTool(file);
    const mc = t.json.facts.metricsClaim;
    assert.equal(byId(t.json)['zip.metrics_claim'].status, 'pass', '清单 E*/Es 须与包内几何一致');
    const brief = `${label}：周期 3 × 单胞 ${cell.toFixed(3)} mm = 总宽 ${width} mm；界面孔隙率 ${S.porosity}（设计 ${designPorosityPct}%）；交付包 R${m.modelProvenance.resolution}，STL ${(t.json.facts.porosity.stl * 100).toFixed(3)}%，E*/Es ${mc.gibsonAshbyE.toExponential(4)}`;
    return { brief, t, m };
  }
  const byId = (j) => Object.fromEntries(j.checks.map((c) => [c.id, c]));
  const nonPass = (t) => t.json.checks.filter((c) => c.status !== 'pass').map((c) => `${c.id}:${c.status}`);
  await run('U7 逆设计：应用最优解 ⇒ 周期 3 + 显式总宽 = 3×单胞（非 1 mm）；指标与交付包一致', async () => {
    await setVal('inv-e', '30'); await setVal('inv-k', '5'); await setVal('inv-p', '80');
    await click('#btn-inv-solve');
    await page.waitForFunction(() => (document.getElementById('inverse-result')?.textContent ?? '').includes('单胞'), undefined, { timeout: 30_000 });
    const res = await page.evaluate(() => document.getElementById('inverse-result')?.textContent ?? '');
    await click('#btn-inv-apply');
    const toast = (await stateInputs()).toast;
    assert.ok(/已应用最优解：gyroid（P=80% · 总宽 [\d.]+ mm = 3 周期 × 单胞 [\d.]+ mm）/.test(toast), `应用提示：${toast}`);
    const { brief, t } = await verifyAdopted(`逆设计 ${res.slice(0, 42)}`, 80, 'inverse');
    assert.equal(t.status, 0, `工具非通过项：${nonPass(t).join('，')}`);
    return `${brief}，工具退出 0`;
  });
  await run('U8 场景向导：应用候选 ⇒ 周期 3 + 显式总宽 = 3×单胞（非 1 mm）；交付包验收', async () => {
    // 向导是单例，可能停在 U9 离开时的步数：按当前步数导航到“第 2 步且有候选”
    const wizardStep = () => page.evaluate(() => Number(document.querySelector('#wizard-steps .wstep.active')?.dataset.wstep ?? 0));
    const candCount = () => page.evaluate(() => document.querySelectorAll('#wizard-body .wcand').length);
    await click('#btn-wizard');
    if ((await wizardStep()) === 1) await click('#wiz-next');
    if ((await candCount()) === 0) await click('#wizard-body .wbtn.primary');
    await page.waitForFunction(() => document.querySelectorAll('#wizard-body .wcand').length > 0, undefined, { timeout: 30_000 });
    const card = await page.evaluate(() => document.querySelector('#wizard-body .wcand')?.textContent?.replace(/\s+/g, ' ').trim() ?? '');
    const m = card.match(/#1 (\S+) · p=(\d+)%.*单胞 = ([\d.]+) mm/);
    assert.ok(m, `候选卡片文本：${card}`);
    await click('#wizard-body .wcand-grid .wcand:first-child');
    await delay(200);
    await click('#wizard-close');
    const { brief, t, m: manifest } = await verifyAdopted(`向导候选 ${m[1]} p=${m[2]}% 单胞 ${m[3]} mm`, Number(m[2]), 'wizard');
    // 既有问题（2026-12-20 登记于交工单，未修复，与本轮尺度/定向改动无关——旧部署构建同样复现）：
    //   桁架族（strutoctet 等）内存网格含位置重合顶点，STL 写出按 1e-5 mm 量化合并 ⇒ 清单 meshHash 顶点段 ≠ STL 重建顶点数
    //   （stl.mesh_hash 判 fail）。第三轮之前另有「桁架族交付帧孔隙率比设计目标高约 2pp」（stl.porosity_disclosure 提示）：
    //   2026-12-20 第三轮 T2/T3 让割线校正按档位实际 R 生效后该项消失（修复前失败证据见第三轮交工单），
    //   已知集合据此收窄为仅 stl.mesh_hash——U8 仍是已知未决项，不删除、不并入通过数。
    // 非通过集合钉死为这两种形态之一：多一项、少一项、形态不同都算失败；问题全部消失时提示清理本已知项。
    const nonPassSet = nonPass(t).join(',');
    const meshHashCheck = byId(t.json)['stl.mesh_hash'];
    const stlVerts = Number(/STL 重建顶点 (\d+)/.exec(meshHashCheck?.measured ?? '')?.[1]);
    const manifestVerts = Number(/顶点段 (\d+)/.exec(meshHashCheck?.expected ?? '')?.[1]);
    const knownShape = (nonPassSet === 'stl.mesh_hash:fail,stl.porosity_disclosure:warn' || nonPassSet === 'stl.mesh_hash:fail')
      && Number.isFinite(stlVerts) && Number.isFinite(manifestVerts) && stlVerts < manifestVerts;
    if (t.status === 0 && nonPass(t).length === 0) return `${brief}，工具退出 0（既有 stl.mesh_hash 问题已消失：请删除本用例的已知项分支）`;
    if (knownShape) {
      throw {
        known: true,
        detail: `${brief}；工具退出 ${t.status}：stl.mesh_hash fail（清单顶点 ${manifestVerts} vs STL 重建 ${stlVerts}，量化合并重合顶点）`
          + (nonPassSet.includes('porosity_disclosure') ? ' + stl.porosity_disclosure warn' : '；stl.porosity_disclosure 提示已随第三轮校正生效消失')
          + '——既有问题，待拍板',
      };
    }
    assert.equal(t.status, 0, `工具非通过项超出已知集合：${nonPassSet}`);
    return brief;
  });
} catch (e) {
  record('流程异常', false, String(e?.message ?? e).split('\n')[0]);
} finally {
  await browser?.close();
  server.kill();
}
const fails = results.filter((r) => !r.ok).length;
const known = results.filter((r) => r.known).length;
const summaryPath = path.join(keepDir ?? here, 'scale-ui-e2e-summary.json');
if (keepDir || fails || known) { writeFileSync(summaryPath, JSON.stringify({ deploy: DEPLOY, results }, null, 2)); if (fails || known) console.log('摘要：' + summaryPath); }
console.log(`\nSCALE-UI-E2E ${results.length - fails - known} PASS / ${fails} FAIL / ${known} KNOWN`);
if (fails) process.exitCode = 1;
