import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_STATE } from '../src/types.ts';
import { registerHooks } from 'node:module';

// Vite 工程使用无扩展名导入；仅在测试进程补全 .ts，标准 node --test 即可运行。
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
});

const {
  buildPrintableReportHtml,
  buildReportCardHtml,
} = await import('../src/controllers/report-export-controller.ts');

function makeSnapshot() {
  const state = structuredClone(DEFAULT_STATE);
  state.type = 'custom';
  state.customFormula = '<img src=x onerror=alert(1)>';
  return {
    state,
    generatedAt: '2026-12-14T12:00:00.000Z',
    shareUrl: 'https://example.test/?q="><script>alert(1)</script>',
    screenshotDataUrl: 'data:image/png;base64,PHN2Zz4=',
    measuredPorosity: 60,
    metrics: {
      surfaceArea: 100,
      envelopeVolume: 25,
      svRatio: 4,
      relativeDensity: 0.4,
      youngsModulusGPa: 2,
      yieldStrengthMPa: 20,
      plateauStressMPa: 16,
      gibsonAshbyE: 0.02,
      gibsonAshbySigma: 0.02,
      C1: 1,
      anisotropy: 1.3,
      permeability: 0.1,
      poreStats: { meanDiameter: 0.5, minDiameter: 0.2, maxDiameter: 0.8, tortuosity: 1.2 },
    },
    morphology: {
      poreP10Um: 300,
      poreP50Um: 500,
      poreP90Um: 700,
      wallP10Um: 180,
      wallP50Um: 240,
      wallP90Um: 320,
    },
  };
}

test('科研卡片包含参数、代理读数、T4 标定、骨长入参考带和复现 URL', () => {
  const html = buildReportCardHtml(makeSnapshot());
  assert.match(html, /2\.000/);
  assert.match(html, /133\.1/);
  assert.match(html, /253\.2/);
  assert.match(html, /416\.0/);
  assert.match(html, /300–800 μm/);
  assert.match(html, /诚实边界/);
  assert.match(html, /https:\/\/example\.test/);
  assert.match(html, /data:image\/png;base64/);
});

test('报告所有动态文本与截图地址均经过 XSS 防护', () => {
  const snapshot = makeSnapshot();
  const html = buildReportCardHtml(snapshot);
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  snapshot.screenshotDataUrl = 'javascript:alert(1)';
  assert.ok(!buildReportCardHtml(snapshot).includes('javascript:alert(1)'));
});

test('可打印 HTML 为自包含文档并带纸张与打印样式', () => {
  const html = buildPrintableReportHtml(makeSnapshot());
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /@page/);
  assert.match(html, /@media print/);
  assert.match(html, /打印/);
  assert.ok(!html.includes('<script'));
});
