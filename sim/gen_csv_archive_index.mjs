// Batch inspect & provenance indexer for all CSV curves in sim/csv_archive/
import { readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');   // sim/ 内一层（原 working/scratch/ 两层，2026-11-29 收编)
const ARCHIVE_DIR = path.join(ROOT, 'sim', 'csv_archive');
const PLATFORM_DIR = path.join(ROOT, 'tpms', 'tpms-platform');

const entryTs = path.join(tmpdir(), 'csv_idx_entry.ts');
const bundleMjs = path.join(tmpdir(), 'csv_idx_bundle.mjs');
writeFileSync(
  entryTs,
  `export { parseCurve, compensateToe, fitExperimentalCurve } from ${JSON.stringify(path.join(PLATFORM_DIR, 'src/physics/experimental-fit.ts'))};\n`,
  'utf8',
);

const rolldown = path.join(PLATFORM_DIR, 'node_modules/.bin/rolldown' + (process.platform === 'win32' ? '.cmd' : ''));
const rld = spawnSync(`"${rolldown}" "${entryTs}" --format esm --file "${bundleMjs}"`, { shell: true, encoding: 'utf8' });
if (rld.status !== 0) {
  console.error('rolldown failed:', rld.stderr || rld.stdout);
  process.exit(1);
}

function olsElasticSlope(strain, stress, maxEps = 0.03) {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < strain.length; i++) {
    if (strain[i] > maxEps) break;
    const x = strain[i], y = stress[i];
    n++; sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  if (n < 3) return null;
  const mx = sx / n, my = sy / n;
  const den = sxx - n * mx * mx;
  return den > 0 ? (sxy - n * mx * my) / den : null;
}

function classifyOrigin(name, dims) {
  if (/^tpms_gyroid_k2_R20_p\d+_LE_curve\.csv$/i.test(name)) {
    return {
      category: 'T4_blind_validation_8mm_Es2000MPa',
      solver: 'ABAQUS Standard (C3D10 static LE 5%, Es=2000 MPa, ν=0.3)',
    };
  }
  if (/expl|ex_|\be\d+\b/i.test(name)) {
    return {
      category: dims && Math.abs(dims.lengthMm - 8.0) < 0.01 ? 'ABAQUS_Explicit_8mm' : 'ABAQUS_Explicit_k2_12.5664mm_Es2000MPa',
      solver: 'ABAQUS Explicit (ductile crush, Es=2000 MPa)',
    };
  }
  return {
    category: 'ABAQUS_Standard_RVE_calibration',
    solver: 'ABAQUS Standard (*STATIC / RVE calibration)',
  };
}

try {
  const { parseCurve, fitExperimentalCurve } = await import(pathToFileURL(bundleMjs));
  const files = readdirSync(ARCHIVE_DIR).filter((f) => f.toLowerCase().endsWith('.csv')).sort();
  const records = [];

  for (const fname of files) {
    const fpath = path.join(ARCHIVE_DIR, fname);
    const buf = readFileSync(fpath);
    const text = buf.toString('utf8');
    const sha256_16 = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);

    const mLen = text.match(/^#\s*lengthMm\s*=\s*([\d.]+)/im);
    const mWid = text.match(/^#\s*widthMm\s*=\s*([\d.]+)/im);
    const mThk = text.match(/^#\s*thicknessMm\s*=\s*([\d.]+)/im);

    const isDispForce = /displacement/i.test(text.split(/\r?\n/).slice(0, 8).join('\n'));
    let dims = null;
    let dimensionSource = 'strain_stress_direct';
    if (isDispForce) {
      if (mLen && mWid && mThk) {
        dims = { lengthMm: Number(mLen[1]), widthMm: Number(mWid[1]), thicknessMm: Number(mThk[1]) };
        dimensionSource = 'csv_header';
      } else {
        dims = { lengthMm: 12.5664, widthMm: 12.5664, thicknessMm: 12.5664 };
        dimensionSource = 'fallback_2pi_k2';
      }
    }

    const input = isDispForce
      ? { text, inputType: 'displacement-force', specimenDimensions: dims }
      : { text, inputType: 'strain-stress' };

    const origin = classifyOrigin(fname, dims);
    let isoMetrics = null;
    let guardNote = null;
    let points = 0;
    let epsMax = 0;
    let peak = 0;
    let E_lin_MPa = null;
    let regime = 'aborted_or_empty';

    try {
      const { strain, stress } = parseCurve(input);
      points = strain.length;
      epsMax = strain[strain.length - 1];
      peak = -Infinity;
      for (let i = 0; i < stress.length; i++) if (stress[i] > peak) peak = stress[i];
      regime = epsMax >= 0.40 ? 'iso13314_full' : (epsMax <= 0.08 ? 'elastic_static' : 'truncated_lt_40pct');

      if (epsMax >= 0.40) {
        try {
          const res = fitExperimentalCurve(input);
          isoMetrics = {
            E_eff_MPa: Number(res.metrics.elasticModulusE.toFixed(2)),
            E_eff_GPa: Number((res.metrics.elasticModulusE / 1000).toFixed(4)),
            Rp02_MPa: Number(res.metrics.proofStressRp02.toFixed(2)),
            firstPeak_MPa: Number(res.metrics.firstPeakStress.toFixed(2)),
            plateau_MPa: Number(res.metrics.plateauStress.toFixed(2)),
            densificationStatus: res.metrics.densificationStatus,
            densificationStrain: res.metrics.densificationStrain != null ? Number(res.metrics.densificationStrain.toFixed(4)) : null,
            energyW_MJ_m3: Number(res.metrics.energyAbsorptionW.toFixed(3)),
          };
        } catch (err) {
          guardNote = err instanceof Error ? err.message : String(err);
        }
      }

      const linearSlope = olsElasticSlope(strain, stress, Math.min(0.03, epsMax));
      E_lin_MPa = linearSlope != null ? Number(linearSlope.toFixed(2)) : null;
    } catch (parseErr) {
      const dataLines = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#') && !/[a-zA-Z]/.test(l));
      points = dataLines.length;
      guardNote = parseErr instanceof Error ? parseErr.message : String(parseErr);
      if (points < 10) regime = 'empty_stub';
    }

    records.push({
      file: fname,
      bytes: buf.length,
      sha256_16,
      points,
      valid: regime !== 'empty_stub' && regime !== 'aborted_or_empty',
      category: origin.category,
      solver: origin.solver,
      dimensionSource,
      specimenMm: dims,
      epsMax: Number(epsMax.toFixed(4)),
      stressPeak_MPa: Number(peak.toFixed(2)),
      regime,
      E_lin_MPa,
      iso13314: isoMetrics,
      guardNote,
    });
  }

  const countsByCategory = {};
  for (const r of records) countsByCategory[r.category] = (countsByCategory[r.category] || 0) + 1;
  const isoSuccessCount = records.filter((r) => r.iso13314 !== null).length;
  const stubs = records.filter((r) => r.regime === 'empty_stub');
  const validCount = records.length - stubs.length;

  const indexPayload = {
    schema: 'tpms-csv-archive-index-v1',
    generatedAt: new Date().toISOString().slice(0, 10),
    totalFiles: records.length,
    validCurveCount: validCount,
    emptyStubCount: stubs.length,
    emptyStubNote: '仅含表头+原点 1 个数据点（SHA256-16 全同），源 ODB 无有效增量帧；dc_p2v2/v3/v4 已由 sim/out/*.log 证实为 pre.exe 输入处理失败作业，其余 ODB 已于 bf3b60e 删除无法回查——均不构成标定证据',
    iso13314ExtractedCount: isoSuccessCount,
    countsByCategory,
    records,
  };
  writeFileSync(path.join(ARCHIVE_DIR, 'index.json'), JSON.stringify(indexPayload, null, 2) + '\n', 'utf8');

  const mdLines = [
    '# `sim/csv_archive/` 全量标定与盲测压缩曲线谱系清单',
    '',
    `> **生成日期**：${indexPayload.generatedAt} ｜ **索引生成引擎**：\`tpms-platform/src/physics/experimental-fit.ts\`（ISO 13314:2011） ｜ **归档文件**：${records.length} 份 CSV，其中**有效曲线 ${validCount} 条**、**空桩 ${stubs.length} 条**（见第三节）；有效曲线中达到 $\\varepsilon \\ge 0.40$ 并完成 ISO 13314 全特征提取者 **${isoSuccessCount}** 条，其余为 2–5% 线弹性静态或大变形截断曲线`,
    '',
    '> [!WARNING]',
    `> 勘误（2026-11-19）：\`bf3b60e\` 提交信息与 progress 曾记「35 个标定 ODB 曲线全量提取 35/35 零失败」。实际 35 份标定 CSV 中 **${stubs.length} 份为空桩**（仅表头+原点），有效标定曲线为 ${validCount - 2} 条（另加 2 条 T4 盲测曲线）。「零失败」仅指提取脚本未报错，不代表每份 ODB 都含有效结果。`,
    '',
    '## 一、量纲与口径分层说明（严防尺寸混算）',
    '',
    '| 谱系分类 | 文件数 | 典型试样尺寸 | 基体材料口径 | 说明 |',
    '|---|---:|---|---|---|',
    `| \`T4_blind_validation_8mm_Es2000MPa\` | ${countsByCategory['T4_blind_validation_8mm_Es2000MPa'] || 0} | 8.0 × 8.0 × 8.0 mm ($k=2, a=4$ mm) | $E_s = 2000$ MPa, $\\nu = 0.3$ | 2026-11 独立 blind FEA 曲线（\`bf3b60e\` 清理 10.2 GB ODB 后由此归档永存） |`,
    `| \`ABAQUS_Explicit_k2_12.5664mm_Es2000MPa\` | ${countsByCategory['ABAQUS_Explicit_k2_12.5664mm_Es2000MPa'] || 0} | 12.5664 mm ($2\\pi k=2$) | 标定基体 $E_s = 2000$ MPa (无量纲基准) | Explicit 塑性压溃与屈服/平台双幂律标定档案 |`,
    `| \`ABAQUS_Standard_RVE_calibration\` | ${countsByCategory['ABAQUS_Standard_RVE_calibration'] || 0} | 12.5664 mm ($2\\pi k=2$) | 标定基体 $E_s = 2000$ MPa (无量纲基准) | Standard 准静态刚度与网格收敛早期标定曲线 |`,
    '',
    '## 二、全量归档文件明细与特征指标',
    '',
    '| 文件名 | 分类 | 试样边长 (mm) | $\\varepsilon_{\\max}$ | 线性 $E$ (MPa) | ISO $E^*$ (MPa) | $R_{p0.2}$ (MPa) | $\\sigma_{\\text{pl}}$ (MPa) | SHA256-16 |',
    '|---|---|---:|---:|---:|---:|---:|---:|---|',
  ];

  for (const r of records) {
    const L = r.specimenMm ? r.specimenMm.lengthMm.toFixed(r.specimenMm.lengthMm === 8 ? 1 : 4) : 'strain-csv';
    if (r.regime === 'empty_stub') {
      mdLines.push(`| \`${r.file}\` | \`${r.category}\` | ${L} | — | 空桩 | 空桩 | — | — | \`${r.sha256_16}\` |`);
      continue;
    }
    const eIso = r.iso13314 ? r.iso13314.E_eff_MPa.toFixed(1) : (r.guardNote ? '守卫拦截/不适用' : '—');
    const rp = r.iso13314 ? r.iso13314.Rp02_MPa.toFixed(1) : '—';
    const pl = r.iso13314 ? r.iso13314.plateau_MPa.toFixed(1) : '—';
    const eLin = r.E_lin_MPa != null ? r.E_lin_MPa.toFixed(1) : '—';
    mdLines.push(`| \`${r.file}\` | \`${r.category}\` | ${L} | ${r.epsMax.toFixed(3)} | ${eLin} | ${eIso} | ${rp} | ${pl} | \`${r.sha256_16}\` |`);
  }
  mdLines.push(
    '',
    `## 三、空桩清单（${stubs.length} 份，不构成标定证据）`,
    '',
    '以下文件仅含表头与原点一个数据点，SHA256-16 全部相同，说明源 ODB 中没有有效增量帧：',
    '',
    ...stubs.map((r) => `- \`${r.file}\``),
    '',
    '- **已证实**：`dc_p2v2` / `dc_p2v3` / `dc_p2v4` 的 `sim/out/*.log` 显示 `Analysis Input File Processor exited with an error`，属输入处理失败的作业，本就没有结果。',
    '- **无法回查**：其余文件对应的 ODB 已于 `bf3b60e` 删除，无法确认是失败作业还是提取问题。如需这些工况，只能按 `sim/p0→p1→p2` 链重跑。',
    '- 现有已发布的标定结论（`docs/fea-calibration.md` 幂律、T4 盲测 E_eff）引用的都是有效曲线，不受空桩影响。',
    '',
  );
  writeFileSync(path.join(ARCHIVE_DIR, 'README.md'), mdLines.join('\n'), 'utf8');
  console.log(`[CSV-ARCHIVE] indexed ${records.length} CSVs | ISO extracted=${isoSuccessCount} | categories=${JSON.stringify(countsByCategory)}`);
} finally {
  try { rmSync(entryTs); rmSync(bundleMjs); } catch { /* ignore */ }
}
