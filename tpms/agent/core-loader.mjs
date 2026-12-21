// core-loader.mjs —— 在 Node 中加载平台 TS 核心（tpms/agent 专用）
//
// 与 .verify/evaluator_check.mjs 同款 rolldown 临时 bundle 模式：
// TS 源码是无扩展名相对导入，Node 原生 type-stripping 无法解析，
// 须经 rolldown 打包成单文件 ESM 后动态 import。
//
// 【2026-09-25】源码 mtime 指纹缓存：CLI 短命令冷启动不再每次全量 rolldown
// （此前每条命令都付秒级打包税）。源码或导出清单变更时指纹变化自动重建。
import { writeFileSync, rmSync, existsSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLATFORM = join(HERE, '../tpms-platform');
const SRC_ROOT = join(PLATFORM, 'src');

/**
 * 构建 rolldown 入口源码（导出符号清单单源）。
 * bundle-core.mjs 与 loadCore() 实时编译共用本函数，严禁手抄第二份清单。
 * @param {string} platformRoot 绝对路径 tpms-platform/
 */
export function buildCoreEntryCode(platformRoot = PLATFORM) {
  const p = platformRoot;
  return [
    `export { getTpmsFunction, getDefaultWeights } from ${JSON.stringify(join(p, 'src/core/tpms-functions.ts'))};`,
    `export { porAnalytic, solveIsoAnalytic, secantCorrectPorosity, correctionFeedback, resetPorosityRng, fieldRange } from ${JSON.stringify(join(p, 'src/core/porosity-solver.ts'))};`,
    `export { gibsonAshby, plateauStress, getAnisotropy, BASE_MODULUS, BASE_YIELD_STRENGTH } from ${JSON.stringify(join(p, 'src/physics/gibson-ashby.ts'))};`,
    `export { buildSurface } from ${JSON.stringify(join(p, 'src/geometry/surface-nets.ts'))};`,
    // 【2026-12-20 尺度一致性批】统一绕向纯几何模块 + 物理指标（尺度矩阵/交付验收回归直接消费）
    `export { orientSurface } from ${JSON.stringify(join(p, 'src/geometry/mesh-orientation.ts'))};`,
    `export { computePhysicsMetrics } from ${JSON.stringify(join(p, 'src/physics/gibson-ashby.ts'))};`,
    `export { buildPeriodicSurface } from ${JSON.stringify(join(p, 'src/geometry/periodic-surface.ts'))};`,
    `export { globalBufferPool } from ${JSON.stringify(join(p, 'src/geometry/buffer-pool.ts'))};`,
    `export { wcToMmFactor, wcToMmFactorByWidth, effectiveMmFactor, containerMmPerWc, containerVolumeMm3, resolveMmPerWc } from ${JSON.stringify(join(p, 'src/core/units.ts'))};`,
    `export { auditMeshIndices } from ${JSON.stringify(join(p, 'src/core/mesh-audit.ts'))};`,
    `export { computeMeshSDF, checkMesh, parseSTL, closestPtTriangle, fingerprintBytes } from ` + JSON.stringify(join(p, 'src/geometry/mesh-container.ts')) + `;
  export { buildBinarySTL } from ${JSON.stringify(join(p, 'src/export/stl-exporter.ts'))};`,
    `export { buildVoxelModel } from ${JSON.stringify(join(p, 'src/export/voxel-model.ts'))};`,
    `export { buildOpenfoamPolyMesh, buildStoredZip } from ${JSON.stringify(join(p, 'src/export/openfoam-polymesh-exporter.ts'))};`,
    `export { directSlice, buildSliceSvg, buildCliFormat } from ${JSON.stringify(join(p, 'src/export/direct-slicer.ts'))};`,
    `export { auditOverhang, searchBuildOrientation } from ${JSON.stringify(join(p, 'src/physics/printability-audit.ts'))};`,
    `export { forchheimerTwoPoint } from ${JSON.stringify(join(p, 'src/physics/forchheimer.ts'))};`,
    `export { marchingTetrahedra } from ${JSON.stringify(join(p, 'src/geometry/marching-tetrahedra.ts'))};`,
    `export { radialGradTransform, schwarzPPhase, radialGradThresholdAt } from ${JSON.stringify(join(p, 'src/core/radial-grad.ts'))};`,
    `export { buildRegionField, buildRegionMesh } from ${JSON.stringify(join(p, 'src/geometry/region-mesh.ts'))};`,
    `export { regionWeight } from ${JSON.stringify(join(p, 'src/core/region-grad.ts'))};`,
    `export { buildCaseFiles } from ${JSON.stringify(join(p, 'src/export/openfoam-case-template.ts'))};`,
    `export { buildAbaqusInp } from ${JSON.stringify(join(p, 'src/export/abaqus-inp-exporter.ts'))};`,
  ].join('\n');
}

/** 按需导出的核心符号清单（与 buildCoreEntryCode() 同源） */
export const CORE_EXPORTS = buildCoreEntryCode();

/** 递归收集 src 下 .ts 文件的 path:mtimeMs:size，供指纹计算 */
function collectSrcFingerprints(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      collectSrcFingerprints(p, out);
    } else if (e.isFile() && e.name.endsWith('.ts')) {
      const st = statSync(p);
      out.push(`${p}:${st.mtimeMs}:${st.size}`);
    }
  }
  out.sort();
  return out;
}

