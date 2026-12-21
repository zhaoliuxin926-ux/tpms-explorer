// node tpms/.verify/scale_consistency_check.mjs
// 尺度一致性回归矩阵（2026-12-20 显式尺寸与交付指标一致性修复任务书 S1c）。
//
// 缺陷背景：surface-nets 第 11 段的固相体积分子用 legacy 因子、分母用显式总宽因子，显式总宽 L≠周期数 k
// 时孔隙率被放大 (k/L)³（4 周期 10 mm 实测读 98.7%，真值 79.3%）；端板厚度与 mesh 容器指标同受污染。
// 本门禁钉住尺度不变量——同一 wc 几何只改总宽时：
//   孔隙率 / 相对密度 / E* 不变；A ∝ s²；V ∝ s³；Sv ∝ 1/s；K ∝ s²（s = 单胞 mm，自动模式 s=1）
// 并要求 正式网格（统一绕向后的体积）与导出 STL 的孔隙率一致。
//
// 分组：
//   A. 定向合成小样（orientSurface：整体内向 / 局部反向 / 多分量 / 内腔 / 三层嵌套 / 开放 / 非流形 / 退化 / 入参不变 / 幂等）
//   B. 固定 iso 矩阵：Gyroid/Diamond × cube/cylinder × k=2,4 × R=48,96 × 总宽{自动, k mm, 0.5k mm, 2.5k mm} = 64 组
//   C. 自动求根 + 割线校正矩阵：同 64 组，校正走主线程同款 core.secantCorrectPorosity
//   D. 复现行：旧 B（gyroid k4 R128，自动 vs 10 mm）、G60（gyroid k8 R96，8 mm vs 20 mm）
//   E. CLI 对拍：省略 mmPerWc 与传 legacy 因子逐位相同
//   F. CLI 拒产文案：圆柱容器如实说明成因（不单调、不收敛）、不笼统建议提高分辨率；立方体容器保持原文（各跑一次 scenario，样本写系统临时目录）
//   G. 割线校正行为钉：lidinoid/dd/dg 的四条基线结局（退出码 + 非流形边数）不因反馈口径切换而翻转（各跑一次 mesh）
// 验收线：孔隙率绝对差 ≤1e-8；E*/Es、E* 相对差 ≤1e-6；A/V/Sv/K 缩放相对差 ≤1e-6；网格 vs STL 孔隙率 ≤2e-5。
// 无效网格（开放边/非流形边非零）单独报告：不删除行、不计入通过数，其不变量违例同样列出。
// 环境变量：TPMS_SCALE_CSV=<路径> 写出完整矩阵 CSV；TPMS_SCALE_QUICK=1 时 B/C 只跑 R48（短回归，D 组照跑）。
// 零外部依赖（Node 内置模块 + 仓库 core-loader）；只读仓库，不写仓库文件。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const core = await import(pathToFileURL(path.join(ROOT, 'tpms/agent/core-loader.mjs')).href).then((m) => m.loadCore());
const QUICK = process.env.TPMS_SCALE_QUICK === '1';
const TAU = 2 * Math.PI;

let pass = 0;
const failures = [];
function check(name, fn) {
  try { fn(); pass++; console.log('PASS', name); }
  catch (e) {
    const msg = String(e?.message ?? e).split('\n').slice(0, 6).join(' ').replace(/\s+/g, ' ').trim().slice(0, 420);
    failures.push(name + ' — ' + msg.slice(0, 200)); console.log('FAIL', name, '—', msg);
  }
}
const f6 = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toExponential(3) : String(v));

