import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const server = spawn(process.execPath, [path.join(HERE, 'static-server.mjs'), '4899', path.join(ROOT, 'docs/platform')], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1200));
const browser = await chromium.launch({
  channel: 'chrome',
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://localhost:4899/', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.evaluate(() => localStorage.setItem('tpms_onboard_v1', '1'));
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(4000);
await page.evaluate(() => {
  const ob = document.getElementById('ob-card');
  if (ob?.classList.contains('show')) document.getElementById('ob-skip')?.click();
});
// 核心工作台 + 开研究实验室 + 滚动到 lab 区域
await page.evaluate(() => {
  document.querySelector('.mode-opt[data-view-mode="compact"]')?.click();
  document.getElementById('lab-toggle')?.click();
});
await page.waitForTimeout(600);
await page.evaluate(() => {
  const rail = document.querySelector('.panel.controls');
  if (rail) rail.scrollTop = rail.scrollHeight;
});
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(ROOT, 'docs/screenshots/m1/02-research-lab-expanded-1280x800.png') });
console.log('lab shot updated');
await browser.close();
server.kill();
