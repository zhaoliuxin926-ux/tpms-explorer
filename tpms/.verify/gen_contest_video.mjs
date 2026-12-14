/**
 * gen_contest_video.mjs —— TPMS Explorer v1.6 参赛版 16:9 演示视频 · 录屏主脚本
 *
 * 6 幕编排 · 约 2分30秒 · 1600×900 · 30fps
 * 产出：sim/out/contest_video/
 *   raw.webm                —— Playwright 原始录屏
 *   scene_times.json        —— 各幕精确时间戳（秒）
 *   shot_1_tour.png         —— 幕 1 高清图
 *   shot_2_compare.png      —— 幕 3 高清图
 *   shot_3_t4_fit.png       —— 幕 4 高清图
 *   shot_4_report.png       —— 幕 5 高清图
 *
 * 配套合成脚本：compose_contest_video.mjs（edge-tts + FFmpeg）
 * 运行：node tpms/.verify/gen_contest_video.mjs
 */

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const OUT = path.resolve(REPO, 'sim/out/contest_video');
mkdirSync(OUT, { recursive: true });

const PORT = 8132;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FFMPEG = 'D:/Program Files (x86)/ACLOS/Cross/recorder-release/ffmpeg.exe';

// ── 1. 启动静态服务 ──────────────────────────────────────────────
console.log('[1/7] 启动静态服务 127.0.0.1:' + PORT);
const server = spawn(process.execPath, [
  path.join(HERE, 'static-server.mjs'),
  String(PORT),
  path.join(REPO, 'docs/platform'),
], { detached: true, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1200));

// ── 2. 启动浏览器 ────────────────────────────────────────────────
console.log('[2/7] 启动 Playwright Chromium（SwiftShader · 1600×900）');
const browser = await chromium.launch({
  channel: 'chrome',
  executablePath: CHROME,
  headless: true,
  args: [
    '--use-gl=swiftshader',
    '--enable-webgl',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu-compositing',
  ],
});
const ctx = await browser.newContext({
  viewport: { width: 1600, height: 900 },
  deviceScaleFactor: 1,
  recordVideo: { dir: OUT, size: { width: 1600, height: 900 } },
});
const page = await ctx.newPage();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const marks = [];
const sceneTimes = {};
const mark = (name) => {
  const now = Date.now();
  if (marks.length === 0) marks.push({ name, t: now });
  else {
    const last = marks[marks.length - 1];
    sceneTimes[name] = +((now - marks[0].t) / 1000).toFixed(2);
    marks.push({ name, t: now });
  }
  console.log(`  ⏱  ${name.padEnd(22)} @ ${sceneTimes[name]?.toFixed(2) ?? '---'}s`);
};

