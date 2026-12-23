import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) {
      return { url: 'data:text/javascript,export default "";', shortCircuit: true };
    }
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

import {
  MAX_COMPARE_SLOTS,
  RADAR_AXES,
  buildComparisonRows,
  comparisonToCSV,
  comparisonToMarkdown,
  normalizeRadarValues,
  physicalDimensions,
  radarPoints,
} from '../src/controllers/compare-core.ts';

const { resolveThumbnailDataUrl } = await import('../src/controllers/compare-controller.ts');

function makeSlot(id, name, overrides = {}) {
  const state = {
    type: 'gyroid',
    porosity: 60,
    cellSize: 3,
    specimenSizeMm: 12,
    material: 'tc4',
    ...(overrides.state ?? {}),
  };
  const metrics = {
    youngsModulusGPa: 2,
    yieldStrengthMPa: 20,
    permeabilityM2: 2e-9,
    svRatio: 4,
    porosity: 60,
    ...(overrides.metrics ?? {}),
  };
  return {
    id,
    name,
    state,
    materialLabel: 'TC4 钛合金',
    thumbnail: null,
    metrics,
    calibrationLabel: '解析外推域',
    ...overrides,
    state,
    metrics,
  };
}

test('对比台限制为四槽并使用固定五维指标', () => {
  assert.equal(MAX_COMPARE_SLOTS, 4);
  assert.deepEqual(RADAR_AXES.map((axis) => axis.key), [
    'youngsModulusGPa',
    'yieldStrengthMPa',
    'permeabilityM2',
    'svRatio',
    'porosity',
  ]);
});

test('物理尺寸区分周期数、试样总宽和单胞尺寸', () => {
  assert.deepEqual(physicalDimensions({ cellSize: 3, specimenSizeMm: 12 }), {
    totalWidthMm: 12,
    cellSizeMm: 4,
  });
  assert.deepEqual(physicalDimensions({ cellSize: 4, specimenSizeMm: null }), {
    totalWidthMm: 4,
    cellSizeMm: 1,
  });
});

test('雷达各轴按本组最大值归一化并安全处理零值', () => {
  const a = makeSlot('a', 'A');
  const b = makeSlot('b', 'B', {
    metrics: {
      youngsModulusGPa: 4,
      yieldStrengthMPa: 10,
      permeabilityM2: 1e-9,
      svRatio: 2,
      porosity: 60,
    },
  });
  assert.deepEqual(normalizeRadarValues([a, b]), [
    [0.5, 1, 1, 1, 1],
    [1, 0.5, 0.5, 0.5, 1],
  ]);
  const zero = makeSlot('zero', 'Zero', {
    metrics: {
      youngsModulusGPa: 0,
      yieldStrengthMPa: 0,
      permeabilityM2: 0,
      svRatio: 0,
      porosity: 0,
    },
  });
  assert.deepEqual(normalizeRadarValues([zero]), [[0, 0, 0, 0, 0]]);
});

test('雷达坐标从正上方开始并闭合为五边形', () => {
  const points = radarPoints([1, 1, 1, 1, 1], 100, 80, 50);
  assert.equal(points.length, 5);
  assert.deepEqual(points[0], { x: 100, y: 30 });
  assert.ok(Math.abs(points[1].x - 147.5528258) < 1e-6);
  assert.ok(Math.abs(points[1].y - 64.5491503) < 1e-6);
});

test('结构化表只高亮性能行最优值并保留并列最优', () => {
  const a = makeSlot('a', 'A');
  const b = makeSlot('b', 'B', {
    metrics: { youngsModulusGPa: 4, yieldStrengthMPa: 10 },
  });
  const rows = buildComparisonRows([a, b]);
  assert.deepEqual(rows.find((row) => row.key === 'youngsModulusGPa').best, [1]);
  assert.deepEqual(rows.find((row) => row.key === 'yieldStrengthMPa').best, [0]);
  assert.deepEqual(rows.find((row) => row.key === 'porosity').best, [0, 1]);
  assert.deepEqual(rows.find((row) => row.key === 'periods').best, []);
  assert.deepEqual(rows.find((row) => row.key === 'material').best, []);
});

test('CSV 正确转义逗号、双引号与换行', () => {
  const slot = makeSlot('csv', 'A,"quoted"\nline');
  const csv = comparisonToCSV([slot]);
  assert.ok(csv.includes('"A,""quoted""\nline"'));
  assert.ok(csv.includes('"孔隙率 (%)"'));
  assert.ok(csv.includes('60'));
});

test('Markdown 转义表格分隔符、HTML 与换行，避免注入额外行列', () => {
  const slot = makeSlot('md', 'A | <b>\\path\nnext');
  const markdown = comparisonToMarkdown([slot]);
  assert.ok(markdown.includes('A \\| &lt;b&gt;\\\\path<br>next'));
  assert.ok(markdown.startsWith('| 参数 / 指标 |'));
  assert.ok(markdown.includes('| --- |'));
});

test('缩略图解析器兼容同步与异步 PNG Data URL，并在异常或空值时安全降级为 null', async () => {
  assert.equal(
    await resolveThumbnailDataUrl(async () => 'data:image/png;base64,AAAA'),
    'data:image/png;base64,AAAA',
  );
  assert.equal(
    await resolveThumbnailDataUrl(() => 'data:image/png;base64,SYNC'),
    'data:image/png;base64,SYNC',
  );
  assert.equal(await resolveThumbnailDataUrl(async () => ''), null);
  assert.equal(
    await resolveThumbnailDataUrl(async () => {
      throw new Error('canvas unavailable');
    }),
    null,
  );
});
