/**
 * manifold_audit.mjs —— 非欧几里得度规空间映射审计（第十一道 CI 门，阶段 IV）
 *
 * 守护对象：core/manifold-mapping.ts（cylinder/torus/hyperbolic/metric 保形变形层）。
 * 核心不变量：
 *  - 拓扑保持：任意映射后网格开放边 = 0（水密继承）、三角数不变；
 *  - 定向保持：雅可比行列式 > 0（采样网格全域）、映射后符号体积 > 0；
 *  - 无退化：映射后最小三角形面积受控（无折叠/零面积）；
 *  - 周期对齐：cylinder 域两端映射到同一角度截面（θ 差 = 2π）；
 *  - 单位一致性：identity 恒等；
 *  - 脚本导出一致（G 段，2026-12-21）：Python 脚本的映射块与平台 mapPoint 逐点一致（mm ↔ wc 换算口径），
 *    MATLAB 脚本径向族口径同 Python（源码钉）。需 python3 + numpy。
 *  - 真 mm 半径（H 段，2026-12-23 R3-11）：界面 radius（mm）→ wc 域换算、防折叠下界、三处缺省值与滑块范围同源。
 *
 * 运行：node manifold_audit.mjs
 */

import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLATFORM = join(HERE, '../tpms-platform');

const BUNDLE = join(tmpdir(), 'tpms_manifold_audit_bundle.mjs');
{
  const entry = join(tmpdir(), `tpms_manifold_audit_entry_${process.pid}.ts`);
  writeFileSync(entry, [
    `export { mapGeometry, mapPoint, jacobianDet, radiusMmToWc, manifoldConfigInWc, manifoldMinRadiusWc, MANIFOLD_RADIUS_RANGE_MM, DEFAULT_MANIFOLD_RADIUS_MM } from ${JSON.stringify(join(PLATFORM, 'src/core/manifold-mapping.ts'))};`,
    `export { buildSurface } from ${JSON.stringify(join(PLATFORM, 'src/geometry/surface-nets.ts'))};`,
    `export { buildPythonScript, buildMatlabScript } from ${JSON.stringify(join(PLATFORM, 'src/export/script-exporter.ts'))};`,
    `export { DEFAULT_STATE } from ${JSON.stringify(join(PLATFORM, 'src/types.ts'))};`,
    `export type { ManifoldKind, ManifoldConfig } from ${JSON.stringify(join(PLATFORM, 'src/core/manifold-mapping.ts'))};`,
  ].join('\n'));
  const rolldown = join(PLATFORM, 'node_modules/.bin/rolldown' + (process.platform === 'win32' ? '.cmd' : ''));
  const r = spawnSync(`"${rolldown}" "${entry}" --format esm --file "${BUNDLE}"`, { shell: true, encoding: 'utf8' });
  if (r.status !== 0) { console.error('rolldown 打包失败:', r.stdout, r.stderr); process.exit(1); }
  try { rmSync(entry, { force: true }); } catch { /* 忽略 */ }
}
const { mapGeometry, mapPoint, jacobianDet, radiusMmToWc, manifoldConfigInWc, manifoldMinRadiusWc, MANIFOLD_RADIUS_RANGE_MM, DEFAULT_MANIFOLD_RADIUS_MM, buildSurface, buildPythonScript, buildMatlabScript, DEFAULT_STATE } = await import(pathToFileURL(BUNDLE));

