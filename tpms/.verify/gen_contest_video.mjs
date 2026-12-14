/**
 * gen_contest_video.mjs —— TPMS Explorer v1.6 参赛版 16:9 演示视频 · 录屏主脚本（v2 台本驱动）
 *
 * 架构（与 v1 的本质区别）：
 *   1. 先跑 edge-tts 生成 12 句短旁白，拿到每句精确时长 d_i；
 *      每个画面步骤 step 的目标时长 s_i = d_i * 1.28 + 0.4，
 *      使旁白覆盖该步 ~75–80% 时长、任意两句间静音 ≤ 4s。
 *   2. 有头真机 GPU 渲染（headless:false，去掉 SwiftShader），
 *      rec_zero = Date.now() 紧挨 ctx.newPage() —— 与 webm 零点同源，杜绝计时漂移。
 *   3. 12 个 step 各执行一段 UI 操作后等待至 s_i 结束；
 *      全部 marks/steps 相对 rec_zero，写入 scene_times.json 供合成脚本精确对位。
 *
 * 产出：sim/out/contest_video/
 *   page@<hash>.webm / scene_times.json / tts_segs/line_XX.mp3 / line_durations.json
 *   shot_1_tour.png / shot_2_compare.png / shot_3_t4_fit.png / shot_4_report.png
 *
 * 运行：node tpms/.verify/gen_contest_video.mjs
 */

import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const OUT = path.resolve(REPO, 'sim/out/contest_video');
const TTS_DIR = path.join(OUT, 'tts_segs');
mkdirSync(TTS_DIR, { recursive: true });

const PORT = 8132;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FFMPEG = 'D:/Program Files (x86)/ACLOS/Cross/recorder-release/ffmpeg.exe';
const FFPROBE = FFMPEG.replace('ffmpeg.exe', 'ffprobe.exe');
const PYTHON = 'python';
const VOICE = 'zh-CN-YunxiNeural';
const SPEECH_RATE = '-3%';

// ── 12 句台本：口播纯中文自然发音，字幕可保留英文术语美观显示 ──────────
// sceneId: 1 导览 / 2 拓扑+向导 / 3 对比台 / 4 T4验真 / 5 报告卡 / 6 收尾
const LINES = [
  { sceneId: 1, speak: '三周期极小曲面探索器，一点六版本，面向骨科多孔支架的仿生设计平台，让结构设计与力学验证在同一块屏幕完成。',
    caption: 'TPMS Explorer v1.6 · 骨科多孔支架仿生设计平台' },
  { sceneId: 1, speak: '六十秒交互式导览已经展开，跟随高亮提示，从三维构型一路走到候选比选、实测验真与报告交付。',
    caption: '60 秒交互式导览 · 构型 → 比选 → 验真 → 交付' },
  { sceneId: 2, speak: '二十六族极小曲面与桁架拓扑实时重建，金刚石族与桁架族随心切换，拖动孔隙率滑块，网格即刻在后台线程刷新。',
    caption: '26 族拓扑实时重建 · Diamond / Octet 切换 · 孔隙率联动' },
  { sceneId: 2, speak: '打开场景向导，选择骨科多孔支架，填好目标指标后，自动跑出帕累托前三候选，一键回填主视口继续编辑。',
    caption: '场景向导 · 骨科多孔支架 · Top-3 Pareto 推荐回填' },
  { sceneId: 3, speak: '多构型同屏对比工作台，一键载入三族经典构型对照，三组快照卡片同屏呈现，参数差异尽收眼底。',
    caption: '多构型对比 · 一键加载经典 3 族对照' },
  { sceneId: 3, speak: '五维雷达图覆盖等效模量、屈服强度、渗透率、比表面积与孔隙率，性能矩阵自动标出每行最优。',
    caption: '五维雷达图 + 性能矩阵自动标优' },
  { sceneId: 4, speak: '内置实测归档样本已经就绪，点一下 p 六零，完整位移载荷曲线即刻载入，标距与截面积同步自动填入。',
    caption: '内置 ABAQUS T4 样本 · 点选 p60 · L0 / A0 自动填入' },
  { sceneId: 4, speak: '等效模量、屈服强度与平台应力实时拟合，再一键载入三组孔隙率实测曲线，同屏对照标定邻域。',
    caption: 'E* / Rp0.2 / σpl 实时拟合 · p50 / p60 / p70 三曲线对照' },
  { sceneId: 5, speak: '点击顶栏科研报告，一键生成科研设计报告卡，三维高清截图与完整参数表自动汇总成页。',
    caption: '科研设计报告卡 · 3D 截图 + 参数表自动汇总' },
  { sceneId: 5, speak: '标定参考带、三百到八百微米骨长入参考带与诚实边界注记全部内置，结果可复现、可导出。',
    caption: 'T4 标定参考带 · 300–800 μm 骨长入参考带 · 诚实边界注记' },
  { sceneId: 6, speak: '从构型到交付，全链路在浏览器本地完成，无需安装任何软件，也无需任何后端服务。',
    caption: '全链路浏览器本地完成 · 零安装 · 零后端' },
  { sceneId: 6, speak: '三周期极小曲面探索器，一点六版本，开源免费，欢迎体验，期待你的使用与反馈。',
    caption: 'TPMS Explorer v1.6 · 开源免费 · 欢迎体验' },
];

