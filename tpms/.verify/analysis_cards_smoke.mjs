// node tpms/.verify/analysis_cards_smoke.mjs
// 7 张分析卡运行期冒烟（2026-12-24 收编常驻；源 = P5 受控抽出 analysis-cards-controller.ts 时用的一次性 A/B 探针）。
//
// 背景：P5 把 7 张卡的绑定与处理逻辑从 main.ts 搬进 controllers/analysis-cards-controller.ts。其中一次落点错误——宿主注入
// 语句被插进对象字面量的方法体内——tsc 合法、逐字符对拍也查不出，只有把卡真实点一遍才暴露（旧部署物正常，新构建点卡即抛
// 「Cannot read properties of undefined (reading 'loadExperimentalFit')」）。本门 = 在部署产物上把 7 张卡各走一遍真实用户路径，
// 断言关键输出区出读数（不是失败文案 / undefined / 空串）或画布由空白变为有图，且全程零 pageerror / console.error。
//
//   C0 部署物加载 + 首建终态 settled（静默 2 s 复查）
//   C1 CAE 仿真工作台：命令文本三段齐全、文件名自洽 + 参数映射说明（#sb-cmd-mesh / #sb-cmd-solve / #sb-cmd-extract / #simbench-param）
//   C2 试验拟合：载入内置 T4 p60 样本 → #expfit-result 出 E* / Rp0.2 读数（C2a）；#expfit-curve 由空白变为有图（C2b）
//   C3 声子能带：#btn-phonon → #phonon-result 出零模态读数（C3a）；#phonon-canvas 由空白变为有图（C3b）
//   C4 组织长入：#btn-tissue → #tissue-result 出统计读数（C4a）；#tissue-canvas 由空白变为有图（C4b）；
//      拖时间轴到中段 → 读数换到更早的天（C4c，host.getMaterial / host.requestRender 路径）
//   C5 制造几何检查：#btn-mfg → #mfg-result 出最小壁厚 / 孔喉 / 封闭孔腔读数
//   C6 Pareto 前沿：#btn-pareto-gen → #pareto-note「扫描完成」（C6a）；#pareto-canvas 图像较触前改变（C6b）
//   C7 族画廊：#btn-gallery-gen → #gallery-note「画廊完成 N/N」且 #gallery-grid 有 N 张缩略图（每张带 PNG data URL）
//   Z  全程 0 pageerror / 0 console.error
//
// 调度：只挂 .github/workflows/ci.yml 的 `linux-delivery-e2e` 作业（与其余 Linux 专项同序），不进 run_ci_suite 的 50 门 SCHEDULE。
// 依赖：部署物（默认 docs/platform；TPMS_E2E_DEPLOY=<目录> 指定隔离构建）+ tpms/.verify/node_modules/playwright + Chrome
//（TPMS_CHROME_PATH 覆盖；非 Windows 走 channel: 'chrome'）。缺浏览器或 Playwright → 退出 2（阻塞，不得记为通过）。
// 慢机可调：TPMS_CARDS_TIMEOUT_SCALE=<倍数> 等比放大全部等待预算（默认 1；宿舍机实测全程约 200 s，画廊一卡约占一半）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEPLOY = process.env.TPMS_E2E_DEPLOY ? path.resolve(process.env.TPMS_E2E_DEPLOY) : path.join(here, '../../docs/platform');
const SCALE = Math.max(0.1, Number(process.env.TPMS_CARDS_TIMEOUT_SCALE) || 1);
const T = (sec) => Math.round(sec * 1000 * SCALE);   // 等待预算：秒 → 毫秒，随 SCALE 放大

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
// 与同作业其余 E2E 同款：一条断言一条记录；单条异常折成失败记录，不中断后面的卡
function record(name, ok, detail) { results.push({ name, ok, detail: detail ?? null }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); }
async function run(name, fn) {
  try { record(name, true, await fn()); }
  catch (e) { record(name, false, String(e?.message ?? e).split('\n').slice(0, 3).join(' ')); }
}
const t0 = Date.now();
const mark = (m) => console.log(`[cards] +${((Date.now() - t0) / 1000).toFixed(0)}s ${m}`);