/** 源码 + 导出清单指纹；变更即失效缓存 */
function sourceFingerprint() {
  const h = createHash('sha1');
  h.update(CORE_EXPORTS);
  for (const line of collectSrcFingerprints(join(PLATFORM, 'src'))) h.update(line);
  // package.json 依赖变更（如 rolldown 版本）也应触发重建
  try {
    h.update(readFileSync(join(PLATFORM, 'package.json')));
  } catch { /* 忽略 */ }
  return h.digest('hex').slice(0, 16);
}

/** 解析预编译单文件核心（独立打包态 / TPMS_PREBUNDLED_CORE） */
export function resolvePrebundledCore() {
  const envPath = process.env.TPMS_PREBUNDLED_CORE;
  if (envPath && existsSync(envPath)) return envPath;
  const sibling = join(HERE, 'tpms-core.bundle.mjs');
  const srcExists = existsSync(SRC_ROOT);
  if (existsSync(sibling) && !srcExists) return sibling;
  return null;
}

export async function loadCore() {
  // 独立打包态：优先预编译单文件，零 rolldown 编译税
  const prebundled = resolvePrebundledCore();
  if (prebundled) {
    return import(pathToFileURL(prebundled));
  }

  const fp = sourceFingerprint();
  const BUNDLE = join(tmpdir(), `tpms_agent_core_${fp}.mjs`);
  if (existsSync(BUNDLE)) {
    return import(pathToFileURL(BUNDLE));
  }

  const entry = join(tmpdir(), `tpms_agent_core_entry_${fp}.ts`);
  writeFileSync(entry, CORE_EXPORTS);
  // rolldown 是 vite 8 的传递依赖（npm 提升至 tpms-platform/node_modules/.bin）；
  // Windows 下是 .cmd shim，其余平台是无扩展名可执行 shim
  const bin = join(PLATFORM, `node_modules/.bin/rolldown${process.platform === 'win32' ? '.cmd' : ''}`);
  const r = spawnSync(`"${bin}" "${entry}" --format esm --file "${BUNDLE}"`, { shell: true, encoding: 'utf8' });
  try { rmSync(entry, { force: true }); } catch { /* 忽略 */ }
  if (r.status !== 0) {
    try { rmSync(BUNDLE, { force: true }); } catch { /* 忽略 */ }
    throw new Error(
      'rolldown 打包失败（先确认已执行: cd tpms/tpms-platform && npm install）:\n' + (r.stdout || '') + (r.stderr || '')
    );
  }
  return import(pathToFileURL(BUNDLE));
}