let pass = 0, fail = 0;
const ok = (name, detail = '') => { pass++; console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`); };
const bad = (name, detail = '') => { fail++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); };

// ── 基网格：gyroid 固体网络，N=28（速度与代表性平衡）──
function baseMesh() {
  const bs = buildSurface({
    type: 'gyroid', iso: 0, periods: 2, resolution: 28, targetPorosity: 0.5,
    weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
    thickness: 1.0, gradientDir: 'z', customFormula: '',
    hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1, axis: 'x' },
    preview: false,
  });
  return bs;
}

/** 网格健康检查：开放边/退化三角/符号体积 */
function meshHealth(positions, indices) {
  const KM = 0;
  let maxV = 0;
  for (let i = 0; i < indices.length; i++) if (indices[i] > maxV) maxV = indices[i];
  const km = maxV + 1;
  const cnt = new Map();
  let degen = 0;
  let vol6 = 0;
  let minArea2 = Infinity;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
    // 面积²（叉积模的一半）
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nxx = uy * vz - uz * vy, nyy = uz * vx - ux * vz, nzz = ux * vy - uy * vx;
    const area2 = Math.sqrt(nxx * nxx + nyy * nyy + nzz * nzz);
    if (area2 < 1e-12) degen++;
    if (area2 < minArea2) minArea2 = area2;
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const tri = [indices[t], indices[t + 1], indices[t + 2]];
    for (let e = 0; e < 3; e++) {
      const u = tri[e], v = tri[(e + 1) % 3];
      const key = u < v ? u * km + v : v * km + u;
      cnt.set(key, (cnt.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const [, n] of cnt) if (n === 1) open++;
  return { open, degen, vol: vol6 / 6, minArea2 };
}

// ────────────────────────────── A. 单位一致性 ──────────────────────────────
console.log('\n[A] identity 恒等');
{
  const ctx = { half: Math.PI * 2 };
  const pts = [[1, 2, 3], [-4, 0.5, 2], [0, 0, 0]];
  let okAll = true;
  for (const [x, y, z] of pts) {
    const o = [0, 0, 0];
    mapPoint('identity', {}, ctx, x, y, z, o);
    if (Math.abs(o[0] - x) + Math.abs(o[1] - y) + Math.abs(o[2] - z) > 0) okAll = false;
  }
  okAll ? ok('identity 恒等映射') : bad('identity 有偏移');
}

// ────────────────────────────── B. 雅可比定向性（全域采样） ──────────────────────────────
console.log('\n[B] 雅可比行列式 > 0（无折叠）');
{
  const kinds = ['cylinder', 'torus', 'hyperbolic', 'metric'];
  const ctx = { half: Math.PI * 2 };
  const cfgOf = (kind) => kind === 'cylinder' ? { radius: 8.2 }
    : kind === 'torus' ? { radius: 15, tubeRatio: 0.55 }
    : kind === 'metric' ? { scale: 1.4, axis: 'z' } : { radius: 6 };
  for (const kind of kinds) {
    let minDet = Infinity;
    const S = 7;
    const cfg = cfgOf(kind);
    for (let i = 1; i < S; i++) for (let j = 1; j < S; j++) for (let k = 1; k < S; k++) {
      const x = -ctx.half + (2 * ctx.half) * i / S;
      const y = -ctx.half + (2 * ctx.half) * j / S;
      const z = -ctx.half + (2 * ctx.half) * k / S;
      const d = jacobianDet(kind, cfg, ctx, x, y, z);
      if (d < minDet) minDet = d;
    }
    minDet > 0
      ? ok(`${kind} det(J) > 0 全域（min=${minDet.toExponential(2)}）`)
      : bad(`${kind} 出现折叠（minDet=${minDet.toExponential(2)}）`);
  }
}

// ────────────────────────────── C. 网格拓扑保持（水密继承） ──────────────────────────────
console.log('\n[C] 映射后网格拓扑（水密继承 + 无退化）');
{
  const bs = baseMesh();
  const idx0 = bs.indices.slice();
  const triCount = bs.triCount;
  const kinds = ['cylinder', 'torus', 'hyperbolic', 'metric'];
  const ctx = { half: Math.PI * 2 };
  const cfgOf = (kind) => kind === 'cylinder' ? { radius: 8.2 }
    : kind === 'torus' ? { radius: 15, tubeRatio: 0.55 }
    : kind === 'metric' ? { scale: 1.4, axis: 'z' } : { radius: 6 };
  for (const kind of kinds) {
    const positions = bs.positions.slice();
    const indices = idx0.slice();
    mapGeometry(kind, cfgOf(kind), ctx, positions);
    const h = meshHealth(positions, indices);
    const volOk = h.vol > 0;
    const topOk = h.open === 0 && h.degen === 0;
    const sameTris = indices.length === idx0.length;
    if (topOk && volOk && sameTris) ok(`${kind} 水密 open=0 · 体积>0 · 三角数不变`, `vol=${h.vol.toFixed(1)} · ${triCount} tri`);
    else bad(`${kind} 拓扑破坏`, `open=${h.open} degen=${h.degen} vol=${h.vol.toFixed(1)} sameTris=${sameTris}`);
  }
  // 最小面积：映射后不应产生大量近零面积三角（阈值：总面积的1e-8量级检查退化数即可，上面已计）
}

// ────────────────────────────── D. cylinder 周期对齐 ──────────────────────────────
console.log('\n[D] cylinder 域两端周期对齐（θ 差 = 2π）');
{
  const ctx = { half: Math.PI * 2 };
  const y = 0.7, z = 1.3;
  const o1 = [0, 0, 0], o2 = [0, 0, 0];
  mapPoint('cylinder', { radius: 6 }, ctx, -ctx.half, y, z, o1);
  mapPoint('cylinder', { radius: 6 }, ctx, ctx.half, y, z, o2);
  // 两端 rad 相同、θ 差恰为 2π → (cosθ, sinθ) 相等
  const d = Math.abs(o1[0] - o2[0]) + Math.abs(o1[1] - o2[1]) + Math.abs(o1[2] - o2[2]);
  d < 1e-9
    ? ok('域两端映射到同一截面（零裂缝）', `Δ=${d.toExponential(1)}`)
    : bad('周期未对齐', `Δ=${d.toExponential(1)}`);
  // torus 同理（u 两端）
  const t1 = [0, 0, 0], t2 = [0, 0, 0];
  mapPoint('torus', { radius: 6, tubeRatio: 0.4 }, ctx, -ctx.half, 0.5, 0.3, t1);
  mapPoint('torus', { radius: 6, tubeRatio: 0.4 }, ctx, ctx.half, 0.5, 0.3, t2);
  const dt = Math.abs(t1[0] - t2[0]) + Math.abs(t1[1] - t2[1]) + Math.abs(t1[2] - t2[2]);
  // torus 的 y 也需对齐（v 两端）：v 差 2π → tube/ring 相同
  const t3 = [0, 0, 0], t4 = [0, 0, 0];
  mapPoint('torus', { radius: 6, tubeRatio: 0.4 }, ctx, 0.5, -ctx.half, 0.3, t3);
  mapPoint('torus', { radius: 6, tubeRatio: 0.4 }, ctx, 0.5, ctx.half, 0.3, t4);
  const dt2 = Math.abs(t3[0] - t4[0]) + Math.abs(t3[1] - t4[1]) + Math.abs(t3[2] - t4[2]);
  dt < 1e-6 && dt2 < 1e-6
    ? ok('torus u/v 两端周期对齐', `Δu=${dt.toExponential(1)} Δv=${dt2.toExponential(1)}`)
    : bad('torus 周期未对齐', `Δu=${dt.toExponential(1)} Δv=${dt2.toExponential(1)}`);
}

// ────────────────────────────── E. 三角形质量（退化硬门 + 薄片观测） ──────────────────────────────
console.log('\n[E] 映射后三角形质量（退化硬门 + 薄片观测）');
{
  const bs = baseMesh();
  const ctx = { half: Math.PI * 2 };
  const kinds = ['cylinder', 'torus', 'hyperbolic'];
  const cfgOf2 = (kind) => kind === 'cylinder' ? { radius: 8.2 }
    : kind === 'torus' ? { radius: 15, tubeRatio: 0.55 } : { radius: 6 };
  let worstMinAngle = Math.PI;
  let worstNormArea = Infinity; // area / max_edge² —— 尺度无关薄片度
  for (const kind of kinds) {
    const positions = bs.positions.slice();
    mapGeometry(kind, cfgOf2(kind), ctx, positions);
    for (let t = 0; t < bs.indices.length; t += 3) {
      const a = bs.indices[t] * 3, b = bs.indices[t + 1] * 3, c = bs.indices[t + 2] * 3;
      const P = [[positions[a], positions[a + 1], positions[a + 2]], [positions[b], positions[b + 1], positions[b + 2]], [positions[c], positions[c + 1], positions[c + 2]]];
      // 边长 + 面积（叉积范数 / 2）
      const e01 = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]];
      const e02 = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
      const e12 = [P[2][0] - P[1][0], P[2][1] - P[1][1], P[2][2] - P[1][2]];
      const cr = [e01[1] * e02[2] - e01[2] * e02[1], e01[2] * e02[0] - e01[0] * e02[2], e01[0] * e02[1] - e01[1] * e02[0]];
      const area2 = Math.hypot(...cr);
      const maxE = Math.max(Math.hypot(...e01), Math.hypot(...e02), Math.hypot(...e12));
      if (maxE > 0) worstNormArea = Math.min(worstNormArea, area2 / 2 / (maxE * maxE));
      for (let i = 0; i < 3; i++) {
        const p0 = P[i], p1 = P[(i + 1) % 3], p2 = P[(i + 2) % 3];
        const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        const e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
        const l1 = Math.hypot(...e1), l2 = Math.hypot(...e2);
        if (l1 > 0 && l2 > 0) {
          const dot = (e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2]) / (l1 * l2);
          worstMinAngle = Math.min(worstMinAngle, Math.acos(Math.max(-1, Math.min(1, dot))));
        }
      }
    }
  }
  // 【2026-09-11 重标定】硬门从绝对最小角 0.001 rad（0.057°，单一 R28/k2 薄片族标定、余量仅 ~22%）
  // 改为**尺度无关退化判据**：
  //   1) 归一化面积 area/max_edge² < 1e-12 —— 重合顶点/零面积三角，与映射尺度无关
  //   2) 最小角 < 1e-6 rad（≈0.00006°）—— 真正的数值退化下限（重合顶点恰为 0）
  // 薄片但合法的三角（历史实测 min≈0.07°）不再硬拦，只作观测值汇报——消除新案例误报风险。
  const degenerate = worstNormArea < 1e-12 || worstMinAngle < 1e-6;
  !degenerate
    ? ok('四类映射无退化三角（相对面积+最小角硬门）', `minAngle=${(worstMinAngle * 180 / Math.PI).toFixed(3)}° normArea=${worstNormArea.toExponential(2)}`)
    : bad('存在退化三角', `minAngle=${(worstMinAngle * 180 / Math.PI).toFixed(4)}° normArea=${worstNormArea.toExponential(2)}`);
}

// ────────────────────────────── F. 主线程缓存不变式 ──────────────────────────────
console.log('\n[F] 主线程缓存保持未映射规范几何');
{
  // 用与 applyGeometry 相同的“规范数组 + 渲染副本”流程做数值 round-trip：
  // 若错误地复用已映射数组，第二次 mapGeometry 会产生可观的二次形变。
  const bs = baseMesh();
  const ctx = { half: Math.PI * 2 };
  const cfg = { radius: 8.2 };
  const canonical = bs.positions.slice();
  const renderA = canonical.slice();
  mapGeometry('cylinder', cfg, ctx, renderA);
  const renderB = canonical.slice();
  mapGeometry('cylinder', cfg, ctx, renderB);
  let canonicalDrift = 0, replayDiff = 0, doubleMapDiff = 0;
  for (let i = 0; i < canonical.length; i++) {
    canonicalDrift = Math.max(canonicalDrift, Math.abs(canonical[i] - bs.positions[i]));
    replayDiff = Math.max(replayDiff, Math.abs(renderA[i] - renderB[i]));
  }
  const doubleMapped = renderA.slice();
  mapGeometry('cylinder', cfg, ctx, doubleMapped);
  for (let i = 0; i < renderA.length; i++) {
    doubleMapDiff = Math.max(doubleMapDiff, Math.abs(renderA[i] - doubleMapped[i]));
  }
  canonicalDrift === 0 && replayDiff < 1e-6 && doubleMapDiff > 1e-4
    ? ok('流形缓存 round-trip 不二次映射', `replay=${replayDiff.toExponential(1)} · double=${doubleMapDiff.toExponential(1)}`)
    : bad('流形缓存 round-trip 数值漂移', `canonical=${canonicalDrift} replay=${replayDiff} double=${doubleMapDiff}`);

  const mainSrc = readFileSync(join(PLATFORM, 'src/main.ts'), 'utf8');
  const begin = mainSrc.indexOf('function applyGeometry(');
  // 区间 = applyGeometry 函数本体（到其顶格闭合 `}`）。v1.5.0 P5 起其后的「Worker 回调」段已整体移入
  // controllers/build-orchestrator.ts，不再以段头注释定界；下方钉住的 6 处写法一字未变。
  const close = begin >= 0 ? mainSrc.indexOf('\n}', begin) : -1;
  const end = close >= 0 ? close + 2 : -1;
  const applySrc = begin >= 0 && end > begin ? mainSrc.slice(begin, end) : '';
  // 【R3-11】调用处先把界面 mm 半径换算到 wc 域（manifoldConfigInWc），再以 wc 配置调 mapGeometry——两行一并钉住
  const clonesCanonicalArrays = applySrc.includes('renderPositions = positions.slice();')
    && applySrc.includes('renderNormals = normals.slice();')
    && applySrc.includes('const manifoldWc = manifoldConfigInWc(manifold, currentMmPerWc(s0));')
    && applySrc.includes('mapGeometry(manifold.kind, manifoldWc, { half: Math.PI * s0.cellSize }, renderPositions);');
  const bindsMappedCopies = applySrc.includes("new THREE.Float32BufferAttribute(renderPositions, 3)")
    && applySrc.includes("new THREE.Float32BufferAttribute(renderNormals, 3)");
  clonesCanonicalArrays && bindsMappedCopies
    ? ok('applyGeometry 映射副本，Worker/LRU 原始数组不变')
    : bad('applyGeometry 可能原地污染 Worker/LRU 几何');
}

// ────────────────────────────── G. 脚本导出的映射块 = 平台映射 ──────────────────────────────
console.log('\n[G] Python 脚本导出的非欧度规映射块与平台 mapPoint 逐点一致（需 python3 + numpy）');
{
  // 平台口径：applyGeometry 在 wc 域（[-π·k, π·k]，k = 周期数）上映射，half = π·k；界面 radius 自 v1.5.0（R3-11）
  // 起为真实 mm，调用处经 manifoldConfigInWc 换算成 wc（radius ÷ mmPerWc）；导出时顶点 × mm/wc（= width_mm ÷ 2π·k）。
  // 脚本的 mesh.points 为 mm：须先 × 2π·k/width_mm 换回 wc，R0 同样 × K2R。
  // 【第三轮补做 2026-12-21】旧脚本 K2R = 2π/width_mm（域压成 [-π, π]）且 R0 再乘 K2R，cylinder/torus 的 half 还多乘了 K2R
  // （= 2π²，整圈卷曲只剩约 57°）——当时平台 radius 实为 wc 原值，脚本改为跟随；【R3-11】平台改真 mm 后脚本回到 R0 = radius × K2R。
  const mkState = (over) => ({
    type: 'gyroid', porosity: 60, cellSize: 2, thickness: 1, weights: [1, 1, 1, 1],
    structureMode: 'solid_network', containerShape: 'cube', gradientDir: 'z', endplateMm: 0,
    sliceAxis: 'z', sliceInvert: false,
    hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1, axis: 'x' },
    manifold: { kind: 'identity', radius: 15, scale: 1.4, axis: 'z' },
    gpuAccelerate: false, stress: { preset: 'none', strength: 0.5, anisotropy: 1.6 },
    hierarchical: { enabled: false, microType: 'diamond', frequency: 4, amplitude: 0.25 }, customFormula: '',
    ...over,
  });
  /** 截出脚本里的映射块（manifold_kind = … 到 mesh.points = P / K2R，含首尾行） */
  const blockOf = (script) => {
    const lines = script.split('\n');
    const a = lines.findIndex((l) => l.startsWith('manifold_kind = '));
    const b = lines.findIndex((l, i) => i > a && l.trim().startsWith('mesh.points = P / K2R'));
    if (a < 0 || b < 0) throw new Error('脚本映射块定位失败（script-exporter.ts 结构变化？）');
    return lines.slice(a, b + 1).join('\n');
  };
  const TAU = Math.PI * 2;
  const PARAMS = [[1, 1], [2, 10], [3, 3]]; // [周期数 k, 总宽 mm]：自动总宽（= k）与显式总宽 10 mm
  // cylinder/torus：radius 须大于域半宽（避免折叠，纯为对拍稳定）；界面状态不携带 tubeRatio，torus 管径系数恒为平台默认 0.4
  const kinds = [
    ['identity', (k) => ({ kind: 'identity', radius: 15 })],
    ['poincare', (k) => ({ kind: 'poincare', radius: 12 })],
    ['hyperbolic', (k) => ({ kind: 'hyperbolic', radius: 6 })],
    ['cylinder', (k) => ({ kind: 'cylinder', radius: k === 1 ? 15 : 40 })],
    ['torus', (k) => ({ kind: 'torus', radius: k === 1 ? 15 : 40 })],
    ['metric', (k) => ({ kind: 'metric', radius: 15, scale: 1.4, axis: 'z' })],
  ];
  const N = 7; // 每轴采样数（含边界）→ 343 点
  const work = join(tmpdir(), `tpms_manifold_audit_py_${process.pid}`);
  mkdirSync(work, { recursive: true });
  const py = process.platform === 'win32' ? 'python' : 'python3';
  let pyError = null;
  for (const [name, cfgOf] of kinds) {
    let maxRel = 0, points = 0;
    for (const [k, w] of PARAMS) {
      const manifold = cfgOf(k);
      const state = mkState({ cellSize: k, specimenSizeMm: w === k ? undefined : w, manifold });
      const script = buildPythonScript(state);
      if ((state.specimenSizeMm ?? state.cellSize) !== w) throw new Error('总宽口径变化：width_mm 应为显式总宽或周期数');
      const pts = [];
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let l = 0; l < N; l++) {
        pts.push([-w / 2 + (w * i) / (N - 1), -w / 2 + (w * j) / (N - 1), -w / 2 + (w * l) / (N - 1)]);
      }
      const ptsFile = join(work, 'pts.txt'), resFile = join(work, 'res.txt'), harness = join(work, 'harness.py');
      writeFileSync(ptsFile, pts.map((p) => p.map((v) => v.toExponential(16)).join(' ')).join('\n') + '\n');
      writeFileSync(harness, [
        'import numpy as np, types, sys',
        `cell_size = ${k}`,
        `width_mm = ${w}`,
        'pts = np.loadtxt(sys.argv[1])',
        'mesh = types.SimpleNamespace(points=pts.copy())',
        blockOf(script),
        "np.savetxt(sys.argv[2], np.asarray(mesh.points, dtype=float), fmt='%.15e')",
        '',
      ].join('\n'));
      const r = spawnSync(py, [harness, ptsFile, resFile], { encoding: 'utf8', timeout: 120_000 });
      if (r.status !== 0) { pyError = (r.stderr || r.stdout || String(r.error || '')).slice(0, 240); break; }
      const got = readFileSync(resFile, 'utf8').trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
      // 平台参考：wc = mm ÷ mmPerWc；radius（mm）经 manifoldConfigInWc 换算到 wc；mapPoint(kind, cfgWc, { half: π·k }, wc)；结果 × mmPerWc
      const mmPerWc = w / (TAU * k);
      const manifoldWc = manifoldConfigInWc(manifold, mmPerWc);
      const out = [0, 0, 0];
      let maxAbs = 0, maxRef = 0;
      pts.forEach((p, idx) => {
        mapPoint(manifold.kind, manifoldWc, { half: Math.PI * k }, p[0] / mmPerWc, p[1] / mmPerWc, p[2] / mmPerWc, out);
        for (let a = 0; a < 3; a++) {
          maxAbs = Math.max(maxAbs, Math.abs(out[a] * mmPerWc - got[idx][a]));
          maxRef = Math.max(maxRef, Math.abs(out[a] * mmPerWc));
        }
      });
      points += pts.length;
      maxRel = Math.max(maxRel, maxAbs / (maxRef || 1));
    }
    if (pyError) { bad(`${name}：脚本映射块 = 平台（逐点对拍）`, `python 执行失败（需 python3 + numpy）：${pyError}`); continue; }
    maxRel <= 1e-12
      ? ok(`${name}：脚本映射块 = 平台（${PARAMS.length} 组周期数/总宽 × ${points} 点逐点对拍）`, `maxRel=${maxRel.toExponential(1)}`)
      : bad(`${name}：脚本映射块 ≠ 平台`, `maxRel=${maxRel.toExponential(3)}（容差 1e-12）`);
  }
  rmSync(work, { recursive: true, force: true });
  // MATLAB 脚本只实现径向族（poincare/hyperbolic）：口径须与 Python 一致（R3-11：R0 = radius(mm) × K2R，只定义一次）。本门不执行 MATLAB（无解释器时仅源码钉）
  const ml = buildMatlabScript(mkState({ cellSize: 2, specimenSizeMm: 10, manifold: { kind: 'poincare', radius: 12 } }));
  const mlOk = ml.includes('K2R = 2 * pi * cell_size / width_mm;') && (ml.match(/R0 = 12 \* K2R;/g) ?? []).length === 1 && !/R0 = 12;/.test(ml);
  mlOk
    ? ok('MATLAB 脚本径向族口径同 Python（K2R = 2π·k/width_mm、R0 = radius(mm) × K2R 且只定义一次；源码钉）')
    : bad('MATLAB 脚本径向族口径与平台不一致', 'K2R / R0 写法回退');
}

// ────────────────────────────── H. 真 mm 半径（R3-11） ──────────────────────────────
console.log('\n[H] 界面 radius 为真实毫米（R3-11）：mm → wc 换算、防折叠下界、缺省值与滑块范围同源');
{
  const TAU = Math.PI * 2;
  // H1 换算自洽：R_wc × mmPerWc = R_mm，覆盖自动口径 / 显式总宽 / 外部容器（d/π）三种 mmPerWc
  const calibers = [['自动 k=3', 3 / TAU], ['显式 10 mm k=2', 10 / (TAU * 2)], ['外部容器 d=10.5', 10.5 / Math.PI]];
  let roundTripMax = 0;
  for (const [, mmPerWc] of calibers) for (const rMm of [1, 3, 15, 200]) roundTripMax = Math.max(roundTripMax, Math.abs(radiusMmToWc(rMm, mmPerWc) * mmPerWc - rMm));
  let threw = false;
  try { radiusMmToWc(3, 0); } catch { threw = true; }
  roundTripMax <= 1e-12 && threw
    ? ok(`radiusMmToWc 三种口径往返一致（max |R_wc·mmPerWc − R_mm| = ${roundTripMax.toExponential(1)}），mmPerWc ≤ 0 抛错`)
    : bad('radiusMmToWc 换算不自洽', `roundTrip=${roundTripMax} threw=${threw}`);
  // H2 整份配置换算：其余字段原样、radius 缺省取 DEFAULT_MANIFOLD_RADIUS_MM
  const cfgWc = manifoldConfigInWc({ kind: 'torus', tubeRatio: 0.55, scale: 2, axis: 'x' }, 0.5);
  const cfgDef = manifoldConfigInWc({ kind: 'cylinder' }, 0.25);
  cfgWc.radius === 6 && cfgWc.tubeRatio === 0.55 && cfgWc.scale === 2 && cfgWc.axis === 'x' && cfgWc.kind === 'torus' && cfgDef.radius === DEFAULT_MANIFOLD_RADIUS_MM / 0.25
    ? ok('manifoldConfigInWc 只换算 radius（tubeRatio / scale / axis / kind 原样），缺省半径取 DEFAULT_MANIFOLD_RADIUS_MM')
    : bad('manifoldConfigInWc 换算了不该动的字段或缺省半径不对', JSON.stringify([cfgWc, cfgDef]));
  // H3 防折叠下界（wc 域）：cylinder = half；torus = max(half/0.4, half/0.6) = 2.5·half；径向 / 度量族无约束
  const half = Math.PI * 4;
  const minCyl = manifoldMinRadiusWc('cylinder', { kind: 'cylinder', radius: 1 }, half);
  const minTor = manifoldMinRadiusWc('torus', { kind: 'torus', radius: 1 }, half);
  const minTor55 = manifoldMinRadiusWc('torus', { kind: 'torus', radius: 1, tubeRatio: 0.55 }, half);
  const othersFree = ['identity', 'hyperbolic', 'metric', 'poincare'].every((k) => manifoldMinRadiusWc(k, { kind: k, radius: 1 }, half) === null);
  // 下界处恰好折叠（rad = R − half ≤ 0）；略大于下界即安全
  const foldAtMin = minCyl - half <= 0 && minCyl * 1.001 - half > 0;
  Math.abs(minCyl - half) <= 1e-12 && Math.abs(minTor - 2.5 * half) <= 1e-12 && Math.abs(minTor55 - Math.max(half / 0.55, half / 0.45)) <= 1e-12 && othersFree && foldAtMin
    ? ok(`防折叠下界：cylinder = 域半宽（k=4：${minCyl.toFixed(3)} wc），torus = max(half/ratio, half/(1−ratio))（0.4：${minTor.toFixed(3)} wc；0.55：${minTor55.toFixed(3)} wc），其余族无约束`)
    : bad('防折叠下界与映射几何约束不一致', JSON.stringify({ minCyl, minTor, minTor55, othersFree }));
  // H4 缺省值与范围同源：DEFAULT_STATE.radius = DEFAULT_MANIFOLD_RADIUS_MM = 滑块 value = 3 mm；滑块 min/max = MANIFOLD_RADIUS_RANGE_MM；
  // mfr 钳制同范围；manifold-mapping 两处兜底（manifoldConfigInWc / mapPoint）都引用常量而非裸数字
  // （首跑即抓到兜底常量 6 mm 与界面缺省 3 mm 分叉——radius 缺失时会静默换出两倍半径）
  const html = readFileSync(join(PLATFORM, 'index.html'), 'utf8');
  const slider = /<input aria-label="弯曲半径 R \(mm\) ([\d.]+)" type="range" id="manifold-radius" min="(\d+)" max="(\d+)" value="([\d.]+)" step="([\d.]+)">/.exec(html);
  const urlSrc = readFileSync(join(PLATFORM, 'src/url-params.ts'), 'utf8');
  const mappingSrc = readFileSync(join(PLATFORM, 'src/core/manifold-mapping.ts'), 'utf8');
  const labelVal = /id="manifold-radius-value">([\d.]+)</.exec(html)?.[1];
  const fallbackCount = (mappingSrc.match(/\?\? DEFAULT_MANIFOLD_RADIUS_MM/g) ?? []).length;
  const fallbackPinned = fallbackCount === 2 && !/\?\? \d+\b[,)]/.test(mappingSrc);
  const defaultsOk = DEFAULT_STATE.manifold.radius === DEFAULT_MANIFOLD_RADIUS_MM && DEFAULT_MANIFOLD_RADIUS_MM === 3 && !!slider && Number(slider[4]) === 3 && Number(slider[1]) === 3
    && Number(slider[2]) === MANIFOLD_RADIUS_RANGE_MM.min && Number(slider[3]) === MANIFOLD_RADIUS_RANGE_MM.max && labelVal === '3.0'
    && urlSrc.includes("clamp(q.get('mfr'), MANIFOLD_RADIUS_RANGE_MM.min, MANIFOLD_RADIUS_RANGE_MM.max, 3)") && fallbackPinned;
  defaultsOk
    ? ok(`缺省 3 mm / 范围 ${MANIFOLD_RADIUS_RANGE_MM.min}–${MANIFOLD_RADIUS_RANGE_MM.max} mm 同源（types.ts DEFAULT_STATE、manifold-mapping 兜底 ×${fallbackCount}、index.html 滑块与读数、url-params mfr 钳制）`)
    : bad('radius 缺省值或范围不同源', JSON.stringify({ state: DEFAULT_STATE.manifold.radius, fallback: DEFAULT_MANIFOLD_RADIUS_MM, fallbackCount, fallbackPinned, slider: slider?.slice(1), labelVal }));
  // H5 界面运行时提示口径：main.ts 用 manifoldConfigInWc + manifoldMinRadiusWc 判定（mm 提示），滑块下限随设计抬高
  const mainSrc2 = readFileSync(join(PLATFORM, 'src/main.ts'), 'utf8');
  const uiOk = mainSrc2.includes('const minWc = manifoldMinRadiusWc(kind, cfgWc, Math.PI * s.cellSize);')
    && mainSrc2.includes('const minWc = manifoldMinRadiusWc(s.manifold?.kind ?? \'identity\', manifoldConfigInWc(s.manifold, mmPerWc), Math.PI * s.cellSize);')
    && !mainSrc2.includes("flashToast(`非欧映射：圆柱 R=${R.toFixed(1)} ≤ 域半宽");
  uiOk
    ? ok('防折叠提示与滑块动态下限走同一 mm→wc 口径（manifoldFoldWarning / syncManifoldRadiusBounds 源码钉）')
    : bad('防折叠提示口径回退', 'main.ts 未按 mm→wc 口径判定');
}

console.log(`\n== RESULT: ${pass} PASS / ${fail} FAIL ==`);
  if (pass < 26) { console.error('GUARD FAIL: 断言执行数 ' + pass + ' < 基线 26（恒真/集体跳过防护，2026-09-04 审查纳管；2026-12-21 补 G 段 6 条；2026-12-23 补 H 段 5 条）'); process.exit(1); }
process.exit(fail ? 1 : 0);