// ── 1. 先生成全部旁白，拿精确时长 ─────────────────────────────────
console.log('[1/6] edge-tts 生成 12 句旁白');
function probeDur(p) {
  const r = spawnSync(FFPROBE, [
    '-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', p,
  ], { encoding: 'utf8', timeout: 15000 });
  return parseFloat(r.stdout.trim()) || 0;
}
function runTTS(text, outPath) {
  const py = [
    'import asyncio, edge_tts',
    'async def run():',
    `    t = edge_tts.Communicate(text=${JSON.stringify(text)}, voice="${VOICE}", rate="${SPEECH_RATE}")`,
    `    await t.save("${outPath.replace(/\\/g, '/')}")`,
    'asyncio.run(run())',
  ].join('\n');
  const r = spawnSync(PYTHON, ['-c', py], { encoding: 'utf8', timeout: 120000 });
  return r.status === 0 && existsSync(outPath);
}

const lineDur = [];
for (let i = 0; i < LINES.length; i++) {
  const p = path.join(TTS_DIR, `line_${String(i + 1).padStart(2, '0')}.mp3`);
  const ok = runTTS(LINES[i].speak, p);
  let d = ok ? probeDur(p) : 0;
  if (!ok || d < 1) {
    console.warn(`  第 ${i + 1} 句 TTS 失败，用 8s 静音占位`);
    spawnSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=8', p],
      { encoding: 'utf8', timeout: 30000 });
    d = 8;
  }
  lineDur.push(d);
  console.log(`  句 ${String(i + 1).padStart(2, '0')} : ${d.toFixed(2)}s`);
}
writeFileSync(path.join(OUT, 'line_durations.json'), JSON.stringify(lineDur, null, 2));

// 每步目标时长：旁白覆盖 ~75–80%，句间静音 = 0.28*d + 0.4 ≤ 4s
const stepDur = lineDur.map((d) => +(d * 1.28 + 0.4).toFixed(2));
const totalPlanned = stepDur.reduce((a, b) => a + b, 0);
console.log(`  预计成片 ~${totalPlanned.toFixed(1)}s（目标 130–170s）`);

// ── 2. 启动静态服务 + 有头 GPU 浏览器 ─────────────────────────────
console.log('[2/6] 启动静态服务与有头 Chrome（真机 GPU）');
const server = spawn(process.execPath, [
  path.join(HERE, 'static-server.mjs'), String(PORT), path.join(REPO, 'docs/platform'),
], { detached: true, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1200));

const browser = await chromium.launch({
  channel: 'chrome',
  executablePath: CHROME,
  headless: false, // 真机 GPU，保证 3D 流畅
  args: ['--window-position=0,0', '--force-device-scale-factor=1'],
});
const ctx = await browser.newContext({
  viewport: { width: 1600, height: 900 },
  deviceScaleFactor: 1,
  recordVideo: { dir: OUT, size: { width: 1600, height: 900 } },
});
const page = await ctx.newPage();
const rec_zero = Date.now(); // webm 计时零点：与 newPage 严格同一时刻

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const nowT = () => +((Date.now() - rec_zero) / 1000).toFixed(3);
const steps = [];
let videoPath = null;

