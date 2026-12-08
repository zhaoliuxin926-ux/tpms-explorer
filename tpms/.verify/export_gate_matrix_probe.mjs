/**
 * export_gate_matrix_probe.mjs —— UI 导出门实测矩阵探针（26 族 × k=1..5，固体网络默认口径）
 *
 * 背景（agent_memory/progress.md 队列第 4 项）：
 *   main.ts 导出拦截卡的推荐文案此前硬编码了「Gyroid / Diamond 系（2026-10-24 导出门矩阵实测可产域）」，
 *   缺少机器可读的矩阵 JSON 产物。本探针使用与 main.ts handleExportInner 完全同源的
 *   hdResolution → solveIsoAnalytic → buildSurface → auditMeshIndices（失败按 k*32 ≤ RES_CAP_HD 升档重试）
 *   遍历全部 26 族 × k∈[1..5] × 典型 UI 孔隙率，输出：
 *     1) tpms/.verify/export_gate_matrix.json（完整逐案审计指标，供复核）
 *     2) tpms/tpms-platform/src/core/export-gate-matrix.json（精简运行时矩阵，供 blockCard 推荐派生）
 *
 * 运行（仓库根）：node tpms/.verify/export_gate_matrix_probe.mjs
 */
import { writeFileSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLATFORM = join(HERE, '../tpms-platform');

const BUNDLE = join(tmpdir(), `tpms_export_gate_probe_${process.pid}.mjs`);
const entry = join(tmpdir(), `tpms_export_gate_entry_${process.pid}.ts`);
try {
  const mods = [
    'src/geometry/surface-nets.ts:buildSurface',
    'src/geometry/buffer-pool.ts:globalBufferPool',
    'src/core/units.ts:hdResolution,RES_CAP_HD',
    'src/core/mesh-audit.ts:auditMeshIndices',
    'src/core/tpms-functions.ts:TPMS_FUNCTIONS,getTpmsFunction,getDefaultWeights',
    'src/core/porosity-solver.ts:solveIsoAnalytic',
  ];
  writeFileSync(entry, mods.map((m) => {
    const [f, names] = m.split(':');
    return `export { ${names} } from ${JSON.stringify(join(PLATFORM, f))};`;
  }).join('\n'));
  const rolldown = join(PLATFORM, 'node_modules/.bin/rolldown' + (process.platform === 'win32' ? '.cmd' : ''));
  if (!existsSync(rolldown)) { console.error('rolldown 不存在:', rolldown); process.exit(1); }
  const r = spawnSync(`"${rolldown}" "${entry}" --format esm --file "${BUNDLE}"`, { shell: true, encoding: 'utf8' });
  if (r.status !== 0) { console.error('rolldown 打包失败:', r.stdout, r.stderr); process.exit(1); }
} finally {
  rmSync(entry, { force: true });
}

const {
  buildSurface,
  globalBufferPool,
  hdResolution,
  RES_CAP_HD,
  auditMeshIndices,
  TPMS_FUNCTIONS,
  getTpmsFunction,
  getDefaultWeights,
  solveIsoAnalytic,
} = await import(pathToFileURL(BUNDLE));
rmSync(BUNDLE, { force: true });

const ESCALATE_PER_PERIOD = 32;
const PERIODS = [1, 2, 3, 4, 5];
const POROSITIES = [0.60, 0.75, 0.85];
const TYPES = Object.keys(TPMS_FUNCTIONS);

const bad = (a) => a.openEdges !== 0 || a.nonManifoldEdges !== 0 || a.degenTris !== 0;

function runExportGateCase(type, k, porosity) {
  const weights = getDefaultWeights(type);
  const fn = getTpmsFunction(type, '');
  const { iso } = solveIsoAnalytic(fn, porosity, weights, undefined, `ui:${type}:`);
  const hdR = hdResolution(type, 'solid_network', 'z', k);
  const baseParams = {
    type,
    iso,
    periods: k,
    resolution: hdR,
    targetPorosity: undefined,
    weights,
    structureMode: 'solid_network',
    containerShape: 'cube',
    thickness: 1.0,
    gradientDir: 'z',
    hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 },
    customFormula: '',
    preview: false,
  };

  let finalR = hdR;
  let escalated = false;
  globalBufferPool.reset();
  let res;
  try {
    res = buildSurface(baseParams, globalBufferPool);
  } catch (err) {
    return { type, k, porosity, initialR: hdR, finalR, escalated, pass: false, error: err instanceof Error ? err.message : String(err) };
  }
  let audit = auditMeshIndices(res.positions, res.indices);
  if (bad(audit)) {
    const escR = Math.min(RES_CAP_HD, Math.max(hdR, k * ESCALATE_PER_PERIOD));
    if (escR > hdR) {
      escalated = true;
      finalR = escR;
      globalBufferPool.reset();
      try {
        res = buildSurface({ ...baseParams, resolution: escR }, globalBufferPool);
        audit = auditMeshIndices(res.positions, res.indices);
      } catch (err) {
        return { type, k, porosity, initialR: hdR, finalR, escalated, pass: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  }
  return {
    type,
    k,
    porosity,
    initialR: hdR,
    finalR,
    escalated,
    pass: !bad(audit),
    openEdges: audit.openEdges,
    nonManifoldEdges: audit.nonManifoldEdges,
    degenTris: audit.degenTris,
    triCount: audit.triCount,
  };
}

const tStart = Date.now();
const detailed = [];
const families = {};

for (const type of TYPES) {
  const passByK = {};
  let maxSafeK = 0;
  let contiguous = true;
  for (const k of PERIODS) {
    let kOk = true;
    for (const p of POROSITIES) {
      const c = runExportGateCase(type, k, p);
      detailed.push(c);
      if (!c.pass) kOk = false;
    }
    passByK[String(k)] = kOk;
    if (kOk && contiguous) maxSafeK = k;
    else contiguous = false;
  }
  const passAllK = PERIODS.every((k) => passByK[String(k)]);
  families[type] = { passAllK, maxSafeK, passByK };
  const summary = PERIODS.map((k) => (passByK[String(k)] ? `k${k}:✓` : `k${k}:✗`)).join(' ');
  console.log(`${type.padEnd(11)} ${summary}  (maxSafeK=${maxSafeK})`);
}

const generatedAt = new Date().toISOString().slice(0, 10);
const fullPassTypes = TYPES.filter((t) => families[t].passAllK);
const partialPassTypes = TYPES.filter((t) => !families[t].passAllK && families[t].maxSafeK > 0);
const failAllTypes = TYPES.filter((t) => families[t].maxSafeK === 0);

const runtimeMatrix = {
  generatedAt,
  structureMode: 'solid_network',
  porosities: POROSITIES,
  periods: PERIODS,
  resCapHd: RES_CAP_HD,
  escalatePerPeriod: ESCALATE_PER_PERIOD,
  fullPassTypes,
  families,
};

const verifyOut = join(HERE, 'export_gate_matrix.json');
const coreOut = join(PLATFORM, 'src/core/export-gate-matrix.json');
writeFileSync(verifyOut, JSON.stringify({ ...runtimeMatrix, elapsedMs: Date.now() - tStart, cases: detailed }, null, 1) + '\n', 'utf8');
writeFileSync(coreOut, JSON.stringify(runtimeMatrix, null, 2) + '\n', 'utf8');

console.log(`\n=== 导出门矩阵扫描完成（${((Date.now() - tStart) / 1000).toFixed(1)}s，共 ${detailed.length} 案）===`);
console.log(`全 k(1..5) 通过 (${fullPassTypes.length}): ${fullPassTypes.join(', ')}`);
console.log(`部分 k 通过 (${partialPassTypes.length}): ${partialPassTypes.map((t) => `${t}≤k${families[t].maxSafeK}`).join(', ')}`);
console.log(`全 k 拒产 (${failAllTypes.length}): ${failAllTypes.join(', ')}`);
console.log(`产出：\n  ${verifyOut}\n  ${coreOut}`);