let videoPath = null;
try {
  // ── 3. 打开页面（带 ?tour=1 触发自动导览）────────────────────
  console.log('[3/7] 打开 http://localhost:' + PORT + '/?tour=1');
  await page.goto(`http://localhost:${PORT}/?tour=1`, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });

  // 等待 3D 模型真正渲染（等 WebGL canvas 就绪 + 文本里出现网格计数）
  await page.waitForFunction(
    () => {
      const hasCanvas = !!document.querySelector('#canvas-container canvas');
      const textOK = /顶点|三角|Triangle|Vertex/i.test(document.body.innerText);
      return hasCanvas || textOK;
    },
    { timeout: 120000 }
  ).catch(() => {});
  await wait(1500);

  mark('first_frame');

  // 关闭新手引导浮窗（headless 新 context 必弹）
  await page.evaluate(() => document.getElementById('ob-skip')?.click());
  await wait(400);

  // 等待 tour 自动弹出（?tour=1 触发，900ms 延时）
  await page.waitForSelector('#tour-card.show', { timeout: 60000 }).catch(() => {});
  await wait(300);
  mark('tour_visible');

  // ══════════════════════════════════════════════════════════════
  // 幕 1：开场 + 60 秒交互式导览（约 30s）
  // 依次走完 tour 5 步，每步停留 4s 让观众看清
  // ══════════════════════════════════════════════════════════════
  console.log('[幕 1] 导览 5 步依次演示');
  mark('s1_start');
  for (let i = 0; i < 5; i++) {
    mark(`s1_step${i + 1}`);
    // tour 自动推进；每步停留 3s
    await wait(3000);
    if (i < 4) {
      await page.evaluate(() => document.getElementById('tour-next')?.click());
      await wait(600);
    }
  }
  // 幕 1 末尾截 shot_1
  await page.screenshot({ path: path.join(OUT, 'shot_1_tour.png'), fullPage: false });
  mark('s1_end');

  // 关闭 tour（点击"完成"后的按钮，或直接点 skip）
  await page.evaluate(() => {
    // 尝试按 Esc 关闭
    document.getElementById('tour-skip')?.click();
    const ring = document.getElementById('tour-ring');
    if (ring) ring.classList.remove('show');
    const spot = document.getElementById('tour-spot');
    if (spot) spot.classList.remove('show');
    const card = document.getElementById('tour-card');
    if (card) card.classList.remove('show');
  });
  await wait(600);
  mark('tour_closed');

  // ══════════════════════════════════════════════════════════════
  // 幕 2：26 族拓扑切换 + 场景向导（约 30s）
  // 切换 Diamond / Octet / 孔隙率调节 → 打开场景向导选「骨科多孔支架」
  // ══════════════════════════════════════════════════════════════
  console.log('[幕 2] 拓扑切换 + 场景向导');
  mark('s2_start');

  // 切 Diamond
  await page.evaluate(() => {
    const b = document.querySelector('[data-type="diamond"]');
    if (b) { b.dispatchEvent(new Event('click', { bubbles: true })); b.scrollIntoView({ block: 'center' }); }
  });
  await wait(2000);

  // 切 Octet（truss 桁架）
  await page.evaluate(() => {
    const b = document.querySelector('[data-type="octet"]');
    if (b) { b.dispatchEvent(new Event('click', { bubbles: true })); b.scrollIntoView({ block: 'center' }); }
  });
  await wait(1500);

  // 孔隙率滑块 → 45%
  await page.evaluate(() => {
    const s = document.getElementById('porosity');
    if (s) { s.value = '45'; s.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  await wait(1500);

  // 打开场景向导
  await page.evaluate(() => document.getElementById('btn-wizard')?.click());
  await wait(600);
  mark('wizard_open');

  // 选「骨科多孔支架」= id bone
  await page.evaluate(() => {
    const body = document.getElementById('wizard-body');
    if (!body) return;
    // wizard 场景卡片以 data-scenario="bone" 或含文本匹配
    const cards = body.querySelectorAll('[data-scenario], .wiz-scenario, .wizard-scenario');
    let picked = null;
    cards.forEach((c) => {
      if (!picked && (c.dataset.scenario === 'bone' || c.textContent?.includes('骨科多孔支架'))) picked = c;
    });
    if (picked) { picked.click(); picked.scrollIntoView({ block: 'center' }); }
    else {
      // 兜底：按文本点击
      const els = [...body.querySelectorAll('*')].filter(
        (el) => el.childElementCount === 0 && el.textContent?.includes('骨科多孔支架')
      );
      els[0]?.click();
    }
  });
  await wait(1500);

  // 点击「下一步」触发 Pareto 计算
  await page.evaluate(() => document.getElementById('wiz-next')?.click());
  await wait(4000);

  // Top-3 Pareto 回填（再点下一步）
  await page.evaluate(() => document.getElementById('wiz-next')?.click());
  await wait(3000);

  // 关掉向导
  await page.evaluate(() => document.getElementById('wizard-close')?.click());
  await wait(600);
  mark('s2_end');

  // ══════════════════════════════════════════════════════════════
  // 幕 3：模块 A · 多构型同屏对比台（约 35s）
  // 点击 #btn-compare → 一键加载经典 3 族对照 → 展示雷达图 + 矩阵
  // ══════════════════════════════════════════════════════════════
  console.log('[幕 3] 多构型对比台');
  mark('s3_start');

  await page.evaluate(() => document.getElementById('btn-compare')?.click());
  await wait(800);
  mark('compare_open');

  // 一键加载经典 3 族对照
  await page.evaluate(() => document.getElementById('compare-lab-classic')?.click());
  await wait(3000);
  mark('compare_loaded');

  // 平稳滚动展示雷达图
  await page.evaluate(() => {
    const radar = document.getElementById('compare-lab-radar');
    if (radar) radar.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  await wait(2000);

  // 性能矩阵
  await page.evaluate(() => {
    const table = document.getElementById('compare-lab-table-body');
    if (table) table.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  await wait(2000);

  // 截 shot_2
  await page.screenshot({ path: path.join(OUT, 'shot_2_compare.png'), fullPage: false });
  mark('s3_screenshot');

  // 关闭对比抽屉
  await page.evaluate(() => document.getElementById('compare-lab-close')?.click());
  await wait(600);
  mark('s3_end');

  // ══════════════════════════════════════════════════════════════
  // 幕 4：模块 B · 内置 ABAQUS T4 实测样本一键验真（约 35s）
  // 展开 sect-expfit → 点 p60 → 展示曲线拟合 → 骨支架仿真工作台一键加载 T4 三点曲线
  // ══════════════════════════════════════════════════════════════
  console.log('[幕 4] T4 实测样本验真');
  mark('s4_start');

  // 展开 sect-expfit
  await page.evaluate(() => {
    const det = document.getElementById('sect-expfit');
    if (det && det.tagName === 'DETAILS') {
      det.setAttribute('open', '');
      det.dispatchEvent(new Event('toggle', { bubbles: true }));
      det.dispatchEvent(new Event('click', { bubbles: true }));
    } else {
      // 找 summary 点击
      const sum = document.querySelector('#sect-expfit summary');
      if (sum) sum.click();
    }
    det?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  await wait(800);

  // 点内置 p60 按钮
  mark('t4_p60_click');
  await page.evaluate(() => {
    const btn = document.querySelector('[data-t4-demo="p60"]');
    if (btn) { btn.click(); btn.scrollIntoView({ block: 'center' }); }
  });
  await wait(3000);
  mark('t4_p60_loaded');

  // 把 L0/A0 自动填入期望值（p60 H0=8 / A0=64）
  await page.evaluate(() => {
    const l0 = document.getElementById('expfit-l0');
    const a0 = document.getElementById('expfit-area');
    if (l0) { l0.value = '8'; l0.dispatchEvent(new Event('input', { bubbles: true })); }
    if (a0) { a0.value = '64'; a0.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  await wait(2500);

  // 截 shot_3
  await page.screenshot({ path: path.join(OUT, 'shot_3_t4_fit.png'), fullPage: false });
  mark('s4_screenshot');

  // 滚动到骨支架仿真工作台 / 一键加载 T4 三点实测曲线
  await page.evaluate(() => {
    const btn = document.getElementById('btn-scaffold-t4-demo');
    if (btn) { btn.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  });
  await wait(1500);

  await page.evaluate(() => document.getElementById('btn-scaffold-t4-demo')?.click());
  await wait(3500);

  // 看一会儿三曲线对比
  await page.evaluate(() => {
    const sect = document.getElementById('sect-expfit');
    if (sect) sect.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  await wait(2000);
  mark('s4_end');

  // ══════════════════════════════════════════════════════════════
  // 幕 5：模块 B · 一键科研设计报告卡（约 25s）
  // ══════════════════════════════════════════════════════════════
  console.log('[幕 5] 科研设计报告卡');
  mark('s5_start');

  await page.evaluate(() => document.getElementById('btn-report')?.click());
  await wait(1200);
  mark('report_open');

  // 滚动展示报告卡
  await page.evaluate(() => {
    const preview = document.getElementById('report-preview');
    if (preview) preview.scrollTop = 0;
  });
  await wait(1500);

  await page.evaluate(() => {
    const preview = document.getElementById('report-preview');
    if (preview) preview.scrollTop = preview.scrollHeight * 0.5;
  });
  await wait(1800);

  await page.evaluate(() => {
    const preview = document.getElementById('report-preview');
    if (preview) preview.scrollTop = preview.scrollHeight;
  });
  await wait(1500);

  // 截 shot_4
  await page.screenshot({ path: path.join(OUT, 'shot_4_report.png'), fullPage: false });
  mark('s5_screenshot');

  await page.evaluate(() => document.getElementById('btn-report-close')?.click());
  await wait(600);
  mark('s5_end');

  // ══════════════════════════════════════════════════════════════
  // 幕 6：收尾（约 10s）
  // 回到 3D 主视口，展示默认 Gyroid 自转
  // ══════════════════════════════════════════════════════════════
  console.log('[幕 6] 收尾');
  mark('s6_start');

  // 切回默认 Gyroid 展示
  await page.evaluate(() => {
    const b = document.querySelector('[data-type="gyroid"]');
    if (b) b.click();
    const canvas = document.getElementById('canvas-container');
    if (canvas) canvas.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  await wait(5000);
  mark('s6_end');

  // 最终停留几秒做收尾字幕
  await wait(2500);
  mark('all_done');
} catch (e) {
  console.error('录屏过程中出错:', e.message);
  console.error(e.stack);
} finally {
  // 必须先关闭 ctx 让 Playwright 落盘 webm
  const video = page.video();
  await ctx.close().catch(() => {});
  if (video) {
    videoPath = await video.path().catch(() => null);
  }
  await browser.close().catch(() => {});
  try { server.kill(); } catch {}
}

// ── 4. 写 scene_times.json ──────────────────────────────────────
const firstT = marks[0]?.t ?? Date.now();
const absoluteTimes = {};
for (const m of marks) {
  absoluteTimes[m.name] = +((m.t - firstT) / 1000).toFixed(2);
}
writeFileSync(
  path.join(OUT, 'scene_times.json'),
  JSON.stringify({
    recordedAt: new Date().toISOString(),
    viewport: { width: 1600, height: 900 },
    videoPath: videoPath,
    sceneTimes: absoluteTimes,
    marks: marks.map((m) => ({ name: m.name, t: +((m.t - firstT) / 1000).toFixed(2) })),
  }, null, 2),
  'utf8'
);

console.log('\n[4/7] 录屏结束');
console.log('  raw webm :', videoPath || '(无)');
console.log('  scene_times.json 已落盘');
const shots = ['shot_1_tour.png', 'shot_2_compare.png', 'shot_3_t4_fit.png', 'shot_4_report.png'];
for (const s of shots) {
  const p = path.join(OUT, s);
  console.log(`  ${s} : ${existsSync(p) ? 'OK (' + (await import('node:fs')).statSync(p).size + ' bytes)' : 'MISSING'}`);
}
console.log('\n下一步：node tpms/.verify/compose_contest_video.mjs');