async function runStep(idx, action) {
  const L = LINES[idx];
  const target = stepDur[idx];
  const start = nowT();
  console.log(`  step ${String(idx + 1).padStart(2, '0')}（幕 ${L.sceneId}）起点 ${start.toFixed(2)}s，目标 ${target.toFixed(2)}s`);
  try { await action(); } catch (e) { console.warn(`    操作异常（不中断）: ${e.message}`); }
  const spent = nowT() - start;
  if (spent < target) await wait((target - spent) * 1000);
  const end = nowT();
  steps.push({
    line: idx + 1, sceneId: L.sceneId, start, end,
    tts: `tts_segs/line_${String(idx + 1).padStart(2, '0')}.mp3`,
    caption: L.caption, speak: L.speak, ttsDur: +lineDur[idx].toFixed(3),
  });
  if (end - start > target + 1) {
    console.warn(`    ⚠ 实际 ${(end - start).toFixed(2)}s 超目标 ${target.toFixed(2)}s（操作耗时偏长）`);
  }
}

try {
  console.log('[3/6] 打开页面（?tour=1 自动导览）');
  await page.goto(`http://localhost:${PORT}/?tour=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(
    () => !!document.querySelector('#canvas-container canvas')
      || /顶点|三角|Triangle|Vertex/i.test(document.body.innerText),
    { timeout: 120000 }
  ).catch(() => {});
  await page.evaluate(() => document.getElementById('ob-skip')?.click());
  await page.waitForSelector('#tour-card.show', { timeout: 60000 }).catch(() => {});
  await wait(400);

  // ── 幕 1：导览 ────────────────────────────────────────────────
  console.log('[4/6] 幕 1–2');
  await runStep(0, async () => { /* tour 第 1 步已展示，纯旁白开场 */ });
  await runStep(1, async () => {
    for (let k = 0; k < 4; k++) {
      await page.evaluate(() => document.getElementById('tour-next')?.click());
      await wait(1500);
      if (k === 1) await page.screenshot({ path: path.join(OUT, 'shot_1_tour.png') });
    }
    await page.evaluate(() => document.getElementById('tour-skip')?.click());
    await page.evaluate(() => {
      for (const id of ['tour-ring', 'tour-spot', 'tour-card']) {
        document.getElementById(id)?.classList.remove('show');
      }
    });
  });

  // ── 幕 2：拓扑切换 + 场景向导 ─────────────────────────────────
  await runStep(2, async () => {
    await page.evaluate(() => {
      const b = document.querySelector('[data-type="diamond"]');
      if (b) { b.dispatchEvent(new Event('click', { bubbles: true })); b.scrollIntoView({ block: 'center' }); }
    });
    await wait(1500);
    await page.evaluate(() => {
      const b = document.querySelector('[data-type="octet"]');
      if (b) { b.dispatchEvent(new Event('click', { bubbles: true })); b.scrollIntoView({ block: 'center' }); }
    });
    await wait(1200);
    await page.evaluate(() => {
      const s = document.getElementById('porosity');
      if (s) { s.value = '45'; s.dispatchEvent(new Event('input', { bubbles: true })); }
    });
  });
  await runStep(3, async () => {
    await page.evaluate(() => document.getElementById('btn-wizard')?.click());
    await wait(500);
    await page.evaluate(() => {
      const body = document.getElementById('wizard-body');
      if (!body) return;
      const cards = body.querySelectorAll('[data-scenario], .wiz-scenario, .wizard-scenario');
      let picked = null;
      cards.forEach((c) => {
        if (!picked && (c.dataset.scenario === 'bone' || c.textContent?.includes('骨科多孔支架'))) picked = c;
      });
      if (picked) picked.click();
      else [...body.querySelectorAll('*')].find((el) => el.childElementCount === 0 && el.textContent?.includes('骨科多孔支架'))?.click();
    });
    await wait(800);
    await page.evaluate(() => document.getElementById('wiz-next')?.click());
    await wait(2500);
    await page.evaluate(() => document.getElementById('wiz-next')?.click());
    await wait(2000);
    await page.evaluate(() => document.getElementById('wizard-close')?.click());
  });

  // ── 幕 3：多构型对比台 ────────────────────────────────────────
  console.log('[5/6] 幕 3–5');
  await runStep(4, async () => {
    await page.evaluate(() => document.getElementById('btn-compare')?.click());
    await wait(600);
    await page.evaluate(() => document.getElementById('compare-lab-classic')?.click());
    await wait(2000);
  });
  await runStep(5, async () => {
    await page.evaluate(() => document.getElementById('compare-lab-radar')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    await wait(1500);
    await page.evaluate(() => document.getElementById('compare-lab-table-body')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    await wait(1200);
    await page.screenshot({ path: path.join(OUT, 'shot_2_compare.png') });
    await page.evaluate(() => document.getElementById('compare-lab-close')?.click());
  });

  // ── 幕 4：T4 实测样本验真 ─────────────────────────────────────
  await runStep(6, async () => {
    await page.evaluate(() => {
      const det = document.getElementById('sect-expfit');
      if (det && det.tagName === 'DETAILS') det.setAttribute('open', '');
      else document.querySelector('#sect-expfit summary')?.click();
      det?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    await wait(500);
    await page.evaluate(() => {
      const btn = document.querySelector('[data-t4-demo="p60"]');
      if (btn) { btn.click(); btn.scrollIntoView({ block: 'center' }); }
    });
    await wait(2000);
    await page.evaluate(() => {
      const l0 = document.getElementById('expfit-l0');
      const a0 = document.getElementById('expfit-area');
      if (l0) { l0.value = '8'; l0.dispatchEvent(new Event('input', { bubbles: true })); }
      if (a0) { a0.value = '64'; a0.dispatchEvent(new Event('input', { bubbles: true })); }
    });
  });
  await runStep(7, async () => {
    await page.evaluate(() => {
      const btn = document.getElementById('btn-scaffold-t4-demo');
      if (btn) { btn.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    });
    await wait(600);
    await page.evaluate(() => document.getElementById('btn-scaffold-t4-demo')?.click());
    await wait(2500);
    await page.evaluate(() => document.getElementById('sect-expfit')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    await wait(800);
    await page.screenshot({ path: path.join(OUT, 'shot_3_t4_fit.png') });
  });

  // ── 幕 5：科研设计报告卡 ──────────────────────────────────────
  await runStep(8, async () => {
    await page.evaluate(() => document.getElementById('btn-report')?.click());
    await wait(800);
    await page.evaluate(() => {
      const preview = document.getElementById('report-preview');
      if (preview) preview.scrollTop = 0;
    });
  });
  await runStep(9, async () => {
    await page.evaluate(() => {
      const preview = document.getElementById('report-preview');
      if (preview) preview.scrollTop = preview.scrollHeight * 0.5;
    });
    await wait(1200);
    await page.evaluate(() => {
      const preview = document.getElementById('report-preview');
      if (preview) preview.scrollTop = preview.scrollHeight;
    });
    await wait(1000);
    await page.screenshot({ path: path.join(OUT, 'shot_4_report.png') });
    await page.evaluate(() => document.getElementById('btn-report-close')?.click());
  });

  // ── 幕 6：收尾 ────────────────────────────────────────────────
  console.log('[6/6] 幕 6 收尾');
  await runStep(10, async () => {
    await page.evaluate(() => {
      document.querySelector('[data-type="gyroid"]')?.click();
      document.getElementById('canvas-container')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });
  await runStep(11, async () => { /* 自转收尾 */ });
  await wait(2000); // 片尾余韵
} catch (e) {
  console.error('录屏过程出错:', e.message);
} finally {
  const video = page.video();
  await ctx.close().catch(() => {});
  if (video) videoPath = await video.path().catch(() => null);
  await browser.close().catch(() => {});
  try { server.kill(); } catch {}
}

// ── 写 scene_times.json ─────────────────────────────────────────
const allDoneT = nowT();
writeFileSync(path.join(OUT, 'scene_times.json'), JSON.stringify({
  recordedAt: new Date().toISOString(),
  recZeroEpoch: rec_zero,
  viewport: { width: 1600, height: 900 },
  videoPath,
  allDone: allDoneT,
  steps,
  lineDurations: lineDur,
}, null, 2), 'utf8');

console.log('\n录屏结束');
console.log('  raw webm :', videoPath || '(无)');
console.log(`  steps    : ${steps.length} / 12，all_done=${allDoneT.toFixed(2)}s`);
for (const s of ['shot_1_tour.png', 'shot_2_compare.png', 'shot_3_t4_fit.png', 'shot_4_report.png']) {
  const p = path.join(OUT, s);
  console.log(`  ${s} : ${existsSync(p) ? 'OK (' + statSync(p).size + ' B)' : 'MISSING'}`);
}
console.log('\n下一步：node tpms/.verify/compose_contest_video.mjs');
