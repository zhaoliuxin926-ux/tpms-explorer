// 定向浏览器回归：部署版首页与真实场景向导。node tpms/.verify/wizard_card_check.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const docs = path.resolve(here, '../../docs');
const reservation = createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const { port } = reservation.address();
await new Promise(resolve => reservation.close(resolve));
const origin = 'http://127.0.0.1:' + port;
const service = spawn(process.execPath, [path.join(here, 'static-server.mjs'), String(port), docs],
  { stdio: 'ignore', windowsHide: true });
let browser;
try {
  let ready = false;
  for (let tries = 0; tries < 80; tries++) {
    if (service.exitCode !== null) throw new Error('向导测试静态服务提前退出');
    try {
      const response = await fetch(origin + '/');
      if (response.ok && (await response.text()).includes('platform/?wizard=1')) { ready = true; break; }
    } catch { /* Wait for server startup. */ }
    await delay(100);
  }
  assert(ready, '未能加载新版项目首页');
  const chrome = process.env.TPMS_CHROME_PATH || (process.platform === 'win32'
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined);
  browser = await chromium.launch({
    ...(chrome ? { executablePath: chrome } : { channel: 'chrome' }),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const go = () => page.locator('#wiz-next').click();
  const back = () => page.locator('#wiz-prev').click();
  const field = text => page.locator('.wfield').filter({ hasText: text }).locator('input');
  const candidates = page.locator('.wcand');
  const scan = async () => {
    await page.getByRole('button', { name: '扫描 Pareto 前沿取 Top-3' }).click();
    await candidates.first().waitFor();
    assert.equal(await candidates.count(), 3);
  };
  await page.goto(origin + '/');
  const teaching = page.locator('.hero-btns a[href="app.html"]');
  assert(await teaching.isVisible(), '教学入口须独立保留');
  await page.locator('a[href="platform/?wizard=1"]').click();
  await page.locator('#wizard-overlay.show').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#wizard-overlay.show').waitFor({ state: 'hidden' });
  // 暂停后台自动旋转：SwiftShader 软件 WebGL 下常驻重绘（k=5 R89 约 29.8 万三角）会抢占合成器线程，
  // 导致 Playwright 点击 #wiz-prev / #wiz-next 在 performing click action 处卡死 30 s。
  await page.evaluate(() => {
    const rot = document.getElementById('btn-rotate');
    if (rot?.classList.contains('on')) rot.click();
  });
  const waitBuildSettled = async () => {
    await page.waitForFunction(() => {
      const ds = document.getElementById('stat-toggle')?.dataset;
      return !ds || !('buildState' in ds) || ds.buildState === 'settled';
    }, undefined, { timeout: 90_000 });
  };
  // Use the project's button to reopen even if an onboarding panel intercepts a physical click.
  await page.locator('#btn-wizard').evaluate(el => el.click());
  await page.locator('#wizard-overlay.show').waitFor();
  console.log('PASS 首页双入口、直达向导和 Esc');
  await page.getByRole('button', { name: /压缩力学标定试样/ }).click();
  const height = field('试样高度');
  await height.fill('99');
  assert(await page.locator('#wiz-next').isDisabled(), '越界试样高度不得继续');
  await height.fill('24');
  await go();
  await scan();
  for (const line of await candidates.allTextContents()) assert.match(line, /单胞\s*=\s*4\.8\s*mm/);
  await go();
  assert.equal(await page.locator('#cell-size').inputValue(), '5');
  await waitBuildSettled();
  // Unsupported geometries must also return a truthful report rather than hanging.
  const check = page.getByRole('button', { name: /一键制造检查/ });
  const outcome = page.locator('#wizard-body .wcheck-row').first();
  await check.click();
  await outcome.waitFor({ timeout: 45000 });
  const firstResult = await outcome.textContent();
  assert(firstResult?.trim());
  await check.click();
  await outcome.waitFor({ timeout: 45000 });
  assert.equal(await outcome.textContent(), firstResult);
  console.log('PASS ISO 24 mm / 5 周期 → 单胞 4.8 mm；同参复检可返回');
  await go();
  assert.match(await page.locator('#wizard-body').textContent(), /单胞\s*4\.8\s*mm/);
  await back();
  await waitBuildSettled();
  await back();
  await back();
  await page.getByRole('button', { name: /流体换热多孔芯/ }).click();
  await field('比表面积下限').fill('12');
  await go(); await scan();
  for (const line of await candidates.allTextContents()) assert.match(line, /折中：.*Sv 差/);
  await back(); await field('比表面积下限').fill('1.5'); await go();
  assert.equal(await candidates.count(), 0, '参数变更后不可复用旧候选');
  await scan();
  for (const line of await candidates.allTextContents()) assert.match(line, /预测满足性能下限/);
  console.log('PASS 换热 Sv 阈值、不可达提示和旧候选失效');
} finally {
  await browser?.close();
  service.kill();
}

