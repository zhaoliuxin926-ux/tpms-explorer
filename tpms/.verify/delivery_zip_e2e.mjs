// node tpms/.verify/delivery_zip_e2e.mjs
// 真实浏览器下载 Web 交付包（tpms-delivery/1.0）→ 交给 check-delivery.mjs --zip（W3 集成测试）。
// 与 delivery_consistency_check.mjs 并列、互不替代：那边保留“独立读包 + 哈希期间改孔隙率取消下载”的回归，
// 这边只验证“真实下载的包 → 新工具”的链路；合成 ZIP 的结构用例在 check_delivery_test.mjs（S6）。
//   A 默认包（总宽 = 周期数）   → 工具退出 0
//   B 显式总宽 10 mm / 4 周期   → 几何按 10 mm 判定通过；清单物理指标被 zip.metrics_claim 拒绝（退出 3）
//                                【已知平台缺陷钉】UI 显式总宽≠周期数时，物理指标按失真的网格孔隙率计算
//                                （main.ts 用 res.porosityEstimate 算 computePhysicsMetrics）。平台修复后本例会失败，
//                                届时把 B 的期望改为“退出 0”。
//   C 由 A、B 两个真实包派生的矛盾包（换入另一版 design.json，CRC 与清单摘要同步更新；非浏览器产出）
//                                → zip.design_vs_manifest 拒绝（退出 3）
// 圆柱容器不在本测试范围：平台浏览器端对圆柱容器的水密审计不过、导出被交付门拦截，拿不到真包。
// 依赖：tpms/.verify/node_modules/playwright 与本机 Chrome（TPMS_CHROME_PATH 或默认安装路径 / channel）。
// 缺浏览器或 Playwright → 退出 2（阻塞，不得记为通过）。
// 留证：TPMS_ZIP_E2E_KEEP=<目录> 时保存下载的包、派生样本、工具 JSON 输出与 summary.json。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildStoredZip, readLocalEntries } from './stored_zip_fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.resolve(here, '../agent/check-delivery.mjs');
const keepDir = process.env.TPMS_ZIP_E2E_KEEP ? path.resolve(process.env.TPMS_ZIP_E2E_KEEP) : null;
const work = keepDir ?? mkdtempSync(path.join(tmpdir(), 'tpms-zip-e2e-'));
if (keepDir) mkdirSync(keepDir, { recursive: true });
const cleanup = () => { if (!keepDir) rmSync(work, { recursive: true, force: true }); };

let chromium;
try { ({ chromium } = await import('playwright')); }
catch (e) { console.error('BLOCKED 无法加载 playwright（tpms/.verify/node_modules）：' + e.message.split('\n')[0]); cleanup(); process.exit(2); }

const reservation = createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const base = 'http://127.0.0.1:' + port;
const server = spawn(process.execPath, [path.join(here, 'static-server.mjs'), String(port), path.join(here, '../../docs/platform')], { stdio: 'ignore', windowsHide: true });
const chrome = process.env.TPMS_CHROME_PATH || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined);
const launchArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
let browser;
try { browser = await chromium.launch({ ...(chrome ? { executablePath: chrome } : { channel: 'chrome' }), args: launchArgs }); }
catch (e) { server.kill(); cleanup(); console.error('BLOCKED 无法启动 Chrome：' + String(e.message).split('\n')[0]); process.exit(2); }