// ───────────────── A. 定向合成小样 ─────────────────
/** 外向立方体（12 三角）；offset 为顶点索引偏移 */
function cubeTris(offset) {
  const F = [[0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4], [2, 6, 7], [2, 7, 3], [0, 4, 6], [0, 6, 2], [1, 3, 7], [1, 7, 5]];
  return F.flat().map((i) => i + offset);
}
function cubeVerts(cx, cy, cz, half) {
  const out = [];
  for (let i = 0; i < 8; i++) out.push(cx + ((i & 1) ? half : -half), cy + ((i & 2) ? half : -half), cz + ((i & 4) ? half : -half));
  return out;
}
/** 合成网格：cubes = [{c:[x,y,z], half, flip}] */
function buildCubes(cubes, extraTris = [], extraVerts = []) {
  const pos = [], idx = [];
  for (const c of cubes) {
    const off = pos.length / 3;
    pos.push(...cubeVerts(...c.c, c.half));
    const t = cubeTris(off);
    if (c.flip) for (let i = 0; i < t.length; i += 3) { const tmp = t[i + 1]; t[i + 1] = t[i + 2]; t[i + 2] = tmp; }
    idx.push(...t);
  }
  pos.push(...extraVerts);
  idx.push(...extraTris);
  const positions = new Float32Array(pos), indices = new Uint32Array(idx);
  return { positions, indices, orient: () => core.orientSurface(positions, positions.length / 3, indices, indices.length / 3), audit: (ix) => core.auditMeshIndices(positions, ix) };
}
const vol6 = (h) => 48 * h ** 3; // 立方体体积 (2h)³ × 6
const near = (a, b, rel = 1e-12) => Math.abs(a - b) <= rel * Math.max(Math.abs(a), Math.abs(b), 1e-300);

