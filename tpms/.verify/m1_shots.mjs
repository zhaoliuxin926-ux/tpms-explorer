/**
 * m1_shots.mjs — M1 验收截图 + 骨科多孔支架向导走查（一次性证据脚本，不入 CI 门）
 * 运行: node m1_shots.mjs   （在 tpms/.verify/ 下）
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const OUT = path.join(ROOT, 'docs', 'screenshots', 'm1');
const PORT = 4899;

mkdirSync(OUT, { recursive: true });

const server = spawn(process.execPath, [path.join(HERE, 'static-server.mjs'), String(PORT), path.join(ROOT, 'docs/platform')], { detached: true, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1200));

const browser = await chromium.launch({
  channel: 'chrome',
  executablePath: process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined,
  args: ['--use-gl=swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

const consoleErrors = [];
const pageErrors = [];

try {
  // ── 1280×800 桌面截图 ──
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(45000);
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // 跳过引导
  await page.evaluate(() => localStorage.setItem('tpms_onboard_v1', '1'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);

  // 确保完整工程态（默认）且关引导
  await page.evaluate(() => {
    const ob = document.getElementById('ob-card');
    if (ob?.classList.contains('show')) document.getElementById('ob-skip')?.click();
  });
  await page.waitForTimeout(800);

  // 截图 1：核心工作台默认态（切 compact）
  await page.evaluate(() => {
    document.querySelector('.mode-opt[data-view-mode="compact"]')?.click();
  });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, '01-core-workbench-1280x800.png') });
  console.log('SHOT 01 core workbench');

  // 截图 2：研究实验室展开态（开 lab 开关 + 回完整态）
  await page.evaluate(() => {
    document.querySelector('.mode-opt[data-view-mode="full"]')?.click();
    document.getElementById('lab-toggle')?.click();
  });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, '02-research-lab-expanded-1280x800.png') });
  console.log('SHOT 02 research lab');

  // 截图 3：场景向导第 2 步候选对比（走真 Pareto）
  await page.evaluate(() => { document.getElementById('btn-wizard')?.click(); });
  await page.waitForTimeout(400);
  // 选骨科场景（默认）→ 下一步
  await page.evaluate(() => { document.getElementById('wiz-next')?.click(); });
  await page.waitForTimeout(300);
  // 点击扫描按钮
  await page.evaluate(() => {
    const btn = document.querySelector('#wizard-body .wbtn.primary');
    if (btn) btn.click();
  });
  // 等扫描完成（候选卡出现）
  await page.waitForFunction(() => document.querySelectorAll('#wizard-body .wcand').length >= 1, null, { timeout: 30000, polling: 500 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '03-wizard-step2-candidates-1280x800.png') });
  console.log('SHOT 03 wizard step 2');

  // ── 向导走查：骨科多孔支架 4 步 ──
  // 第 3 步：制造检查
  await page.evaluate(() => { document.getElementById('wiz-next')?.click(); });
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const btn = document.querySelector('#wizard-body .wbtn.primary');
    if (btn) btn.click();
  });
  // 等制造检查结果
  await page.waitForFunction(() => {
    const rows = document.querySelectorAll('#wizard-body .wcheck-row');
    return rows.length > 0 && (rows[0].textContent || '').length > 20;
  }, null, { timeout: 120000, polling: 1000 });
  await page.waitForTimeout(300);
  // 第 4 步：导出
  await page.evaluate(() => { document.getElementById('wiz-next')?.click(); });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, '04-wizard-step4-export.png') });
  console.log('SHOT 04 wizard step 4');
  // 完成
  await page.evaluate(() => {
    const done = [...document.querySelectorAll('#wizard-body .wbtn')].find((b) => b.textContent === '完成');
    if (done) done.click();
    else document.getElementById('wizard-close')?.click();
  });
  await page.waitForTimeout(300);

  // 截图 5：浅色主题态
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light');
  });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, '05-light-theme-1280x800.png') });
  console.log('SHOT 05 light theme');

  await page.close();

  // ── 390×844 移动端 ──
  const mp = await browser.newPage({ viewport: { width: 390, height: 844 } });
  mp.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  mp.on('pageerror', (e) => pageErrors.push(String(e)));
  await mp.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await mp.evaluate(() => localStorage.setItem('tpms_onboard_v1', '1'));
  await mp.reload({ waitUntil: 'domcontentloaded' });
  await mp.waitForTimeout(4000);
  await mp.evaluate(() => {
    const ob = document.getElementById('ob-card');
    if (ob?.classList.contains('show')) document.getElementById('ob-skip')?.click();
  });
  await mp.waitForTimeout(500);
  await mp.screenshot({ path: path.join(OUT, '06-mobile-390x844.png') });
  console.log('SHOT 06 mobile');
  await mp.close();

  // 汇总
  console.log('\n=== M1 SHOTS + WIZARD WALKTHROUGH ===');
  console.log(`consoleErrors=${consoleErrors.length} pageErrors=${pageErrors.length}`);
  if (consoleErrors.length) console.log('console:', consoleErrors.slice(0, 5).join(' | '));
  if (pageErrors.length) console.log('pageerror:', pageErrors.slice(0, 5).join(' | '));
  const pass = consoleErrors.length === 0 && pageErrors.length === 0;
  console.log(pass ? 'WIZARD WALKTHROUGH: 0 console.error / 0 pageerror ✓' : 'WIZARD WALKTHROUGH: ERRORS PRESENT ✗');
  process.exit(pass ? 0 : 1);
} finally {
  await browser.close().catch(() => {});
  try { server.kill(); } catch {}
}
