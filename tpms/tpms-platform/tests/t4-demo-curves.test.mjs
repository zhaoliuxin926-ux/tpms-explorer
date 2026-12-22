import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  T4_DEMO_CURVES,
  T4_MULTI_CURVE_FILES,
  T4_SPECIMEN,
} from '../src/core/t4-demo-curves.ts';
import { fitExperimentalCurve } from '../src/physics/experimental-fit.ts';

const archives = {
  p50: readFileSync(new URL('../../../sim/csv_archive/gyroid_k2_R20_p50_EXPL45_curve.csv', import.meta.url), 'utf8'),
  p60: readFileSync(new URL('../../../sim/csv_archive/gyroid_k2_R20_p60_EXPL45_curve.csv', import.meta.url), 'utf8'),
  p70: readFileSync(new URL('../../../sim/csv_archive/gyroid_k2_R20_p70_EXPL45_curve.csv', import.meta.url), 'utf8'),
};

function dataRows(text) {
  return text.split(/\r?\n/).filter((line) => /^\d/.test(line.trim()));
}

test('内置 T4 曲线与磁盘完整归档逐行一致', () => {
  assert.deepEqual(T4_DEMO_CURVES.map((curve) => curve.id), ['p50', 'p60', 'p70']);
  assert.equal(T4_SPECIMEN.lengthMm, 8);
  assert.equal(T4_SPECIMEN.areaMm2, 64);
  for (const curve of T4_DEMO_CURVES) {
    const sourceLines = archives[curve.id].split(/\r?\n/);
    const embeddedLines = curve.displacementForceCsv.split(/\r?\n/);
    assert.deepEqual(embeddedLines, sourceLines, `${curve.id} 内联 CSV 与完整归档不一致`);
    const rows = dataRows(curve.displacementForceCsv);
    const sourceRows = dataRows(archives[curve.id]);
    assert.equal(rows.length, sourceRows.length);
    assert.ok(rows.length > 72);
    assert.match(curve.displacementForceCsv, /# lengthMm=8\.0000/);
    assert.match(curve.displacementForceCsv, /# widthMm=8\.0000/);
    assert.match(curve.displacementForceCsv, /# thicknessMm=8\.0000/);
    assert.match(curve.displacementForceCsv, /# source=abaqus-explicit-t4/);
  }
});

test('三条归档曲线的数据行数与产品文案口径一致（163–201 点：p70 163 / p60 201 / p50 194）', () => {
  const counts = Object.fromEntries(
    T4_DEMO_CURVES.map((curve) => [curve.id, dataRows(curve.displacementForceCsv).length]),
  );
  assert.deepEqual(counts, { p50: 194, p60: 201, p70: 163 });
});

test('三点 strain-stress CSV 严格按 H0=8mm、A0=64mm² 换算', () => {
  for (const curve of T4_DEMO_CURVES) {
    const source = dataRows(curve.displacementForceCsv).map((row) => row.split(',').map(Number));
    const converted = dataRows(curve.strainStressCsv).map((row) => row.split(',').map(Number));
    assert.equal(converted.length, source.length);
    for (let i = 0; i < source.length; i++) {
      assert.ok(Math.abs(converted[i][0] - source[i][0] / 8) < 1e-8);
      assert.ok(Math.abs(converted[i][1] - source[i][1] / 64) < 1e-6);
    }
  }
});

test('单条样本与三点样本均通过现有 ISO 13314 反演链', () => {
  let p70ProofStress = null;
  for (const curve of T4_DEMO_CURVES) {
    const result = fitExperimentalCurve({
      text: curve.displacementForceCsv,
      inputType: 'displacement-force',
      specimenDimensions: { lengthMm: 8, widthMm: 8, thicknessMm: 8 },
    });
    assert.ok(Number.isFinite(result.metrics.elasticModulusE));
    assert.ok(Number.isFinite(result.metrics.proofStressRp02));
    assert.ok(Number.isFinite(result.metrics.plateauStress));
    if (curve.id === 'p70') p70ProofStress = result.metrics.proofStressRp02;
  }
  assert.ok(Math.abs(p70ProofStress - 2.768) < 0.001, `完整 p70 Rp0.2 应回归 2.768 MPa，实际 ${p70ProofStress}`);
  assert.equal(T4_MULTI_CURVE_FILES.length, 3);
  const compared = T4_MULTI_CURVE_FILES.map((file) => ({
    name: file.name,
    result: fitExperimentalCurve({
      text: file.text,
      inputType: 'strain-stress',
      specimenDimensions: { lengthMm: 8, widthMm: 8, thicknessMm: 8 },
    }),
  }));
  assert.deepEqual(compared.map((row) => row.name), T4_MULTI_CURVE_FILES.map((file) => file.name));
  assert.ok(compared.every((row) => Number.isFinite(row.result.metrics.elasticModulusE) && Number.isFinite(row.result.metrics.plateauStress)));
});