const A = 'A 定向';
check(`${A}：外向立方体原样通过（分量 1、闭合、零翻转、索引逐位不变）`, () => {
  const m = buildCubes([{ c: [0, 0, 0], half: 1 }]);
  const o = m.orient();
  assert.equal(o.components, 1); assert.equal(o.openEdges, 0); assert.equal(o.nonManifoldEdges, 0);
  assert.equal(o.flipped, 0); assert.ok(o.indices.every((v, i) => v === m.indices[i]));
  assert.ok(near(o.volume6, vol6(1)), `volume6=${o.volume6}`);
  const a = m.audit(o.indices); assert.deepEqual([a.openEdges, a.nonManifoldEdges, a.misorientedEdges], [0, 0, 0]);
});
check(`${A}：整体内向立方体被翻正（体积为正、输出与外向基准逐位相同）`, () => {
  const m = buildCubes([{ c: [3, -2, 5], half: 2, flip: true }]);
  const o = m.orient();
  assert.ok(near(o.volume6, vol6(2)), `volume6=${o.volume6}`);
  const ref = buildCubes([{ c: [3, -2, 5], half: 2 }]).orient();
  assert.ok(o.indices.every((v, i) => v === ref.indices[i]), '应翻成与外向基准逐位相同');
  assert.equal(o.indices.every((v, i) => v === m.indices[i]), false, '入参整体内向，输出必须有别于入参');
});
check(`${A}：局部反向三角被修正（定向错边归零、体积不变、输出与干净立方体逐位相同）`, () => {
  const clean = buildCubes([{ c: [0, 0, 0], half: 1 }]).orient().indices;
  for (const t of [0, 5, 11]) {
    const m = buildCubes([{ c: [0, 0, 0], half: 1 }]);
    const i = m.indices[t * 3 + 1]; m.indices[t * 3 + 1] = m.indices[t * 3 + 2]; m.indices[t * 3 + 2] = i;
    assert.equal(m.audit(m.indices).misorientedEdges, 3, '注入后应有 3 条定向错边');
    const o = m.orient();
    assert.ok(near(o.volume6, vol6(1)));
    assert.equal(m.audit(o.indices).misorientedEdges, 0);
    assert.ok(o.indices.every((v, i) => v === clean[i]), `三角 ${t}：输出应与干净立方体逐位相同`);
  }
});
check(`${A}：多连通分量逐分量取外向（两立方体其一整体反向 ⇒ 各翻各的、体积 = V1+V2）`, () => {
  const m = buildCubes([{ c: [0, 0, 0], half: 1 }, { c: [10, 0, 0], half: 2, flip: true }]);
  const o = m.orient();
  assert.equal(o.components, 2);
  assert.ok(near(o.volume6, vol6(1) + vol6(2)), `volume6=${o.volume6}`);
  const ref = buildCubes([{ c: [0, 0, 0], half: 1 }, { c: [10, 0, 0], half: 2 }]).orient();
  assert.ok(o.indices.every((v, i) => v === ref.indices[i]), '两分量应各自外向，与全外向基准逐位相同');
  assert.equal(m.audit(o.indices).misorientedEdges, 0);
});
check(`${A}：内腔按嵌套深度取负号（外边界 − 内腔；不得逐壳取绝对值求和）`, () => {
  const m = buildCubes([{ c: [0, 0, 0], half: 3 }, { c: [0.5, -0.25, 0.1], half: 1 }]); // 内腔原始绕向“外向”——对空腔是错的
  const o = m.orient();
  assert.equal(o.components, 2); assert.equal(o.nestingChecked, true);
  assert.ok(near(o.volume6, vol6(3) - vol6(1)), `volume6=${o.volume6}（逐壳绝对值求和会是 ${vol6(3) + vol6(1)}）`);
});
check(`${A}：三层嵌套奇偶取号（实体 − 空腔 + 空腔内实体）`, () => {
  const m = buildCubes([{ c: [0, 0, 0], half: 4 }, { c: [0, 0, 0], half: 3 }, { c: [0, 0, 0], half: 1 }]);
  const o = m.orient();
  assert.equal(o.components, 3);
  assert.ok(near(o.volume6, vol6(4) - vol6(3) + vol6(1)), `volume6=${o.volume6}`);
  // 内层实体原始给成内向：结果应相同（逐分量取外向后再按嵌套定号）
  const m2 = buildCubes([{ c: [0, 0, 0], half: 4 }, { c: [0, 0, 0], half: 3 }, { c: [0, 0, 0], half: 1, flip: true }]);
  assert.ok(near(m2.orient().volume6, vol6(4) - vol6(3) + vol6(1)));
});
check(`${A}：开放网格如实报告（开放边 3、不得视为闭合体积）`, () => {
  const m = buildCubes([{ c: [0, 0, 0], half: 1 }]);
  const idx = Array.from(m.indices.slice(3)); // 去掉 1 个三角
  const indices = new Uint32Array(idx);
  const o = core.orientSurface(m.positions, 8, indices, indices.length / 3);
  assert.equal(o.openEdges, 3); assert.equal(o.nonManifoldEdges, 0);
  assert.equal(o.openEdges === 0 && o.nonManifoldEdges === 0, false, '开放网格不得判为闭合');
});
check(`${A}：非流形边如实报告（一条边叠 3 个三角 ⇒ 非流形 3）`, () => {
  const m = buildCubes([{ c: [0, 0, 0], half: 1 }], [1, 5, 0]);
  const o = m.orient();
  assert.equal(o.openEdges, 0); assert.equal(o.nonManifoldEdges, 3);
  assert.equal(o.openEdges === 0 && o.nonManifoldEdges === 0, false, '非流形网格不得判为闭合');
});
check(`${A}：退化三角原样透传、不参与配对（闭合性不受影响）`, () => {
  const m = buildCubes([{ c: [0, 0, 0], half: 1 }], [0, 0, 1]);
  const o = m.orient();
  assert.equal(o.openEdges, 0); assert.equal(o.nonManifoldEdges, 0); assert.ok(near(o.volume6, vol6(1)));
  const T = o.indices.length / 3;
  assert.deepEqual([o.indices[(T - 1) * 3], o.indices[(T - 1) * 3 + 1], o.indices[(T - 1) * 3 + 2]], [0, 0, 1]);
});
check(`${A}：入参不被改写（positions/indices 逐字节相同）`, () => {
  const m = buildCubes([{ c: [0, 0, 0], half: 1 }, { c: [10, 0, 0], half: 1, flip: true }]);
  const p0 = Buffer.from(m.positions.buffer), i0 = Buffer.from(m.indices.buffer);
  const o = m.orient();
  assert.ok(Buffer.from(m.positions.buffer).equals(p0)); assert.ok(Buffer.from(m.indices.buffer).equals(i0));
  assert.notEqual(o.indices, m.indices, '应返回新数组');
});
check(`${A}：幂等（对已统一绕向的索引再运行 ⇒ 索引与体积逐位不变）`, () => {
  const m = buildCubes([{ c: [0, 0, 0], half: 3 }, { c: [0.5, 0, 0], half: 1 }, { c: [20, 0, 0], half: 1, flip: true }]);
  const o1 = m.orient(), o2 = core.orientSurface(m.positions, 11, o1.indices, o1.indices.length / 3);
  assert.equal(o2.flipped, 0); assert.equal(o2.volume6, o1.volume6);
  assert.ok(o2.indices.every((v, i) => v === o1.indices[i]));
});
check(`${A}：真实 TPMS 网格局部反向面片被修正（gyroid R32 k1：翻回数 = 注入数、错边归零、体积不变）`, () => {
  core.globalBufferPool.reset();
  const res = core.buildSurface({ type: 'gyroid', iso: -0.6, periods: 1, resolution: 32, targetPorosity: undefined, weights: core.getDefaultWeights('gyroid'), structureMode: 'solid_network', containerShape: 'cube', thickness: 1, gradientDir: 'z', customFormula: '', preview: false, hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 } }, core.globalBufferPool);
  const clean = core.orientSurface(res.positions, res.vertCount, res.indices, res.triCount);
  assert.equal(clean.openEdges + clean.nonManifoldEdges, 0);
  const idx = res.indices.slice();
  let injected = 0;
  for (let t = 0; t < res.triCount; t++) {
    const cx = (res.positions[idx[t * 3] * 3] + res.positions[idx[t * 3 + 1] * 3] + res.positions[idx[t * 3 + 2] * 3]) / 3;
    const cz = (res.positions[idx[t * 3] * 3 + 2] + res.positions[idx[t * 3 + 1] * 3 + 2] + res.positions[idx[t * 3 + 2] * 3 + 2]) / 3;
    // 以“x 最小、z 最大”角区为面片：取到少量相邻三角
    if (cx < -2.6 && cz > 2.2) { const tmp = idx[t * 3 + 1]; idx[t * 3 + 1] = idx[t * 3 + 2]; idx[t * 3 + 2] = tmp; injected++; }
  }
  assert.ok(injected >= 3 && injected <= 400, `注入面片三角数异常：${injected}`);
  assert.ok(core.auditMeshIndices(res.positions, idx).misorientedEdges > 0, '注入后应出现定向错边');
  const fixed = core.orientSurface(res.positions, res.vertCount, idx, res.triCount);
  assert.equal(fixed.flipped, injected);
  assert.equal(core.auditMeshIndices(res.positions, fixed.indices).misorientedEdges, 0);
  assert.ok(near(fixed.volume6, clean.volume6, 1e-9), `修正后体积 ${fixed.volume6} vs 干净网格 ${clean.volume6}`);
});