const errors = [];
const CANVASES = ['#expfit-curve', '#phonon-canvas', '#tissue-canvas', '#pareto-canvas'];
const BAD = /失败|Error|undefined|NaN|Infinity/;   // 结果区出现即判为失败文案——正常读数里不应有

let page;
try {
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(T(60));
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e.message).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text().slice(0, 300)); });
  const text = (sel) => page.evaluate((s) => (document.querySelector(s)?.textContent ?? '').replace(/\s+/g, ' ').trim(), sel);
  const click = (sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) throw new Error('缺少元素 ' + s); el.click(); }, sel);
  /** 结果区是否已显示（四张卡的结果区初始 display:none，出读数时由控制器置 block） */
  const isShown = (sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) throw new Error('缺少元素 ' + s); return el.style.display !== 'none'; }, sel);
  /** 画布取证：与同尺寸全新画布的 PNG 是否相同（blank）+ 图像签名 + 2D 上下文的颜色数 / 不透明像素数 */
  const ink = (sel) => page.evaluate((s) => {
    const c = document.querySelector(s);
    if (!(c instanceof HTMLCanvasElement)) return { state: 'missing', sig: '' };
    if (c.width === 0 || c.height === 0) return { state: 'zero-size', sig: '' };
    const fresh = document.createElement('canvas'); fresh.width = c.width; fresh.height = c.height;
    const url = c.toDataURL('image/png');
    let x = 2166136261;
    for (let i = 0; i < url.length; i++) { x ^= url.charCodeAt(i); x = Math.imul(x, 16777619); }
    const g = c.getContext('2d');
    let colors = -1, opaque = -1;
    if (g) {
      const d = g.getImageData(0, 0, c.width, c.height).data;
      const set = new Set(); let op = 0;
      for (let i = 0; i < d.length; i += 4) { if (d[i + 3] !== 0) { op++; if (set.size < 16) set.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]); } }
      colors = set.size; opaque = op;
    }
    return { state: fresh.toDataURL('image/png') === url ? 'blank' : 'drawn', sig: (x >>> 0).toString(16), w: c.width, h: c.height, colors, opaque };
  }, sel);
  /** 画布断言：非空白、图像较触前改变、且不止一种颜色（防「只有背景」）；返回取证摘要 */
  const assertInk = async (sel, before) => {
    const k = await ink(sel);
    assert.equal(k.state, 'drawn', sel + ' 空白或缺失（' + k.state + '）');
    assert.notEqual(k.sig, before.sig, sel + ' 图像与触发前相同（未重绘）');
    assert.ok(k.colors < 0 || k.colors >= 3, sel + ' 颜色数 ' + k.colors + '（< 3，疑似只有背景）');
    return k.w + 'x' + k.h + ' · 颜色 ' + k.colors + ' · 不透明像素 ' + k.opaque;
  };
  /** 等元素文本离开 before 且不再是进行中文案（体素化中… / 画廊生成中 i/N（…）… 等）；返回是否等到 */
  const waitText = async (sel, before, budgetMs) => {
    try {
      await page.waitForFunction(([s, b]) => {
        const t = (document.querySelector(s)?.textContent ?? '').replace(/\s+/g, ' ').trim();
        return t.length > 0 && t !== b && !/(进行中|计算中|生成中|体素化中|\.\.\.|…)$/.test(t);
      }, [sel, before], { timeout: budgetMs, polling: 1000 });
      return true;
    } catch { return false; }
  };

  const before = {};   // 各结果区 / 画布的触前状态
  for (const sel of [...CANVASES, '#expfit-result', '#phonon-result', '#tissue-result', '#mfg-result', '#pareto-note', '#gallery-note']) before[sel] = { text: '', ink: null };

  await run('C0 部署物加载 + 首建终态 settled（#stat-toggle[data-build-state]，静默 2 s 复查）', async () => {
    await page.goto(base + '/?container=cube&type=gyroid&cellSize=2', { waitUntil: 'domcontentloaded', timeout: T(60) });
    await page.waitForFunction(() => document.getElementById('stat-tris')?.textContent?.includes('k'), undefined, { timeout: T(240), polling: 2000 });
    // settled 后静默复查：高清升档重建会再进 busy，只有复查仍 settled 才算终态
    let settled = false;
    for (let i = 0; i < 20 && !settled; i++) {
      await page.waitForFunction(() => document.querySelector('#stat-toggle')?.getAttribute('data-build-state') === 'settled', undefined, { timeout: T(300), polling: 2000 });
      await delay(2000);
      settled = await page.evaluate(() => document.querySelector('#stat-toggle')?.getAttribute('data-build-state') === 'settled');
    }
    assert.ok(settled, '首建未在静默复查后保持 settled');
    await page.evaluate(() => { const ob = document.getElementById('ob-card'); if (ob?.classList.contains('show')) document.getElementById('ob-skip')?.click(); });
    const info = await page.evaluate(() => ({
      tris: document.getElementById('stat-tris')?.textContent?.trim() ?? '',
      chunk: [...document.scripts].map((s) => s.src.split('/').pop()).find((s) => /^index-.*\.js$/.test(s)) ?? '',
    }));
    assert.ok(info.chunk, '未找到主包 index-*.js');
    for (const sel of CANVASES) before[sel].ink = await ink(sel);
    for (const sel of ['#expfit-result', '#phonon-result', '#tissue-result', '#mfg-result', '#pareto-note', '#gallery-note']) before[sel].text = await text(sel);
    mark('首建 ' + info.tris + ' / ' + info.chunk);
    return '主包 ' + info.chunk + ' · 三角 ' + info.tris;
  });

  await run('C1 CAE 仿真工作台：命令文本三段齐全、文件名自洽 + 参数映射说明', async () => {
    const mesh = await text('#sb-cmd-mesh'), solve = await text('#sb-cmd-solve'), extract = await text('#sb-cmd-extract'), param = await text('#simbench-param');
    const mk = /^python sim\/p0_generate\.py --k (\d+) --R (\d+) --por (\d+\.\d{2}) --out sim\/out\/(sim_gyroid_k(\d+)_p(\d+))\.stl python sim\/p1_mesh\.py sim\/out\/\4\.stl --lmax [\d.]+$/.exec(mesh);
    assert.ok(mk, 'mesh 命令格式不符：' + mesh.slice(0, 90));
    const stem = mk[4];
    assert.equal(Number(mk[1]), Number(mk[5]), '--k 与文件名 k 不一致');
    assert.equal(Math.round(Number(mk[3]) * 100), Number(mk[6]), '--por 与文件名 p 不一致');
    assert.ok(solve.startsWith('python sim/p2_static_setup.py sim/out/' + stem + '.inp abaqus job=' + stem + '_static input=sim/out/' + stem + '_static.inp cpus='), 'solve 命令与 mesh 的文件名不自洽：' + solve.slice(0, 90));
    assert.ok(extract.startsWith('abaqus python sim/p2_extract_csv.py --odb ' + stem + '_static.odb --h ') && extract.endsWith(' --out sim/out/' + stem + '.csv'), 'extract 命令与文件名不自洽：' + extract.slice(0, 90));
    const pm = /porosity (\d+)% → --por [\d.]+（体积分数小数） 单元密度 (\d+)（=periods）→ --k (\d+)（1:1）/.exec(param);
    assert.ok(pm, '参数映射说明缺失：' + param.slice(0, 60));
    assert.equal(Number(pm[1]), Number(mk[6]), '说明的孔隙率与命令不一致');
    assert.equal(Number(pm[2]), Number(mk[1]), '说明的单元密度与命令不一致');
    assert.equal(Number(pm[3]), Number(mk[1]), '说明的 --k 与命令不一致');
    return stem + '（--k ' + mk[1] + ' --R ' + mk[2] + ' --por ' + mk[3] + '）';
  });

  await run('C2a 试验拟合：载入 T4 p60 样本 → #expfit-result 出 E* / Rp0.2 读数', async () => {
    await click('#sect-expfit [data-t4-demo="p60"]');
    assert.ok(await waitText('#expfit-result', before['#expfit-result'].text, T(180)), '结果区未在预算内出读数');
    const t = await text('#expfit-result');
    assert.match(t, /E\*=\d+(\.\d+)? MPa · Rp0\.2=\d+\.\d+ MPa · σpl=\d+\.\d+ MPa/);
    assert.doesNotMatch(t, BAD);
    assert.ok(await isShown('#expfit-result'), '结果区仍 display:none');
    mark('试验拟合');
    return t.replace(/^.*?(E\*=)/, '$1').slice(0, 72);
  });
  await run('C2b 试验拟合：#expfit-curve 由空白变为有图', async () => {
    const d = await assertInk('#expfit-curve', before['#expfit-curve'].ink);
    assert.equal(before['#expfit-curve'].ink.state, 'blank', '触发前画布已有图（基线不成立）');
    return d;
  });

  await run('C3a 声子能带：#btn-phonon → #phonon-result 出零模态读数', async () => {
    await click('#btn-phonon');
    assert.ok(await waitText('#phonon-result', before['#phonon-result'].text, T(240)), '结果区未在预算内出读数');
    const t = await text('#phonon-result');
    assert.match(t, /^零模态 \d+（平动声学）· 声速比 -?\d+\.\d{3} · ρ̄=\d+\.\d{2} · /);
    assert.doesNotMatch(t, BAD);
    assert.ok(await isShown('#phonon-result'), '结果区仍 display:none');
    mark('声子能带');
    return t.replace(/\d+ms$/, '<ms>');
  });
  await run('C3b 声子能带：#phonon-canvas 由空白变为有图', async () => {
    const d = await assertInk('#phonon-canvas', before['#phonon-canvas'].ink);
    assert.equal(before['#phonon-canvas'].ink.state, 'blank', '触发前画布已有图（基线不成立）');
    return d;
  });

  let tissueFinalDay = NaN;
  await run('C4a 组织长入：#btn-tissue → #tissue-result 出统计读数', async () => {
    await click('#btn-tissue');
    assert.ok(await waitText('#tissue-result', before['#tissue-result'].text, T(240)), '结果区未在预算内出读数');
    const t = await text('#tissue-result');
    const m = /^第 (\d+) 天：平均氧 \d+\.\d{3} · 存活率 \d+\.\d% · 低氧区 \d+\.\d% · 矿化 \d+\.\d%$/.exec(t);
    assert.ok(m, '读数格式不符：' + t.slice(0, 80));
    assert.doesNotMatch(t, BAD);
    assert.ok(await isShown('#tissue-result'), '结果区仍 display:none');
    tissueFinalDay = Number(m[1]);
    mark('组织长入');
    return t;
  });
  await run('C4b 组织长入：#tissue-canvas 由空白变为有图', async () => {
    const d = await assertInk('#tissue-canvas', before['#tissue-canvas'].ink);
    assert.equal(before['#tissue-canvas'].ink.state, 'blank', '触发前画布已有图（基线不成立）');
    return d;
  });
  await run('C4c 组织长入：拖时间轴到中段 → 读数换到更早的天', async () => {
    const tl = await page.evaluate(() => {
      const slider = document.getElementById('tissue-day');
      if (!(slider instanceof HTMLInputElement)) return null;
      const max = Number(slider.max);
      slider.value = String(Math.floor(max / 2));
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      return { max, label: document.getElementById('tissue-day-value')?.textContent ?? '', text: document.getElementById('tissue-result')?.textContent ?? '' };
    });
    assert.ok(tl && Number.isFinite(tl.max) && tl.max >= 2, '时间轴滑块未随模拟启用');
    const d = /^第 (\d+) 天：/.exec(tl.text);
    assert.ok(d, '拖动后读数格式不符：' + tl.text.slice(0, 60));
    const lm = /^(\d+) 天$/.exec(tl.label);
    assert.ok(lm, '时间轴标签格式不符：' + tl.label);
    assert.equal(Number(lm[1]), Number(d[1]), '时间轴标签与读数天数不一致');
    assert.ok(Number(d[1]) < tissueFinalDay, '拖到中段仍是第 ' + d[1] + ' 天（终态第 ' + tissueFinalDay + ' 天）');
    return '滑块 0~' + tl.max + ' → 中段 = 第 ' + d[1] + ' 天（终态第 ' + tissueFinalDay + ' 天）';
  });

  await run('C5 制造几何检查：#btn-mfg → #mfg-result 出壁厚 / 孔喉 / 封闭孔腔读数', async () => {
    await click('#btn-mfg');
    assert.ok(await waitText('#mfg-result', before['#mfg-result'].text, T(300)), '结果区未在预算内出读数');
    const t = await text('#mfg-result');
    assert.match(t, /^最小壁厚（medial 旋转不变）：\d+\.\d{3} mm（轴向 x\/y\/z：[\d.]+ \/ [\d.]+ \/ [\d.]+，上界口径） 主域孔喉：medial \d+\.\d{3} mm · 轴向 [\d.—]+ mm 封闭孔腔：\d+ 个域 · 占孔隙 \d+\.\d{2}% 孔隙连通：主域占 \d+\.\d+%/);
    assert.doesNotMatch(t, BAD);
    assert.ok(await isShown('#mfg-result'), '结果区仍 display:none');
    mark('制造几何检查');
    return t.slice(0, 64);
  });

  await run('C6a Pareto 前沿：#btn-pareto-gen → #pareto-note「扫描完成」', async () => {
    await click('#btn-pareto-gen');
    assert.ok(await waitText('#pareto-note', before['#pareto-note'].text, T(360)), '说明区未在预算内更新');
    const t = await text('#pareto-note');
    const m = /^扫描完成：(\d+) 设计点 → 非支配前沿 (\d+) 点/.exec(t);
    assert.ok(m, '说明格式不符：' + t.slice(0, 60));
    assert.ok(Number(m[1]) > 0 && Number(m[2]) > 0 && Number(m[2]) <= Number(m[1]), '设计点 / 前沿点数异常：' + m[1] + ' / ' + m[2]);
    mark('Pareto 前沿');
    return t.slice(0, 34);
  });
  await run('C6b Pareto 前沿：#pareto-canvas 图像较触发前改变', async () => assertInk('#pareto-canvas', before['#pareto-canvas'].ink));

  await run('C7 族画廊：#btn-gallery-gen → 「画廊完成 N/N」且 N 张缩略图各带 PNG', async () => {
    await click('#btn-gallery-gen');
    assert.ok(await waitText('#gallery-note', before['#gallery-note'].text, T(480)), '说明区未在预算内更新为完成态');
    const t = await text('#gallery-note');
    const m = /^画廊完成：(\d+)\/(\d+) 族渲染成功/.exec(t);
    assert.ok(m, '说明格式不符：' + t.slice(0, 60));
    assert.equal(m[1], m[2], '有族渲染 / 构建失败');
    const tiles = await page.evaluate(() => [...(document.getElementById('gallery-grid')?.children ?? [])].map((c) => {
      const img = c.querySelector('img');
      return { png: img instanceof HTMLImageElement && /^data:image\/png;base64,/.test(img.src), text: (c.textContent || '').trim() };
    }));
    assert.equal(tiles.length, Number(m[2]), '缩略图数与完成数不一致');
    assert.ok(tiles.length > 0 && tiles.every((x) => x.png), '存在不带 PNG 的缩略图');
    mark('族画廊 ' + tiles.length + ' 张');
    return tiles.length + ' 张（' + tiles.slice(0, 3).map((x) => x.text).join(' / ') + ' …）';
  });

  await run('Z 全程 0 pageerror / 0 console.error', () => {
    assert.equal(errors.length, 0, errors.slice(0, 3).join(' | ').slice(0, 400));
    return '耗时 ' + ((Date.now() - t0) / 1000).toFixed(0) + ' s';
  });
} catch (e) {
  record('流程异常', false, String(e?.message ?? e).split('\n')[0]);
} finally {
  await browser?.close();
  server.kill();
}

const fails = results.filter((r) => !r.ok).length;
console.log(`\nRESULT: ${results.length - fails} PASS / ${fails} FAIL  (ANALYSIS CARDS SMOKE)`);
if (results.length < 14) { console.error(`GUARD FAIL: 断言执行数 ${results.length} < 基线 14（C0–C7 分析卡 + Z 零错误，2026-12-24）`); process.exitCode = 1; }
if (fails) process.exitCode = 1;