const summary = { startedAt: new Date().toISOString(), node: process.version, os: process.platform, browser: null, export: null, packages: {}, results: [] };
const sha16 = (b) => createHash('sha256').update(b).digest('hex').slice(0, 16);
const byId = (j) => Object.fromEntries(j.checks.map((c) => [c.id, c]));
const failedIds = (j) => j.checks.filter((c) => c.status === 'fail').map((c) => c.id);
const runTool = (file, tag) => {
  const r = spawnSync(process.execPath, [TOOL, '--zip', file, '--json'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.error) throw r.error;
  const json = JSON.parse(r.stdout);
  if (keepDir) writeFileSync(path.join(work, `${tag}.check.json`), JSON.stringify(json, null, 2));
  summary.packages[tag] = { file, bytes: statSync(file).size, sha256_16: json.input?.sha256_16, exitCode: json.exitCode, verdict: json.verdict, counts: json.counts, failed: failedIds(json), elapsedMs: json.elapsedMs };
  return { status: r.status, json };
};
const record = (name, ok, detail) => { summary.results.push({ name, ok, detail: detail ?? null }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); };
async function run(name, fn) {
  try { record(name, true, await fn()); }
  catch (e) { record(name + ' — ' + String(e?.message ?? e).split('\n')[0], false); }
}
const statsOf = (page) => page.evaluate(() => ['stat-tris', 'stat-verts', 'stat-porosity'].map((id) => document.getElementById(id)?.textContent ?? '').join('|'));
/** 等界面重建静默：读数相对 before 发生变化，且之后 2.5 s 内不再变。
 *  导出路径会按点击时的状态自行做高清重建并据此写清单，这里等待只为避免在途的界面重建在清单生成期间改写指标。 */
async function waitRebuildSettled(page, before, timeout = 120_000) {
  const t0 = Date.now();
  let last = null, changedAt = 0;
  for (;;) {
    const s = await statsOf(page);
    const now = Date.now();
    if (s !== last) { last = s; changedAt = now; }
    if (last !== before && now - changedAt >= 2500) return last;
    if (now - t0 > timeout) throw new Error(`界面重建未在 ${timeout} ms 内静默（基线 ${before}，当前 ${last}）`);
    await delay(500);
  }
}
const setControl = (page, id, value) => page.evaluate(([id, value]) => {
  const el = document.querySelector('#' + id);
  el.value = String(value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}, [id, value]);

let page;
try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (server.exitCode !== null) throw Error('测试静态服务器已退出');
    try { if ((await fetch(base)).ok) { ready = true; break; } } catch { /* 启动中 */ }
    await delay(100);
  }
  assert.ok(ready, '测试服务器未就绪');
  page = await browser.newPage({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Number((document.querySelector('#stat-tris')?.textContent || '').replace(/[^\d.]/g, '')) > 0, undefined, { timeout: 60_000 });
  summary.browser = { version: browser.version(), userAgent: await page.evaluate(() => navigator.userAgent), executable: chrome ?? 'channel: chrome', args: launchArgs };
  summary.export = { entry: '.xm-item[data-export="pkg"]（交付包）', viewport: '1280x800', page: base + '/', deploy: 'docs/platform 现有导出物（本轮未重建）' };
  const downloadPkg = async (tag) => {
    const waiting = page.waitForEvent('download', { timeout: 180_000 });
    await page.locator('.xm-item[data-export="pkg"]').evaluate((el) => el.click());
    const dl = await waiting;
    const file = path.join(work, `${tag}.zip`);
    await dl.saveAs(file);
    return { file, suggested: dl.suggestedFilename() };
  };

  // ── A：默认包 ──
  const A = await downloadPkg('A-default');
  const ea = readLocalEntries(readFileSync(A.file));
  await run('A1 真实下载的默认包：测试侧独立核对（3 成员、清单字节数与 sha256_16 相符）', () => {
    assert.equal(ea.size, 3);
    const m = JSON.parse(ea.get('manifest.json').toString('utf8'));
    assert.equal(m.format, 'tpms-delivery/1.0');
    for (const f of m.files) { const b = ea.get(f.name); assert.ok(b, `缺成员 ${f.name}`); assert.equal(b.length, f.bytes); assert.equal(sha16(b), f.sha256_16); }
    return `${A.suggested}，${statSync(A.file).size} 字节，${m.platform}`;
  });
  let manifestA = null;
  await run('A2 默认包交给工具：退出 0，全部检查 pass', () => {
    const a = runTool(A.file, 'A-default');
    assert.equal(a.json.exitCode, 0, JSON.stringify(a.json.checks.filter((c) => c.status !== 'pass').map((c) => [c.id, c.reason])));
    assert.equal(a.status, 0);
    assert.ok(a.json.checks.every((c) => c.status === 'pass'), `存在非 pass 项：${a.json.checks.filter((c) => c.status !== 'pass').map((c) => c.id).join(',')}`);
    manifestA = JSON.parse(ea.get('manifest.json').toString('utf8'));
    const d = a.json.facts.design;
    assert.equal(d.explicitWidth, null, '默认包不应带显式总宽');
    assert.equal(d.sizeMm, d.periods, '默认口径应为 1 周期 = 1 mm');
    return `${d.periods} 周期 × ${d.cellSizeMm} mm，STL 孔隙率 ${(a.json.facts.porosity.stl * 100).toFixed(3)}%，E*/Es 隐含孔隙率与实测差 ${a.json.facts.metricsClaim.devPp.toFixed(4)} pp`;
  });

  // ── B：显式总宽 10 mm / 4 周期 ──
  let B = null;
  await run('B0 界面设置周期 4、显式总宽 10 mm，等界面重建静默后下载', async () => {
    // 基线须在改参前取：A 的导出会把高清网格应用到界面，改掉统计读数
    const before = await statsOf(page);
    await setControl(page, 'cell-size', '4');
    await setControl(page, 'sw-mm', '10');
    await waitRebuildSettled(page, before);
    const ui = await page.evaluate(() => ({ cell: document.querySelector('#cell-size')?.value, width: document.querySelector('#sw-mm')?.value, stats: ['stat-tris', 'stat-verts', 'stat-porosity', 'stat-young'].map((id) => document.getElementById(id)?.textContent ?? '').join(' / ') }));
    assert.equal(ui.width, '10'); assert.equal(ui.cell, '4');
    summary.uiAfterExplicitWidth = ui.stats;
    B = await downloadPkg('B-explicit10mm-k4');
    return `界面读数（三角 / 顶点 / 孔隙率 / E）${ui.stats}`;
  });
  await run('B1 显式总宽≠周期数：几何按清单总宽 10 mm 判定通过（未按 4 周期推断）；清单 E*/Es 被 zip.metrics_claim 拒绝，退出 3', () => {
    assert.ok(B, 'B 包未下载');
    const b = runTool(B.file, 'B-explicit10mm-k4');
    assert.deepEqual(failedIds(b.json), ['zip.metrics_claim']);
    assert.equal(b.status, 3);
    const d = b.json.facts.design;
    assert.deepEqual([d.periods, d.explicitWidth, d.sizeMm, d.cellSizeMm], [4, 10, 10, 2.5]);
    assert.equal(byId(b.json)['stl.size'].status, 'pass');
    assert.ok(b.json.facts.stl.spans.every((s) => Math.abs(s - 10) <= 0.2), `跨度 ${b.json.facts.stl.spans}`);
    const mc = b.json.facts.metricsClaim;
    assert.ok(mc.impliedPorosity > 0.95 && Math.abs(mc.stlPorosity - 0.75) < 0.02, `缺陷签名不符（隐含 ${mc.impliedPorosity} / 实测 ${mc.stlPorosity}）：可能下载早于重建完成`);
    return `跨度 ${b.json.facts.stl.spans.map((s) => s.toFixed(4)).join('/')} mm；清单 E*/Es=${mc.gibsonAshbyE.toExponential(3)} 隐含孔隙率 ${(mc.impliedPorosity * 100).toFixed(3)}% vs STL 实测 ${(mc.stlPorosity * 100).toFixed(3)}%`;
  });

  // ── C：由两个真实包派生的矛盾包（非浏览器产出）──
  await run('C1 真实包派生：换入另一版 design.json（CRC 有效、清单摘要同步）→ zip.crc/zip.manifest pass，zip.design_vs_manifest 拒绝，退出 3', () => {
    assert.ok(B && manifestA, '需要 A、B 两个真实包');
    const eb = readLocalEntries(readFileSync(B.file));
    const designB = Buffer.from(eb.get('design.json'));
    const manifestC = JSON.parse(JSON.stringify(manifestA));
    manifestC.files = manifestA.files.map((f) => (f.name === 'design.json' ? { name: f.name, bytes: designB.length, sha256_16: sha16(designB) } : f));
    const stlName = manifestA.files.find((f) => f.name.endsWith('.stl')).name;
    const file = path.join(work, 'C-derived-design-swap.zip');
    writeFileSync(file, buildStoredZip([{ name: 'design.json', data: designB }, { name: stlName, data: Buffer.from(ea.get(stlName)) }, { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifestC)) }]));
    const c = runTool(file, 'C-derived-design-swap');
    assert.deepEqual(failedIds(c.json), ['zip.design_vs_manifest']);
    assert.equal(c.status, 3);
    assert.equal(byId(c.json)['zip.crc'].status, 'pass');
    assert.equal(byId(c.json)['zip.manifest'].status, 'pass');
    return byId(c.json)['zip.design_vs_manifest'].measured;
  });
} catch (e) {
  record('流程异常 — ' + String(e?.message ?? e).split('\n')[0], false);
} finally {
  await browser.close();
  server.kill();
}
const fails = summary.results.filter((r) => !r.ok).length;
summary.finishedAt = new Date().toISOString();
if (keepDir || fails) { writeFileSync(path.join(work, 'summary.json'), JSON.stringify(summary, null, 2)); console.log((fails ? '失败样本保留在：' : '留证目录：') + work); }
else cleanup();
console.log(`\nDELIVERY-ZIP-E2E ${summary.results.length - fails} PASS / ${fails} FAIL`);
if (fails) process.exitCode = 1;