// ───────────────── B/C/D. 尺度矩阵 ─────────────────
function build(o) {
  core.globalBufferPool.reset();
  return core.buildSurface({
    type: o.type, iso: o.iso, periods: o.k, resolution: o.R, targetPorosity: o.target,
    weights: core.getDefaultWeights(o.type), structureMode: 'solid_network', containerShape: o.shape,
    thickness: 1, gradientDir: 'z', customFormula: '', preview: false,
    hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 },
    ...(o.mmPerWc !== undefined ? { mmPerWc: o.mmPerWc } : {}),
  }, core.globalBufferPool);
}
/** 导出 STL 的闭合体积（ Float32 三角直接发散求和；不做拓扑重建） */
function stlClosedVolume(buf) {
  const dv = new DataView(buf); const n = dv.getUint32(80, true); let v6 = 0;
  for (let t = 0; t < n; t++) {
    const o = 84 + t * 50 + 12;
    const ax = dv.getFloat32(o, true), ay = dv.getFloat32(o + 4, true), az = dv.getFloat32(o + 8, true);
    const bx = dv.getFloat32(o + 12, true), by = dv.getFloat32(o + 16, true), bz = dv.getFloat32(o + 20, true);
    const cx = dv.getFloat32(o + 24, true), cy = dv.getFloat32(o + 28, true), cz = dv.getFloat32(o + 32, true);
    v6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return v6 / 6;
}
/** 在已构建结果上量测全部指标（总宽 → 因子与界面 effectiveMmFactor 同源） */
function measure(o, res, extra = {}) {
  const factor = core.effectiveMmFactor(o.k, o.width);
  const L = TAU * factor;
  const env = o.shape === 'cylinder' ? Math.PI * L ** 3 / 4 : L ** 3;
  const stlVol = stlClosedVolume(core.buildBinarySTL(res.positions, res.indices, factor));
  const audit = core.auditMeshIndices(res.positions, res.indices);
  const pm = core.computePhysicsMetrics(o.type, res.porosityEstimate, res.surfaceArea, res.envelopeVolume, 'tc4', 'solid_network');
  return {
    section: o.section, type: o.type, shape: o.shape, k: o.k, R: o.R, width: o.width, s: L / o.k,
    iso: res.isoUsed, ...extra, tri: res.triCount, vert: res.vertCount,
    porosity: res.porosityEstimate, rawPorosity: 1 - res.rawIndexSolidFraction,
    stlPorosity: 1 - Math.abs(stlVol) / env,
    solidFraction: res.meshSolidFraction, meshClosed: res.meshClosed === true,
    open: audit.openEdges, nm: audit.nonManifoldEdges, degen: audit.degenTris,
    area: res.surfaceArea, env: res.envelopeVolume, envCheck: env,
    sv: res.svRatio, K: pm.permeability, E_Es: pm.gibsonAshbyE, E: pm.youngsModulusGPa,
  };
}
const isValid = (r) => r.meshClosed && r.open === 0 && r.nm === 0 && r.degen === 0 && r.solidFraction > 0 && r.solidFraction < 1;
/** row 相对 base（s=1 基准）的尺度不变量违例列表 */
function invariantViolations(base, row) {
  const s = row.s; const v = [];
  const rel = (name, a, b) => { if (!(Math.abs(a - b) / Math.max(Math.abs(b), 1e-300) <= 1e-6)) v.push(`${name} 相对差 ${f6((a - b) / Math.max(Math.abs(b), 1e-300))}`); };
  if (!(Math.abs(row.porosity - base.porosity) <= 1e-8)) v.push(`孔隙率差 ${f6(row.porosity - base.porosity)}`);
  rel('E*/Es', row.E_Es, base.E_Es); rel('E*', row.E, base.E);
  rel('A·s⁻²', row.area / s ** 2, base.area);
  rel('V包络·s⁻³', row.env / s ** 3, base.env);
  rel('V实体·s⁻³', row.solidFraction * row.env / s ** 3, base.solidFraction * base.env);
  rel('Sv·s', row.sv * s, base.sv);
  rel('K·s⁻²', row.K / s ** 2, base.K);
  if (!(Math.abs(row.porosity - row.stlPorosity) <= 2e-5)) v.push(`网格−STL 孔隙率差 ${f6(row.porosity - row.stlPorosity)}`);
  if (!(Math.abs(row.env - row.envCheck) / row.envCheck <= 1e-12)) v.push('包络体积与 L³/πL³/4 公式不符');
  return v;
}

const TYPES = ['gyroid', 'diamond'], SHAPES = ['cube', 'cylinder'], KS = [2, 4], RS = QUICK ? [48] : [48, 96];
const WIDTHS = [{ tag: 'auto', mult: null }, { tag: 'k', mult: 1 }, { tag: '0.5k', mult: 0.5 }, { tag: '2.5k', mult: 2.5 }];
const rows = []; // 全部行（含无效），供 CSV
const invalidRows = [];

/** 一组 4 档总宽：fixedIso 给定 ⇒ B 组；否则走自动求根 + 主线程同款割线校正 ⇒ C 组 */
function runGroup(section, type, shape, k, R, target, fixedIso) {
  const W = core.getDefaultWeights(type);
  const sol = core.solveIsoAnalytic(core.getTpmsFunction(type), target, W, null, `scale:${type}`);
  const out = [];
  for (const w of WIDTHS) {
    const width = w.mult === null ? null : +(w.mult * k).toFixed(10);
    const mmPerWc = core.effectiveMmFactor(k, width);
    let res, extra = {};
    if (fixedIso !== undefined) res = build({ type, shape, k, R, width, iso: fixedIso, target: undefined, mmPerWc });
    else {
      // 与 main.ts 精确校正同构：二分初值 → |err|>0.005 时一步割线（变差回退）
      res = build({ type, shape, k, R, width, iso: 0, target, mmPerWc });
      const store = new Map();
      const buildOnce = (iso) => { const r = build({ type, shape, k, R, width, iso, target: undefined, mmPerWc }); store.set(iso, r); return r; };
      const cor = core.secantCorrectPorosity(core.getTpmsFunction(type), target, res.isoUsed, sol.slope, buildOnce, W);
      extra = { rounds: cor.trace.length, corrected: cor.improved };
      res = store.get(cor.iso) ?? buildOnce(cor.iso);
    }
    const r = measure({ section, type, shape, k, R, width }, res, extra);
    r.widthTag = w.tag; r.group = `${type}/${shape}/k${k}/R${R}`;
    out.push(r); rows.push(r);
    if (!isValid(r)) invalidRows.push(r);
  }
  return out;
}
/** 组内断言：显式 k mm 与自动逐位相同；0.5k / 2.5k 满足尺度不变量 */
function judgeGroup(g) {
  const [auto, same, half, dbl] = g;
  const label = `${g[0].section} ${g[0].group}`;
  const allValid = g.every(isValid);
  check(`${label}：自动 与 显式 ${g[0].k} mm 逐位一致（孔隙率/A/包络/Sv/K/E*）`, () => {
    for (const key of ['porosity', 'area', 'env', 'sv', 'K', 'E_Es', 'E', 'solidFraction', 'iso']) {
      assert.ok(Object.is(same[key], auto[key]), `${key}: 自动 ${auto[key]} vs 显式 ${same[key]}`);
    }
    assert.ok(Object.is(same.s, 1) && Object.is(auto.s, 1), `s: ${auto.s} / ${same.s}`);
  });
  for (const r of [half, dbl]) {
    check(`${label}：总宽 ${r.width} mm（s=${r.s}）尺度不变量${allValid ? '' : '［含无效网格行］'}`, () => {
      const v = invariantViolations(auto, r);
      assert.deepEqual(v, [], `无效行：${!isValid(r) ? `开放 ${r.open} / 非流形 ${r.nm} / 退化 ${r.degen} / 闭合 ${r.meshClosed}；` : ''}${v.join('；')}`);
    });
  }
  if (!allValid) check(`${label}：自动基准行自身的不变量（无效网格单独报告）`, () => {
    const v = invariantViolations(auto, auto);
    assert.deepEqual(v, [], `开放 ${auto.open} / 非流形 ${auto.nm} / 退化 ${auto.degen} / 闭合 ${auto.meshClosed}；${v.join('；')}`);
  });
}

// B/C：64 组矩阵（quick：32 组）
for (const R of RS) for (const k of KS) for (const shape of SHAPES) for (const type of TYPES) {
  const iso = core.solveIsoAnalytic(core.getTpmsFunction(type), 0.6, core.getDefaultWeights(type), null, `scale:${type}`).iso;
  judgeGroup(runGroup('B-固定iso', type, shape, k, R, 0.6, iso));
  judgeGroup(runGroup('C-自动求根', type, shape, k, R, 0.6, undefined));
}
// D：复现行——旧 B（4 周期 / 目标 75% / R128）与 G60（8 周期 / 目标 60% / R96）
{
  const isoB = core.solveIsoAnalytic(core.getTpmsFunction('gyroid'), 0.75, core.getDefaultWeights('gyroid'), null, 'scale:gyroid').iso;
  judgeGroup(runGroup('D-固定iso', 'gyroid', 'cube', 4, 128, 0.75, isoB));
  judgeGroup(runGroup('D-自动求根', 'gyroid', 'cube', 4, 128, 0.75, undefined));
  const isoG = core.solveIsoAnalytic(core.getTpmsFunction('gyroid'), 0.6, core.getDefaultWeights('gyroid'), null, 'scale:gyroid').iso;
  const gFix = runGroup('D-固定iso', 'gyroid', 'cube', 8, 96, 0.6, isoG);
  const gAuto = runGroup('D-自动求根', 'gyroid', 'cube', 8, 96, 0.6, undefined);
  judgeGroup(gFix); judgeGroup(gAuto);
  // G60 交付参考设计 = 总宽 20 mm（2.5k）；自动行与 20 mm 行必须同孔隙率
  check('D G60：总宽 8 mm（自动）与 20 mm（参考设计）孔隙率/E* 一致', () => {
    const a = gAuto[0], d = gAuto[3];
    assert.ok(Math.abs(a.porosity - d.porosity) <= 1e-8, `${a.porosity} vs ${d.porosity}`);
    assert.ok(Math.abs(a.E - d.E) / d.E <= 1e-6, `E* ${a.E} vs ${d.E}`);
    // 自动求根的割线反馈量含 mm 换算的浮点末位：iso 允许 1e-12 级差异（孔隙率不变量仍按 1e-8 钉）
    assert.ok(Math.abs(a.iso - d.iso) <= 1e-12, `iso ${a.iso} vs ${d.iso}`);
  });
}
// CLI 对拍：不传 mmPerWc（CLI buildOnce 口径）与传 legacy 因子逐位相同
check('E CLI 对拍：省略 mmPerWc 与传 legacy 因子（自动模式）结果逐位相同', () => {
  const a = build({ type: 'gyroid', shape: 'cube', k: 2, R: 48, iso: -0.6, target: undefined });
  const b = build({ type: 'gyroid', shape: 'cube', k: 2, R: 48, iso: -0.6, target: undefined, mmPerWc: core.wcToMmFactor(2) });
  for (const key of ['porosityEstimate', 'meshSolidFraction', 'rawIndexSolidFraction', 'surfaceArea', 'envelopeVolume', 'svRatio', 'meshClosed']) {
    assert.ok(Object.is(a[key], b[key]), `${key}: ${a[key]} vs ${b[key]}`);
  }
});

// F. CLI 拒产文案（2026-12-20 S4）：圆柱容器的非流形边来自容器壁折痕，是否出现取决于等值面与网格对齐，
// 随分辨率不单调、不收敛——拒产时如实说明成因，不笼统建议“提高 resolution”（暗示单调收敛）；立方体容器的原文保持不变。
// 立方体用例与 schema_check 的 fcks R48 拒产钉同参数（默认周期数）。
{
  const tmp = mkdtempSync(path.join(tmpdir(), 'tpms-scale-cli-'));
  const scenario = (design) => {
    const d = path.join(tmp, 'd.json');
    writeFileSync(d, JSON.stringify({ material: 'tc4', mode: 'solid_network', resolution: 48, out: path.join(tmp, 'o'), ...design }));
    return spawnSync(process.execPath, [path.join(ROOT, 'tpms/agent/tpms.mjs'), 'scenario', '--design', d], { encoding: 'utf8', timeout: 240_000, maxBuffer: 64 << 20 });
  };
  let cyl, cube;
  try {
    cyl = scenario({ type: 'gyroid', porosity: 0.75, container: 'cylinder', periods: 2 });
    cube = scenario({ type: 'fcks', porosity: 0.6, container: 'cube' });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  check('F CLI 圆柱拒产文案：退出 3，如实说明成因（不单调、不收敛），不笼统建议提高分辨率', () => {
    assert.equal(cyl.status, 3, `exit=${cyl.status} ${(cyl.stderr || '').slice(-160)}`);
    assert.match(cyl.stderr, /水密门未过/);
    assert.match(cyl.stderr, /圆柱容器/);
    assert.match(cyl.stderr, /不单调|不收敛/);
    assert.doesNotMatch(cyl.stderr, /建议提高 resolution/);
  });
  check('F CLI 立方体拒产文案保持原文（仍建议提高分辨率）', () => {
    assert.equal(cube.status, 3, `exit=${cube.status} ${(cube.stderr || '').slice(-160)}`);
    assert.match(cube.stderr, /建议提高 resolution/);
  });
}

// G. 割线校正反馈口径的行为钉（2026-12-20）：反馈量在闭合网格取统一绕向后体积、非闭合网格保持定向前口径
// （core.correctionFeedback，CLI / 主线程 / secantCorrectPorosity 共用）。若一律改用定向后口径，这四条基线
// 结局会翻转：lidinoid / dg R48 由拒产变成交付偏离目标 6–16pp 的网格，dd R48 由可产变拒产。
// 各走一次 CLI mesh（与 schema_check 的钉同参数、默认周期数），结局与非流形边数须与修复前一致。
{
  const tmp = mkdtempSync(path.join(tmpdir(), 'tpms-scale-cli-'));
  const mesh = (args) => spawnSync(process.execPath, [path.join(ROOT, 'tpms/agent/tpms.mjs'), 'mesh', ...args, '--json', '--out', path.join(tmp, 'o.stl')], { encoding: 'utf8', timeout: 600_000, maxBuffer: 256 << 20 });
  const pins = [['lidinoid', '0.7', '48', 3, 28512], ['lidinoid', '0.75', '96', 3, 10368], ['dd', '0.6', '48', 0, 0], ['dg', '0.6', '48', 3, 18354]];
  const ran = {};
  try {
    for (const [type, p, R] of pins) ran[`${type}|${p}|${R}`] = mesh(['--type', type, '--porosity', p, '--resolution', R]);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  for (const [type, p, R, exit, nm] of pins) {
    const r = ran[`${type}|${p}|${R}`];
    let j = null; try { j = JSON.parse(r.stdout); } catch { /* 拒产路径 stdout 可能为空 */ }
    check(`G 割线校正行为钉 ${type} p${p} R${R}：退出 ${exit}、非流形边 ${nm}（与修复前一致）`, () => {
      assert.equal(r.status, exit, `exit=${r.status} ${(r.stderr || '').slice(-160)}`);
      assert.equal(j?.lastAuditCounts?.nonManifoldEdges, nm, '非流形边数');
    });
  }
}

// ───────────────── 汇总与 CSV ─────────────────
const validRows = rows.filter(isValid);
const perSection = {};
for (const r of rows) { const s = (perSection[r.section] ??= { rows: 0, valid: 0 }); s.rows++; if (isValid(r)) s.valid++; }
console.log('\n尺度矩阵行数：', Object.entries(perSection).map(([k, v]) => `${k} ${v.valid}/${v.rows} 有效`).join('｜'), `（QUICK=${QUICK}）`);
console.log(`孔隙率最大绝对差（相对各组自动基准）：${f6(Math.max(0, ...rows.filter((r) => r.widthTag !== 'auto').map((r) => Math.abs(r.porosity - rows.find((b) => b.group === r.group && b.section === r.section && b.widthTag === 'auto').porosity))))}`);
console.log(`网格−STL 孔隙率最大绝对差（有效行）：${f6(Math.max(0, ...validRows.map((r) => Math.abs(r.porosity - r.stlPorosity))))}`);
if (invalidRows.length) {
  console.log(`\n无效网格行（单独报告，${invalidRows.length} 行，不计入通过数）：`);
  for (const r of invalidRows) console.log(`  ${r.section} ${r.group} 总宽 ${r.widthTag}：开放 ${r.open} / 非流形 ${r.nm} / 退化 ${r.degen} / meshClosed ${r.meshClosed}；孔隙率 ${r.porosity.toFixed(6)}，STL ${r.stlPorosity.toFixed(6)}；不变量违例：${invariantViolations(rows.find((b) => b.group === r.group && b.section === r.section && b.widthTag === 'auto'), r).join('；') || '无'}`);
}
const bRow = rows.find((r) => r.section === 'D-自动求根' && r.group === 'gyroid/cube/k4/R128' && r.width === 10);
if (bRow) console.log(`\n旧 B 复现（gyroid k4 R128 目标 75%，总宽 10 mm）：孔隙率 ${(bRow.porosity * 100).toFixed(4)}%，E*/Es ${bRow.E_Es.toFixed(6)}，E* ${bRow.E.toFixed(4)} GPa，STL ${(bRow.stlPorosity * 100).toFixed(4)}%`);
if (process.env.TPMS_SCALE_CSV) {
  const cols = ['section', 'group', 'type', 'shape', 'k', 'R', 'widthTag', 'width', 's', 'iso', 'rounds', 'corrected', 'tri', 'vert', 'porosity', 'rawPorosity', 'stlPorosity', 'solidFraction', 'meshClosed', 'open', 'nm', 'degen', 'area', 'env', 'sv', 'K', 'E_Es', 'E', 'valid', 'violations'];
  const csv = [cols.join(',')];
  for (const r of rows) {
    const base = r.widthTag === 'auto' ? r : rows.find((b) => b.group === r.group && b.section === r.section && b.widthTag === 'auto');
    const flat = { ...r, valid: isValid(r) ? 'yes' : 'no', violations: invariantViolations(base, r).join('; ').replace(/,/g, ' ') };
    csv.push(cols.map((c) => { const v = flat[c]; return v === undefined || v === null ? '' : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toPrecision(17)) : String(v); }).join(','));
  }
  mkdirSync(path.dirname(path.resolve(process.env.TPMS_SCALE_CSV)), { recursive: true });
  writeFileSync(process.env.TPMS_SCALE_CSV, csv.join('\n') + '\n');
  console.log(`\n矩阵 CSV 已写出：${path.resolve(process.env.TPMS_SCALE_CSV)}（${rows.length} 行）`);
}
console.log(`\n${failures.length ? '❌' : '✅'} 尺度一致性回归：${pass} 通过 / ${failures.length} 失败`);
for (const f of failures) console.log('  FAIL', f);
process.exit(failures.length ? 1 : 0);
