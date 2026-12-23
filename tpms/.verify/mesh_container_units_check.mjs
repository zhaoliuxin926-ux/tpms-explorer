// node tpms/.verify/mesh_container_units_check.mjs
// 外部 STL 容器尺度矩阵（2026-12-20 第三轮任务书 T1「外部容器尺度贯通」）。
//
// 缺陷背景：Surface Nets 顶点在 wc 域 [-π,π]，容器 SDF 在 phys 域 [-1,1]，wc = phys × π。
// 修复前所有导出分支直接乘 domain.scale（= d，mm/phys），20 mm 立方壳导出成约 63 mm（π 倍）；
// buildSurface 内部又强制用 periods/(2π) 算指标、包络取 volumePhys × (periods/2)³（54.9 mm³，实为 8000 mm³）。
//
// 本门禁钉住（判据在第三轮目录 ACCEPTANCE.md 预设，不事后放宽）：
//   尺度入口   mm/wc = d/π（d = 最长轴半宽 / 0.95）；包络 = volumePhys × d³ = 原容器体积（相对差 ≤1e-6）
//   物理尺寸   20 mm 立方壳每轴 |跨度 − 20| ≤ 0.5 mm，且顶点不超出容器（独立读回，不把顶点拉伸到盒边）
//   序列化     同一网格：内存顶点 × 因子 vs 二进制 STL，每轴跨度 ≤1e-4 mm；孔隙率差 ≤2e-5
//   尺度不变量 同一归一几何 10/20/40 mm：孔隙率、E*/Es 相对差 ≤1e-6；A ∝ s²、V ∝ s³、Sv ∝ 1/s、K ∝ s²（≤1e-5）
//   非盒形     球壳：原壳独立积分 = 包络；导出顶点不超出球面
//   负例       开口壳 / 缺尺度 / 无效尺度 / 尺度与 SDF 不同源 / 人为 π 倍缩放 / CLI 互斥参数——必须被拒或被独立核对报错
//   既有约定   CLI slice 与 cfd-polyMesh 的 mm 口径 = voxel 域全宽 periods mm（兼容路径，默认未改）：读回并核对披露字段
//   显式开关   CLI slice / mesh --cfd-polyMesh 加 --physical-scale container → 容器原文件毫米尺度（域全宽 2d）；几何不变（2026-12-21 补做批）
//   D4 告警    外部容器未显式给 --physical-scale：默认行为不变，但 stderr 单行告警并列出两种域全宽、引导 --physical-scale container；
//              stdout 仍为纯 JSON；显式 periods / container 不告警（2026-12-23 v1.5.0）
//
// 分组：A 尺度入口（纯函数）｜B CLI 三组 20 mm 正例（真实命令 + 读回 STL/JSON）｜C 10/20/40 缩放族（进程内构建 + 读回 STL）
//       ｜D R96 对照｜E 长方体 / 平移副本 / 球壳｜F 负例｜G CLI slice / cfd-polyMesh 尺度来源读回
// 环境变量：TPMS_CONTAINER_CSV=<路径> 写出逐例 CSV；TPMS_CONTAINER_QUICK=1 只跑 A/B/C(k4,R64)/F（短回归）。
// 样本在系统临时目录生成；零外部依赖（Node 内置模块 + 仓库 core-loader）；只读仓库，不写仓库文件。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readLocalEntries } from './stored_zip_fixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = path.join(ROOT, 'tpms/agent/tpms.mjs');
const core = await import(pathToFileURL(path.join(ROOT, 'tpms/agent/core-loader.mjs')).href).then((m) => m.loadCore());
const QUICK = process.env.TPMS_CONTAINER_QUICK === '1';
const CSV = process.env.TPMS_CONTAINER_CSV;
const TMP = mkdtempSync(path.join(tmpdir(), 'tpms-container-units-'));
const SIZE_TOL_20MM = 0.5;        // 预设判据：20 mm 立方壳每轴 ≤0.5 mm；其它尺寸按同一归一化判据缩放
const R3_2_TIGHT_TOL_20MM = 0.15; // 【R3-2 收窄判据】壁面外凸消除后 20 mm 立方壳每轴 |跨度−20| ≤0.15 mm（实测 ≤0.03 mm）
const SERIAL_TOL_MM = 1e-4;       // 预设判据：同一网格序列化每轴跨度 ≤1e-4 mm
const POROSITY_TOL = 2e-5;        // 预设判据：网格 vs STL 孔隙率 ≤2e-5
const TYPE = 'gyroid';
const MATERIAL = 'tc4';
const PF = 0.75;

let pass = 0;
const failures = [];
function check(name, fn) {
  try { fn(); pass++; console.log('PASS', name); }
  catch (e) {
    const msg = String(e?.message ?? e).split('\n').slice(0, 6).join(' ').replace(/\s+/g, ' ').trim().slice(0, 420);
    failures.push(name + ' — ' + msg.slice(0, 200)); console.log('FAIL', name, '—', msg);
  }
}
const rel = (a, b) => (b === 0 ? Math.abs(a) : Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300));
const f = (v, d = 6) => (typeof v === 'number' && Number.isFinite(v) ? +v.toFixed(d) : String(v));

// ───────────── 样本生成（独立于平台：手写二进制 STL）─────────────
function stlFromTris(tris) {
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => {
    const p = 84 + 50 * i;
    const u = t[1].map((v, a) => v - t[0][a]), v = t[2].map((v, a) => v - t[0][a]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const ln = Math.hypot(...n) || 1;
    for (let a = 0; a < 3; a++) {
      buf.writeFloatLE(n[a] / ln, p + 4 * a);
      for (let j = 0; j < 3; j++) buf.writeFloatLE(t[j][a], p + 12 + 12 * j + 4 * a);
    }
  });
  return buf;
}
/** 外向盒壳（每面 2 三角）；skipFace 去掉一个面 → 开口坏壳 */
function boxTris(hx, hy, hz, c = [0, 0, 0], skipFace = -1) {
  const P = (sx, sy, sz) => [c[0] + sx * hx, c[1] + sy * hy, c[2] + sz * hz];
  const quads = [
    [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]],
    [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]],
    [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]],
    [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]],
    [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]],
    [[-1, -1, -1], [-1, 1, -1], [1, 1, -1], [1, -1, -1]],
  ];
  const tris = [];
  quads.forEach((q, qi) => {
    if (qi === skipFace) return;
    const [a, b, c2, d] = q.map((s) => P(...s));
    tris.push([a, b, c2], [a, c2, d]);
  });
  return tris;
}
/** 确定性 icosphere（细分 sub 次），外接尺寸：最大坐标分量归一到 half */
function icosphereTris(sub, half) {
  const t = (1 + 5 ** 0.5) / 2;
  const verts = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < sub; s++) {
    const nf = []; const cache = {};
    const mid = (a, b) => { const k = Math.min(a, b) + ',' + Math.max(a, b);
      if (!(k in cache)) { const va = verts[a], vb = verts[b]; verts.push([(va[0] + vb[0]) / 2, (va[1] + vb[1]) / 2, (va[2] + vb[2]) / 2]); cache[k] = verts.length - 1; } return cache[k]; };
    for (const [a, b, c] of faces) { const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a); nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    faces = nf;
  }
  const m = Math.max(...verts.flat().map(Math.abs));
  // 统一外向：面法线与外心（原点）同侧
  return faces.map((fc) => {
    const P = fc.map((i) => verts[i].map((v) => v / m * half));
    const u = P[1].map((v, a) => v - P[0][a]), v = P[2].map((v, a) => v - P[0][a]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const cen = P[0].map((_, a) => (P[0][a] + P[1][a] + P[2][a]) / 3);
    return (n[0] * cen[0] + n[1] * cen[1] + n[2] * cen[2]) >= 0 ? P : [P[0], P[2], P[1]];
  });
}
const vol6Of = (tris) => tris.reduce((s, [a, b, c]) => s + a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]), 0);

/** 独立读回二进制 STL（不依赖平台导出器）：三角数、包围盒、闭合体积、最大半径 */
function readStl(buf) {
  const n = buf.readUInt32LE(80);
  if (n === 0 || buf.length !== 84 + n * 50) throw new Error('非预期的二进制 STL 结构');
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let vol6 = 0, r2max = 0;
  for (let i = 0; i < n; i++) {
    const p = [0, 1, 2].map((j) => [0, 1, 2].map((a) => buf.readFloatLE(84 + 50 * i + 12 + 12 * j + 4 * a)));
    for (const q of p) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], q[a]); hi[a] = Math.max(hi[a], q[a]); r2max = Math.max(r2max, q[0] * q[0] + q[1] * q[1] + q[2] * q[2]); }
    const [a, b, c] = p;
    vol6 += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return { triCount: n, lo, hi, span: hi.map((x, a) => x - lo[a]), center: hi.map((x, a) => (x + lo[a]) / 2), closedVolume: vol6 / 6, maxRadius: Math.sqrt(r2max) };
}
/**
 * 独立核对（给生成器打分的那一方）：导出 STL 顶点必须落在原容器内（盒：按轴；球：按半径），
 * 且跨度与容器外形之差 ≤ sizeTol。返回问题清单；空数组 = 通过。
 */
function independentCheck(stlBuf, container, sizeTol) {
  const r = readStl(stlBuf); const problems = [];
  if (container.kind === 'box') {
    for (let a = 0; a < 3; a++) {
      const half = container.extentsMm[a] / 2;
      const dev = Math.max(Math.abs(r.lo[a] + half), Math.abs(r.hi[a] - half));
      if (dev > sizeTol) problems.push(`axis ${'xyz'[a]}: bbox [${r.lo[a].toFixed(4)}, ${r.hi[a].toFixed(4)}] mm vs container ±${half.toFixed(4)} mm (deviation ${dev.toFixed(4)} > ${sizeTol})`);
    }
  } else if (r.maxRadius > container.radiusMm + sizeTol) {
    problems.push(`max radius ${r.maxRadius.toFixed(4)} mm > sphere ${container.radiusMm} + ${sizeTol}`);
  }
  return { problems, read: r };
}

// ───────────── 样本登记 ─────────────
const trisBox = (hx, hy, hz, c, skip) => boxTris(hx, hy, hz, c, skip);
const SAMPLES = {
  box10: { kind: 'box', extentsMm: [10, 10, 10], tris: trisBox(5, 5, 5) },
  box20: { kind: 'box', extentsMm: [20, 20, 20], tris: trisBox(10, 10, 10) },
  box40: { kind: 'box', extentsMm: [40, 40, 40], tris: trisBox(20, 20, 20) },
  cuboid: { kind: 'box', extentsMm: [20, 12, 8], tris: trisBox(10, 6, 4) },
  box20shift: { kind: 'box', extentsMm: [20, 20, 20], offsetMm: [100, -50, 7], tris: trisBox(10, 10, 10, [100, -50, 7]) },
  sphere: { kind: 'sphere', extentsMm: [20, 20, 20], tris: icosphereTris(3, 10) },
  openbox20: { kind: 'box', extentsMm: [20, 20, 20], tris: trisBox(10, 10, 10, [0, 0, 0], 0) },
};
for (const [id, s] of Object.entries(SAMPLES)) {
  s.id = id; s.buf = stlFromTris(s.tris); s.file = path.join(TMP, `${id}.stl`); writeFileSync(s.file, s.buf);
  s.ab = s.buf.buffer.slice(s.buf.byteOffset, s.buf.byteOffset + s.buf.byteLength);
  s.volumeAnalytic = Math.abs(vol6Of(s.tris)) / 6;                       // 原壳独立积分（盒 = 解析体积）
  if (s.kind === 'sphere') s.radiusMm = Math.hypot(...s.tris[0][0]);      // 顶点外接半径
}
const sizeTolOf = (s) => SIZE_TOL_20MM * Math.max(...s.extentsMm) / 20;

// 固定 iso（解析精确解，锁定后不再求根）：缩放族只在同一归一几何上改物理尺寸
const ISO = core.solveIsoAnalytic(core.getTpmsFunction(TYPE), PF, [1, 1, 1, 1], undefined, 'container-units:gyroid').iso;

/** 进程内构建：SDF + buildSurface + buildBinarySTL（与 Web/CLI 同一组核心函数） */
function buildContainer(sample, periods, resolution, overrides = {}) {
  core.globalBufferPool.reset();
  const mr = core.computeMeshSDF(sample.ab, resolution + 1);
  const res = core.buildSurface({
    type: TYPE, iso: ISO, periods, resolution, targetPorosity: undefined,
    weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
    thickness: 1.0, gradientDir: 'z', preview: false, customFormula: '',
    hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1, axis: 'x' },
    containerMeshSdf: mr.sdf, containerBlend: 0, containerVolumePhys: mr.volumePhys, containerMmPerPhys: mr.domain.scale,
    ...overrides,
  }, core.globalBufferPool);
  const stl = Buffer.from(core.buildBinarySTL(res.positions, res.indices, res.mmPerWc, res.normals));
  return { res, mr, stl, metrics: core.computePhysicsMetrics(TYPE, res.porosityEstimate, res.surfaceArea, res.envelopeVolume, MATERIAL, 'solid_network') };
}
const rows = [];
function record(sample, periods, resolution, source, status, b, extra = {}) {
  const r = b.stl ? readStl(b.stl) : null;
  const d = b.mr ? b.mr.domain.scale : extra.mmPerPhys;
  rows.push({
    case_id: extra.caseId ?? `${sample.id}-k${periods}-R${resolution}-${source.replace(/[^a-z0-9]+/gi, '')}`,
    sample: sample.id, container_kind: sample.kind,
    container_x_mm: sample.extentsMm[0], container_y_mm: sample.extentsMm[1], container_z_mm: sample.extentsMm[2],
    periods, resolution, iso: f(b.res?.isoUsed ?? ISO, 10), target_porosity: PF,
    mm_per_phys: f(d), mm_per_wc: f(b.res?.mmPerWc ?? extra.mmPerWc),
    envelope_volume_mm3: f(b.res?.envelopeVolume ?? extra.envelopeVolume), container_volume_analytic_mm3: f(sample.volumeAnalytic),
    stl_span_x_mm: r ? f(r.span[0]) : '', stl_span_y_mm: r ? f(r.span[1]) : '', stl_span_z_mm: r ? f(r.span[2]) : '',
    size_error_x_mm: r ? f(r.span[0] - sample.extentsMm[0]) : '', size_error_y_mm: r ? f(r.span[1] - sample.extentsMm[1]) : '', size_error_z_mm: r ? f(r.span[2] - sample.extentsMm[2]) : '',
    size_tol_mm: f(sizeTolOf(sample)),
    surface_area_mm2: f(b.res?.surfaceArea), sv_ratio_per_mm: f(b.res?.svRatio),
    porosity: f(b.res?.porosityEstimate, 8), stl_porosity: r && b.res ? f(1 - r.closedVolume / b.res.envelopeVolume, 8) : '',
    solid_volume_mm3: r ? f(r.closedVolume) : '',
    gibson_ashby_e_over_es: b.metrics ? f(b.metrics.gibsonAshbyE, 8) : '', permeability_mm2: b.metrics ? f(b.metrics.permeability, 10) : '',
    triangle_count: b.res?.triCount ?? r?.triCount ?? '', vertex_count: b.res?.vertCount ?? '',
    watertight: b.watertight ?? '', mesh_closed: b.res?.meshClosed ?? '', status, source, note: extra.note ?? '',
  });
}
const auditOf = (res) => core.auditMeshIndices(res.positions, res.indices);

// ───────────── A. 尺度入口（纯函数）─────────────
const A = 'A 尺度入口';
check(`${A}：20 mm 立方壳 d = 10/0.95，mm/wc = d/π（双精度），包络 = volumePhys × d³ = 8000 mm³`, () => {
  const mr = core.computeMeshSDF(SAMPLES.box20.ab, 49);
  const d = 10 / 0.95;
  assert.ok(rel(mr.domain.scale, d) <= 1e-12, `domain.scale=${mr.domain.scale}`);
  assert.ok(rel(core.containerMmPerWc(mr.domain.scale), d / Math.PI) <= 1e-15);
  assert.ok(rel(core.containerVolumeMm3(mr.volumePhys, mr.domain.scale), 8000) <= 1e-12, `volume=${core.containerVolumeMm3(mr.volumePhys, mr.domain.scale)}`);
  assert.ok(rel(mr.domain.extentsMm[0], 20) <= 1e-6);
});
check(`${A}：resolveMmPerWc——外部容器优先；无容器时回落显式总宽 / legacy`, () => {
  const d = 10 / 0.95;
  assert.ok(rel(core.resolveMmPerWc(4, 10, d), d / Math.PI) <= 1e-15, '外部容器自带尺度，忽略周期数与显式总宽');
  assert.ok(rel(core.resolveMmPerWc(4, 10, null), core.effectiveMmFactor(4, 10)) <= 1e-15);
  assert.ok(rel(core.resolveMmPerWc(4, null, undefined), core.wcToMmFactor(4)) <= 1e-15);
});
check(`${A}：无效尺度（缺失 / NaN / 0 / 负 / Infinity）一律抛错，不回退每周期 1 mm`, () => {
  for (const bad of [undefined, null, NaN, 0, -3, Infinity, '10']) assert.throws(() => core.containerMmPerWc(bad), /外部容器尺度无效/, `应拒绝 ${String(bad)}`);
  for (const bad of [undefined, NaN, 0, -1, 8.5]) assert.throws(() => core.containerVolumeMm3(bad, 10), /外部容器体积无效/, `应拒绝体积 ${String(bad)}`);
});
check(`${A}：内容指纹区分同名同三角数不同形状；平移不改形状指纹规则（按字节，平移副本指纹不同）`, () => {
  assert.notEqual(core.fingerprintBytes(SAMPLES.box20.ab), core.fingerprintBytes(SAMPLES.cuboid.ab));
  assert.notEqual(core.fingerprintBytes(SAMPLES.box20.ab), core.fingerprintBytes(SAMPLES.box20shift.ab));
  assert.equal(core.fingerprintBytes(SAMPLES.box20.ab), core.fingerprintBytes(SAMPLES.box20.ab));
  assert.equal(core.computeMeshSDF(SAMPLES.box20.ab, 49).hash, core.fingerprintBytes(SAMPLES.box20.ab));
});

// ───────────── B. CLI 三组 20 mm 正例（真实命令）─────────────
const B = 'B CLI 正例';
const CLI_CASES = [[4, 48, 0.75], [2, 64, 0.60], [3, 96, 0.75]];
const cliResults = {};
for (const [k, R, p] of (QUICK ? CLI_CASES.slice(0, 1) : CLI_CASES)) {
  check(`${B}：k${k}/R${R}/p${p} 20 mm 壳——退出 0、水密、每轴 |跨度−20| ≤ 0.5 mm、包络 8000、mm/wc = d/π、顶点在容器内`, () => {
    const out = path.join(TMP, `cli-k${k}-R${R}.stl`);
    const r = spawnSync(process.execPath, [CLI, 'mesh', '--type', TYPE, '--porosity', String(p), '--periods', String(k), '--resolution', String(R), '--container-mesh', SAMPLES.box20.file, '--out', out, '--json'],
      { cwd: TMP, encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    assert.equal(r.status, 0, `CLI 退出码 ${r.status}：${String(r.stderr).slice(0, 300)}`);
    const j = JSON.parse(r.stdout);
    const stl = readFileSync(out);
    const rd = readStl(stl);
    for (let a = 0; a < 3; a++) assert.ok(Math.abs(rd.span[a] - 20) <= SIZE_TOL_20MM, `轴 ${'xyz'[a]} 跨度 ${rd.span[a].toFixed(4)} mm（偏差 ${(rd.span[a] - 20).toFixed(4)}）`);
    const ic = independentCheck(stl, SAMPLES.box20, SIZE_TOL_20MM);
    assert.deepEqual(ic.problems, []);
    assert.equal(j.watertight, true);
    assert.ok(rel(j.envelopeVolume, 8000) <= 1e-6, `envelopeVolume=${j.envelopeVolume}`);
    assert.ok(rel(j.scaleMmPerWc, (10 / 0.95) / Math.PI) <= 1e-12, `scaleMmPerWc=${j.scaleMmPerWc}`);
    assert.equal(j.container.source, 'external-stl');
    assert.ok(rel(j.container.volumeMm3, 8000) <= 1e-6);
    assert.ok(Math.abs(j.porosityEstimate - p) <= 0.02, `porosity=${j.porosityEstimate}`);
    // 同一网格：STL 闭合体积 / 包络 = 平台孔隙率（离散误差线内）
    assert.ok(Math.abs((1 - rd.closedVolume / j.envelopeVolume) - j.porosityEstimate) <= POROSITY_TOL);
    cliResults[`k${k}-R${R}`] = { j, stl };
    record(SAMPLES.box20, k, R, 'CLI mesh', 'pass', { stl, res: { isoUsed: j.isoUsed, mmPerWc: j.scaleMmPerWc, envelopeVolume: j.envelopeVolume, surfaceArea: j.surfaceAreaMm2, svRatio: j.svRatioPerMm, porosityEstimate: j.porosityEstimate, triCount: j.audit.triCount }, watertight: j.watertight, metrics: null, note: `target ${p}` });
  });
}

// ───────────── C. 10/20/40 缩放族（固定 iso，确认拓扑一致）─────────────
const C = 'C 缩放族';
const family = {};
for (const k of (QUICK ? [4] : [2, 4])) for (const R of (QUICK ? [64] : [48, 64])) {
  const built = {};
  for (const id of ['box10', 'box20', 'box40']) built[id] = buildContainer(SAMPLES[id], k, R);
  family[`k${k}-R${R}`] = built;
  for (const [id, b] of Object.entries(built)) {
    const s = SAMPLES[id]; const tol = sizeTolOf(s);
    check(`${C} k${k}/R${R} ${id}：包络 = 解析盒体积（≤1e-6）、mm/wc = d/π、面积 = wc 面积 × 因子²、顶点在容器内且 |跨度−外形| ≤ ${f(tol, 3)} mm`, () => {
      const d = Math.max(...s.extentsMm) / 2 / 0.95;
      assert.ok(rel(b.res.envelopeVolume, s.volumeAnalytic) <= 1e-6, `envelope ${b.res.envelopeVolume} vs ${s.volumeAnalytic}`);
      assert.ok(rel(b.mr.domain.scale, d) <= 1e-12);
      assert.ok(rel(b.res.mmPerWc, d / Math.PI) <= 1e-12, `mmPerWc=${b.res.mmPerWc}`);
      // 面积独立重算（wc 域三角面积 × 因子²）
      const P = b.res.positions, I = b.res.indices; let areaWc = 0;
      for (let t = 0; t < I.length; t += 3) {
        const a = [P[I[t] * 3], P[I[t] * 3 + 1], P[I[t] * 3 + 2]], c = [P[I[t + 1] * 3], P[I[t + 1] * 3 + 1], P[I[t + 1] * 3 + 2]], e = [P[I[t + 2] * 3], P[I[t + 2] * 3 + 1], P[I[t + 2] * 3 + 2]];
        const u = a.map((v, i) => c[i] - v), v = a.map((v, i) => e[i] - v);
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        areaWc += Math.hypot(...n) / 2;
      }
      assert.ok(rel(b.res.surfaceArea, areaWc * b.res.mmPerWc ** 2) <= 1e-9, `surfaceArea ${b.res.surfaceArea} vs ${areaWc * b.res.mmPerWc ** 2}`);
      assert.ok(rel(b.res.svRatio, b.res.surfaceArea / b.res.envelopeVolume) <= 1e-12, 'Sv = A / V容器（mm⁻¹）');
      const ic = independentCheck(b.stl, s, tol);
      assert.deepEqual(ic.problems, []);
      const rd = readStl(b.stl);
      const tightTol = R3_2_TIGHT_TOL_20MM * Math.max(...s.extentsMm) / 20;
      for (let a = 0; a < 3; a++) {
        assert.ok(Math.abs(rd.span[a] - s.extentsMm[a]) <= tol, `轴 ${'xyz'[a]} 跨度偏差 ${(rd.span[a] - s.extentsMm[a]).toFixed(4)} mm`);
        assert.ok(Math.abs(rd.span[a] - s.extentsMm[a]) <= tightTol, `R3-2 轴 ${'xyz'[a]} 跨度偏差 ${(rd.span[a] - s.extentsMm[a]).toFixed(4)} mm > ${tightTol.toFixed(3)} mm`);
      }
    });
    check(`${C} k${k}/R${R} ${id}：序列化——内存顶点 × 因子 vs STL Float32 每轴跨度 ≤1e-4 mm；网格 vs STL 孔隙率 ≤2e-5`, () => {
      const P = b.res.positions, k2 = b.res.mmPerWc; const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < P.length; i += 3) for (let a = 0; a < 3; a++) { const x = P[i + a] * k2; lo[a] = Math.min(lo[a], x); hi[a] = Math.max(hi[a], x); }
      const rd = readStl(b.stl);
      for (let a = 0; a < 3; a++) assert.ok(Math.abs((hi[a] - lo[a]) - rd.span[a]) <= SERIAL_TOL_MM, `轴 ${'xyz'[a]} 跨度差 ${(hi[a] - lo[a] - rd.span[a]).toExponential(2)} mm`);
      assert.ok(Math.abs((1 - rd.closedVolume / b.res.envelopeVolume) - b.res.porosityEstimate) <= POROSITY_TOL, `孔隙率差 ${(1 - rd.closedVolume / b.res.envelopeVolume - b.res.porosityEstimate).toExponential(2)}`);
      const au = auditOf(b.res);
      assert.ok(au.openEdges === 0 && au.nonManifoldEdges === 0 && au.degenTris === 0, `水密审计 open=${au.openEdges} nm=${au.nonManifoldEdges} degen=${au.degenTris}`);
    });
    record(s, k, R, 'buildSurface+STL', 'pass', b, { caseId: `${id}-k${k}-R${R}-fixed-iso` });
  }
  check(`${C} k${k}/R${R}：10/20/40 拓扑一致（顶点数、三角数相同）且尺度不变量——孔隙率、E*/Es 不变（≤1e-6）；A ∝ s²、V ∝ s³、Sv ∝ 1/s、K ∝ s²（≤1e-5）`, () => {
    const { box10, box20, box40 } = built;
    assert.equal(box10.res.triCount, box20.res.triCount); assert.equal(box20.res.triCount, box40.res.triCount);
    assert.equal(box10.res.vertCount, box20.res.vertCount); assert.equal(box20.res.vertCount, box40.res.vertCount);
    for (const [x, y] of [[box10, box20], [box20, box40]]) {
      assert.ok(rel(x.res.porosityEstimate, y.res.porosityEstimate) <= 1e-6, `孔隙率 ${x.res.porosityEstimate} vs ${y.res.porosityEstimate}`);
      assert.ok(rel(x.metrics.gibsonAshbyE, y.metrics.gibsonAshbyE) <= 1e-6, 'E*/Es');
      const solid = (b) => b.res.envelopeVolume * b.res.meshSolidFraction;
      assert.ok(rel(y.res.surfaceArea / x.res.surfaceArea, 4) <= 1e-5, `面积比 ${y.res.surfaceArea / x.res.surfaceArea}`);
      assert.ok(rel(solid(y) / solid(x), 8) <= 1e-5, `固相体积比 ${solid(y) / solid(x)}`);
      assert.ok(rel(y.res.envelopeVolume / x.res.envelopeVolume, 8) <= 1e-5, `包络体积比 ${y.res.envelopeVolume / x.res.envelopeVolume}`);
      assert.ok(rel(x.res.svRatio / y.res.svRatio, 2) <= 1e-5, `Sv 比 ${x.res.svRatio / y.res.svRatio}`);
      assert.ok(rel(y.metrics.permeability / x.metrics.permeability, 4) <= 1e-5, `K 比 ${y.metrics.permeability / x.metrics.permeability}`);
    }
  });
}

// ───────────── D. R96 对照 ─────────────
if (!QUICK) {
  const b96 = buildContainer(SAMPLES.box20, 4, 96);
  check('D R96 对照 k4/box20：包络 8000、mm/wc = d/π、|跨度−20| ≤ 0.5 mm、顶点在容器内、水密', () => {
    assert.ok(rel(b96.res.envelopeVolume, 8000) <= 1e-6);
    assert.ok(rel(b96.res.mmPerWc, (10 / 0.95) / Math.PI) <= 1e-12);
    assert.deepEqual(independentCheck(b96.stl, SAMPLES.box20, SIZE_TOL_20MM).problems, []);
    const rd = readStl(b96.stl);
    for (let a = 0; a < 3; a++) assert.ok(Math.abs(rd.span[a] - 20) <= SIZE_TOL_20MM, `轴 ${'xyz'[a]} ${rd.span[a].toFixed(4)}`);
    const au = auditOf(b96.res);
    assert.ok(au.openEdges === 0 && au.nonManifoldEdges === 0 && au.degenTris === 0, `open=${au.openEdges} nm=${au.nonManifoldEdges} degen=${au.degenTris}`);
  });
  record(SAMPLES.box20, 4, 96, 'buildSurface+STL', 'pass', b96, { caseId: 'box20-k4-R96-fixed-iso' });
}

// ───────────── E. 长方体 / 平移副本 / 球壳 ─────────────
if (!QUICK) {
  const bc = buildContainer(SAMPLES.cuboid, 4, 64);
  check('E 长方体 20×12×8：包络 = 1920 mm³（原壳独立积分）；d 由最长轴定；导出顶点三轴不超出 20/12/8 mm', () => {
    assert.ok(rel(SAMPLES.cuboid.volumeAnalytic, 1920) <= 1e-12);
    assert.ok(rel(bc.res.envelopeVolume, 1920) <= 1e-6, `envelope ${bc.res.envelopeVolume}`);
    assert.ok(rel(bc.mr.domain.scale, 10 / 0.95) <= 1e-12);
    assert.ok(rel(bc.mr.domain.extentsMm[1], 12) <= 1e-6 && rel(bc.mr.domain.extentsMm[2], 8) <= 1e-6);
    const ic = independentCheck(bc.stl, SAMPLES.cuboid, SIZE_TOL_20MM);
    assert.deepEqual(ic.problems, []);
    const rd = readStl(bc.stl);
    // 不假定多孔实体三轴必然填满容器：只断言「不超出」与「至少一轴接近容器外形」
    assert.ok(rd.span.some((v, a) => Math.abs(v - SAMPLES.cuboid.extentsMm[a]) <= SIZE_TOL_20MM), `跨度 ${rd.span.map((v) => v.toFixed(3)).join('/')}`);
    const au = auditOf(bc.res);
    record(SAMPLES.cuboid, 4, 64, 'buildSurface+STL', au.openEdges === 0 && au.nonManifoldEdges === 0 ? 'pass' : 'invalid-mesh', bc, { caseId: 'cuboid-k4-R64-fixed-iso', note: `audit open=${au.openEdges} nm=${au.nonManifoldEdges}` });
  });
  const bs = buildContainer(SAMPLES.box20shift, 4, 64);
  check('E 平移副本（+100,−50,+7 mm）：归一化几何与原位 20 mm 壳一致（三角数相同、跨度差 ≤1e-4 mm）；导出几何以归一化中心为原点（不声称恢复绝对配准）；原中心可追溯', () => {
    const ref = family['k4-R64'].box20;
    assert.equal(bs.res.triCount, ref.res.triCount);
    const a = readStl(bs.stl), b = readStl(ref.stl);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(a.span[i] - b.span[i]) <= SERIAL_TOL_MM, `轴 ${i} 跨度差 ${a.span[i] - b.span[i]}`);
    assert.ok(a.center.every((v) => Math.abs(v) <= 1e-3), `导出包围盒中心 ${a.center.map((v) => v.toExponential(2))} mm（应≈原点）`);
    assert.ok(rel(bs.mr.domain.cx, 100) <= 1e-12 && rel(bs.mr.domain.cy, -50) <= 1e-12 && rel(bs.mr.domain.cz, 7) <= 1e-12, '原文件中心须保留在 domain 中');
    assert.ok(rel(bs.res.envelopeVolume, 8000) <= 1e-6);
    record(SAMPLES.box20shift, 4, 64, 'buildSurface+STL', 'pass', bs, { caseId: 'box20shift-k4-R64-fixed-iso', note: 'exported geometry centred at origin; original center kept in metadata' });
  });
  const sph = buildContainer(SAMPLES.sphere, 4, 64);
  check('E 球壳（20 mm 外接）：包络 = 原壳独立积分（≤1e-6）；导出顶点不超出球面；局部不触壁（跨度 < 外形）如实记录', () => {
    assert.ok(rel(sph.res.envelopeVolume, SAMPLES.sphere.volumeAnalytic) <= 1e-6, `envelope ${sph.res.envelopeVolume} vs 原壳积分 ${SAMPLES.sphere.volumeAnalytic}`);
    const ic = independentCheck(sph.stl, SAMPLES.sphere, SIZE_TOL_20MM);
    assert.deepEqual(ic.problems, []);
    const rd = readStl(sph.stl);
    assert.ok(rd.span[0] < 20 && rd.span[2] < 20, `球内多孔实体不应填满包围盒：跨度 ${rd.span.map((v) => v.toFixed(3)).join('/')}`);
    const au = auditOf(sph.res);
    record(SAMPLES.sphere, 4, 64, 'buildSurface+STL', au.openEdges === 0 && au.nonManifoldEdges === 0 ? 'pass' : 'invalid-mesh', sph, { caseId: 'sphere-k4-R64-fixed-iso', note: `max radius ${ic.read.maxRadius.toFixed(4)} mm; audit open=${au.openEdges} nm=${au.nonManifoldEdges}` });
  });
}

// ───────────── F. 负例 ─────────────
const F = 'F 负例';
check(`${F}：开口壳（去掉一面）被 computeMeshSDF 拒绝（非水密 fail-closed）`, () => {
  assert.throws(() => core.computeMeshSDF(SAMPLES.openbox20.ab, 49), /非水密/);
});
check(`${F}：缺 containerMmPerPhys / containerVolumePhys、非法尺度 → buildSurface 抛错（不回退每周期 1 mm）`, () => {
  const good = core.computeMeshSDF(SAMPLES.box20.ab, 49);
  const mk = (overrides) => () => {
    core.globalBufferPool.reset();
    core.buildSurface({
      type: TYPE, iso: ISO, periods: 4, resolution: 48, targetPorosity: undefined, weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
      thickness: 1.0, gradientDir: 'z', preview: false, customFormula: '', hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1, axis: 'x' },
      containerMeshSdf: good.sdf, containerBlend: 0, containerVolumePhys: good.volumePhys, containerMmPerPhys: good.domain.scale, ...overrides,
    }, core.globalBufferPool);
  };
  assert.throws(mk({ containerMmPerPhys: undefined }), /containerMmPerPhys/);
  for (const bad of [NaN, 0, -2, Infinity]) assert.throws(mk({ containerMmPerPhys: bad }), /containerMmPerPhys/, `尺度 ${bad}`);
  assert.throws(mk({ containerVolumePhys: undefined }), /containerVolumePhys/);
});
check(`${F}：尺度与 SDF 不同源（20 mm 壳的 SDF 配 40 mm 壳的尺度）→ 包络 ≠ 该容器体积，独立核对必须报错`, () => {
  const good = core.computeMeshSDF(SAMPLES.box20.ab, 49);
  core.globalBufferPool.reset();
  const res = core.buildSurface({
    type: TYPE, iso: ISO, periods: 4, resolution: 48, targetPorosity: undefined, weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
    thickness: 1.0, gradientDir: 'z', preview: false, customFormula: '', hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1, axis: 'x' },
    containerMeshSdf: good.sdf, containerBlend: 0, containerVolumePhys: good.volumePhys, containerMmPerPhys: 20 / 0.95,
  }, core.globalBufferPool);
  assert.ok(rel(res.envelopeVolume, 8000) > 1e-6, `错配包络 ${res.envelopeVolume}`);
  const stl = Buffer.from(core.buildBinarySTL(res.positions, res.indices, res.mmPerWc, res.normals));
  const ic = independentCheck(stl, SAMPLES.box20, SIZE_TOL_20MM);
  assert.ok(ic.problems.length === 3, '三轴都应报超出容器');
  record(SAMPLES.box20, 4, 48, 'negative', 'rejected-by-independent-check', { stl, res }, { caseId: 'negative-stale-scale-k4-R48', note: 'SDF of 20 mm shell with scale of 40 mm shell' });
});
check(`${F}：对合格 20 mm 导出人为施加 π 倍缩放（复现旧缺陷）→ 独立核对报错；元数据 mm/wc × π 同样被报`, () => {
  const b = (QUICK ? family['k4-R64'] : family['k4-R48']).box20;
  const scaled = Buffer.from(b.stl);
  const n = scaled.readUInt32LE(80);
  for (let i = 0; i < n; i++) for (let j = 0; j < 9; j++) { const o = 84 + 50 * i + 12 + 4 * j; scaled.writeFloatLE(scaled.readFloatLE(o) * Math.PI, o); }
  const ic = independentCheck(scaled, SAMPLES.box20, SIZE_TOL_20MM);
  assert.equal(ic.problems.length, 3, 'π 倍缩放必须被独立核对拒绝');
  assert.ok(Math.abs(readStl(scaled).span[0] - readStl(b.stl).span[0] * Math.PI) <= 1e-3, `π 倍后跨度 ${readStl(scaled).span[0].toFixed(3)} mm`);
  // 元数据同理：因子乘 π 后不再等于 d/π（独立核对：|报告值 − d/π| 相对差 > 1e-9 即报错）
  const dOverPi = (10 / 0.95) / Math.PI;
  assert.ok(rel(b.res.mmPerWc, dOverPi) <= 1e-12, '合格导出的元数据因子 = d/π');
  assert.ok(rel(b.res.mmPerWc * Math.PI, dOverPi) > 0.5, '× π 的元数据因子应被判为与 d/π 不符');
  record(SAMPLES.box20, 4, b.res.resolution, 'negative', 'rejected-by-independent-check', { stl: scaled, res: b.res }, { caseId: 'negative-pi-scaled-k4', note: 'good export with vertex coords x pi' });
});
check(`${F}：CLI——开口壳退出 2（容器不合格）；--container-mesh 与 --specimen-size 互斥退出 2`, () => {
  const run = (extra) => spawnSync(process.execPath, [CLI, 'mesh', '--type', TYPE, '--porosity', '0.75', '--periods', '4', '--resolution', '48', ...extra, '--json'],
    { cwd: TMP, encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const r1 = run(['--container-mesh', SAMPLES.openbox20.file, '--out', 'neg-open.stl']);
  assert.equal(r1.status, 2, `开口壳退出码 ${r1.status}`);
  assert.match(String(r1.stderr), /不合格|非水密/);
  const r2 = run(['--container-mesh', SAMPLES.box20.file, '--specimen-size', '10', '--out', 'neg-exclusive.stl']);
  assert.equal(r2.status, 2, `互斥参数退出码 ${r2.status}`);
  assert.match(String(r2.stderr), /互斥|暂不支持/);
  record(SAMPLES.openbox20, 4, 48, 'CLI mesh', 'rejected-expected', {}, { caseId: 'negative-open-shell-cli', note: 'exit 2' });
});

// ───────────── G. CLI slice / cfd-polyMesh 尺度来源读回 ─────────────
// 默认 periods（既有约定，默认未改）；--physical-scale container = 容器原文件毫米尺度
//（2026-12-21 补做批：显式开关——静默不改既有求解输入；几何不变，只换 mm 口径）
if (!QUICK) {
  let gSlice = null, gCfd = null;   // 默认口径的读回值，供开关对照（体积比 = 尺度³、点跨度比 = 尺度）
  const psStderr = { slice: '', cfd: '', ctrSlice: '' };   // 【D4】默认 / 显式口径各自的 stderr：未显式给 --physical-scale 才告警
  const runCli = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: TMP, encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  check('G CLI slice --container-mesh：JSON 披露 physicalScale.source = periods-convention，层高 = periods mm ÷ 层数，容器原文件尺度另列（mm，非 m）', () => {
    const layers = 40;
    const r = runCli(['slice', '--type', TYPE, '--porosity', '0.75', '--periods', '4', '--resolution', '48', '--layers', String(layers), '--container-mesh', SAMPLES.box20.file, '--out', 'slice20', '--json']);
    assert.equal(r.status, 0, String(r.stderr).slice(0, 300));
    psStderr.slice = String(r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.container, 'mesh');
    assert.equal(j.physicalScale.source, 'periods-convention');
    assert.equal(j.physicalScale.unit, 'mm');
    assert.equal(j.physicalScale.domainWidthMm, 4);
    assert.ok(Math.abs(j.layerHeightMm - 4 / layers) <= 1e-9, `层高 ${j.layerHeightMm}（既有口径：域全宽 4 mm ÷ ${layers} 层）`);
    assert.ok(Math.abs(j.physicalScale.containerOriginal.domainWidthMm - 20 / 0.95) <= 1e-9);
    assert.deepEqual(j.physicalScale.containerOriginal.extentsMm.map((v) => +v.toFixed(6)), [20, 20, 20]);
    gSlice = { vol: j.slicedVolumeMm3, dev: j.crossCaliberDeviationPct, domainWidthMm: j.physicalScale.domainWidthMm, voxelVol: j.voxelVolumeMm3 };
    record(SAMPLES.box20, 4, 48, 'CLI slice', 'existing-convention', {}, { caseId: 'slice20-k4-R48', note: `layer height ${j.layerHeightMm} mm; sliced volume ${j.slicedVolumeMm3} mm3; periods-convention` });
  });
  check('G CLI mesh --container-mesh --cfd-polyMesh：polyMesh 点坐标为 mm、域全宽 = periods mm（既有约定）；披露字段标明尺度来源与同命令 STL 的差异', () => {
    const r = runCli(['mesh', '--type', TYPE, '--porosity', '0.75', '--periods', '4', '--resolution', '48', '--container-mesh', SAMPLES.box20.file, '--cfd-polyMesh', '--flow-axis', 'z', '--out', 'cfd20.stl', '--json']);
    assert.equal(r.status, 0, String(r.stderr).slice(0, 300));
    psStderr.cfd = String(r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.cfdPolyMesh.physicalScale.source, 'periods-convention');
    assert.equal(j.cfdPolyMesh.physicalScale.unit, 'mm');
    assert.equal(j.cfdPolyMesh.physicalScale.domainWidthMm, 4);
    assert.ok(rel(j.cfdPolyMesh.physicalScale.voxelSizeMm, 4 / 48) <= 1e-12, `voxelSizeMm=${j.cfdPolyMesh.physicalScale.voxelSizeMm}（既有口径 = periods ÷ resolution = 4/48 mm）`);
    const pts = readPolyPoints('cfd20.polyMesh.zip');
    const ext = (arr) => Math.max(...arr) - Math.min(...arr);
    // 既有口径：voxel 域全宽 4 mm，容器最长轴占 0.95 → 流体域点坐标跨度 ≤ 4 mm（mm，不是 m：若按米应 ≤ 0.004）
    assert.ok(ext(pts.x) <= 4 + 1e-6 && ext(pts.x) > 3, `points x 跨度 ${ext(pts.x).toFixed(4)}（应为 mm 量级）`);
    assert.ok(ext(pts.z) <= 4 + 1e-6 && ext(pts.z) > 3, `points z 跨度 ${ext(pts.z).toFixed(4)}`);
    gCfd = { ext: [ext(pts.x), ext(pts.y), ext(pts.z)], cells: j.cfdPolyMesh.fluidCells };
    record(SAMPLES.box20, 4, 48, 'CLI cfd-polyMesh', 'existing-convention', {}, { caseId: 'cfd20-k4-R48', note: `points bbox ${ext(pts.x).toFixed(4)}/${ext(pts.y).toFixed(4)}/${ext(pts.z).toFixed(4)} mm (periods-convention)` });
  });
  /** polyMesh.zip 的 constant/polyMesh/points 坐标读回（OpenFOAM 列表 `(x y z)`） */
  function readPolyPoints(zipName) {
    const pts = readLocalEntries(readFileSync(path.join(TMP, zipName))).get('constant/polyMesh/points').toString('utf8');
    const x = [], y = [], z = [];
    for (const m of pts.matchAll(/\(([-+0-9.eE]+) ([-+0-9.eE]+) ([-+0-9.eE]+)\)/g)) { x.push(+m[1]); y.push(+m[2]); z.push(+m[3]); }
    assert.ok(x.length > 0, 'polyMesh points 应非空');
    return { x, y, z };
  }
  /** CLI（Common Layer Interface）文本读回：$$LAYER 的 z 范围与全部 hatch 端点的 x / y 绝对值上限（mm） */
  function readCliFormat(text) {
    let zMin = Infinity, zMax = -Infinity, xyMax = 0, hatches = 0;
    for (const line of text.split('\n')) {
      let m = /^\$\$LAYER\/([-\d.]+)$/.exec(line);
      if (m) { const z = +m[1]; if (z < zMin) zMin = z; if (z > zMax) zMax = z; continue; }
      m = /^\$\$HATCHES\/1 (\d+) (.*)$/.exec(line);
      if (!m || Number(m[1]) === 0) continue;   // 空层（count=0）没有坐标
      const v = m[2].split(' ').map(Number);
      for (let i = 0; i < v.length; i += 5) { hatches++; xyMax = Math.max(xyMax, Math.abs(v[i + 1]), Math.abs(v[i + 2]), Math.abs(v[i + 3]), Math.abs(v[i + 4])); }
    }
    return { zMin, zMax, xyMax, hatches };
  }
  const D20 = 20 / 0.95;   // 20 mm 盒的 wc 域全宽 2d（d = 10 / 0.95）
  check('G CLI slice --container-mesh --physical-scale container：层切 mm 口径 = 容器原文件尺度（域全宽 2d、层高 = 2d ÷ 层数、CLI 坐标落在容器外形内）；几何不变（体积比 = 尺度³、双口径偏差相同）', () => {
    assert.ok(gSlice, '需先有默认口径的 slice 读回值');
    const layers = 40;
    const r = runCli(['slice', '--type', TYPE, '--porosity', '0.75', '--periods', '4', '--resolution', '48', '--layers', String(layers), '--container-mesh', SAMPLES.box20.file, '--physical-scale', 'container', '--format', 'both', '--out', 'slice20c', '--json']);
    assert.equal(r.status, 0, String(r.stderr).slice(0, 300));
    psStderr.ctrSlice = String(r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.physicalScale.source, 'external-stl-container');
    assert.equal(j.physicalScale.unit, 'mm');
    assert.ok(Math.abs(j.physicalScale.domainWidthMm - D20) <= 1e-9, `域全宽 ${j.physicalScale.domainWidthMm}（应为 2d = ${D20}）`);
    assert.ok(Math.abs(j.layerHeightMm - D20 / layers) <= 1e-9, `层高 ${j.layerHeightMm}（应为 2d ÷ ${layers}）`);
    assert.ok(Math.abs(j.physicalScale.containerLongestAxisMm - 20) <= 1e-9, `容器最长轴 ${j.physicalScale.containerLongestAxisMm}`);
    // 几何不变：同一 voxel 模型，层切体积与体素体积都按尺度³（相对差 ≤1e-12），双口径对拍偏差相同
    const k3 = (D20 / gSlice.domainWidthMm) ** 3;
    assert.ok(rel(j.slicedVolumeMm3, gSlice.vol * k3) <= 1e-12, `层切体积 ${j.slicedVolumeMm3} ≠ 默认口径 × ${k3}（${gSlice.vol * k3}）`);
    assert.ok(rel(j.voxelVolumeMm3, gSlice.voxelVol * k3) <= 1e-12, `体素体积 ${j.voxelVolumeMm3} 未按尺度³`);
    assert.ok(rel(j.crossCaliberDeviationPct, gSlice.dev) <= 1e-9, `双口径偏差 ${j.crossCaliberDeviationPct} ≠ ${gSlice.dev}`);
    // CLI 读回：层 z 覆盖容器高度（±10 mm，壁面离散外凸 ≤0.5 mm）；hatch 端点落在容器半宽以内（同容差）
    const cli = readCliFormat(readFileSync(path.join(TMP, 'slice20c.cli'), 'utf8'));
    assert.ok(cli.hatches > 0, 'CLI hatch 应非空');
    assert.ok(Math.abs(cli.zMax - 10) <= SIZE_TOL_20MM && Math.abs(cli.zMin + 10) <= SIZE_TOL_20MM, `层 z 范围 ${cli.zMin} ~ ${cli.zMax} mm（应为 ±10）`);
    assert.ok(cli.xyMax <= 10 + SIZE_TOL_20MM && cli.xyMax >= 10 - SIZE_TOL_20MM, `hatch 端点上限 ${cli.xyMax} mm（应≈容器半宽 10）`);
    // SVG：物理宽度 = 域全宽 + 2 mm 边距
    const svg = readFileSync(path.join(TMP, 'slice20c.svg'), 'utf8');
    const vb = /viewBox="([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/.exec(svg);
    assert.ok(vb && Math.abs(+vb[3] - (D20 + 2)) <= 1e-4 && Math.abs(+vb[4] - (D20 + 2)) <= 1e-4, `SVG viewBox ${vb?.[0]}`);
    record(SAMPLES.box20, 4, 48, 'CLI slice', 'container-scale-opt-in', { mr: { domain: { scale: 10 / 0.95 } } }, { caseId: 'slice20-k4-R48-container', note: `layer height ${j.layerHeightMm} mm; CLI z ${cli.zMin.toFixed(4)}~${cli.zMax.toFixed(4)} mm; hatch |xy| max ${cli.xyMax.toFixed(4)} mm; external-stl-container` });
  });
  check('G CLI mesh --container-mesh --cfd-polyMesh --physical-scale container：polyMesh 域全宽 = 2d、体素尺寸 = 2d ÷ R；点跨度 = 默认口径 × (2d / periods)、流体单元数不变', () => {
    assert.ok(gCfd, '需先有默认口径的 cfd-polyMesh 读回值');
    const r = runCli(['mesh', '--type', TYPE, '--porosity', '0.75', '--periods', '4', '--resolution', '48', '--container-mesh', SAMPLES.box20.file, '--cfd-polyMesh', '--flow-axis', 'z', '--physical-scale', 'container', '--out', 'cfd20c.stl', '--json']);
    assert.equal(r.status, 0, String(r.stderr).slice(0, 300));
    const j = JSON.parse(r.stdout);
    const ps = j.cfdPolyMesh.physicalScale;
    assert.equal(ps.source, 'external-stl-container');
    assert.equal(ps.unit, 'mm');
    assert.ok(Math.abs(ps.domainWidthMm - D20) <= 1e-9, `域全宽 ${ps.domainWidthMm}（应为 2d = ${D20}）`);
    assert.ok(rel(ps.voxelSizeMm, D20 / 48) <= 1e-12, `voxelSizeMm=${ps.voxelSizeMm}`);
    assert.ok(Math.abs(ps.containerLongestAxisMm - 20) <= 1e-9, `容器最长轴 ${ps.containerLongestAxisMm}`);
    assert.equal(j.cfdPolyMesh.fluidCells, gCfd.cells, '流体单元数应与默认口径相同（同一 voxel 模型）');
    // 与同命令 STL 同尺度：STL 的 scaleMmPerWc = d/π = 域全宽 ÷ 2π
    assert.ok(rel(j.scaleMmPerWc, ps.domainWidthMm / (2 * Math.PI)) <= 1e-12, `STL mm/wc ${j.scaleMmPerWc} ≠ 域全宽 ÷ 2π`);
    const pts = readPolyPoints('cfd20c.polyMesh.zip');
    const ext = (arr) => Math.max(...arr) - Math.min(...arr);
    // points 文本为 6 位小数：默认口径坐标小（跨度约 3.8 mm），舍入带来的相对误差约 3e-7，容差取 1e-6
    for (const [a, arr] of [['x', pts.x], ['y', pts.y], ['z', pts.z]]) {
      assert.ok(rel(ext(arr), gCfd.ext[['x', 'y', 'z'].indexOf(a)] * (D20 / 4)) <= 1e-6, `points ${a} 跨度 ${ext(arr).toFixed(6)} ≠ 默认口径 × (2d / periods)`);
    }
    // 流体域 = 容器内：最长轴 20 mm（盒占域宽的 0.95）
    assert.ok(Math.abs(ext(pts.x) - 20) <= SIZE_TOL_20MM, `points x 跨度 ${ext(pts.x).toFixed(4)} mm（应≈容器最长轴 20）`);
    record(SAMPLES.box20, 4, 48, 'CLI cfd-polyMesh', 'container-scale-opt-in', { mr: { domain: { scale: 10 / 0.95 } } }, { caseId: 'cfd20-k4-R48-container', note: `points bbox ${ext(pts.x).toFixed(4)}/${ext(pts.y).toFixed(4)}/${ext(pts.z).toFixed(4)} mm (external-stl-container)` });
  });
  check('G CLI --physical-scale 参数校验：非法取值 → 退出 2；没有 --container-mesh 时给出 → 退出 2（不静默忽略）；显式 periods 与默认等价', () => {
    const base = ['slice', '--type', TYPE, '--porosity', '0.75', '--periods', '4', '--resolution', '48', '--layers', '24', '--out', 'ps'];
    const bad = runCli([...base, '--container-mesh', SAMPLES.box20.file, '--physical-scale', 'original', '--json']);
    assert.equal(bad.status, 2, `非法取值应退出 2（实得 ${bad.status}）`);
    assert.ok(/--physical-scale 须为 periods\|container/.test(bad.stderr), String(bad.stderr).slice(0, 200));
    const orphan = runCli([...base, '--physical-scale', 'container', '--json']);
    assert.equal(orphan.status, 2, `没有 --container-mesh 应退出 2（实得 ${orphan.status}）`);
    assert.ok(/仅与 --container-mesh 组合使用/.test(orphan.stderr), String(orphan.stderr).slice(0, 200));
    const orphanMesh = runCli(['mesh', '--type', TYPE, '--porosity', '0.75', '--periods', '4', '--resolution', '48', '--physical-scale', 'container', '--out', 'psm.stl', '--json']);
    assert.equal(orphanMesh.status, 2, `mesh 没有 --container-mesh 应退出 2（实得 ${orphanMesh.status}）`);
    const explicit = runCli([...base, '--container-mesh', SAMPLES.box20.file, '--physical-scale', 'periods', '--json']);
    assert.equal(explicit.status, 0, String(explicit.stderr).slice(0, 200));
    const j = JSON.parse(explicit.stdout);
    assert.equal(j.physicalScale.source, 'periods-convention');
    assert.equal(j.physicalScale.domainWidthMm, 4);
    // 【D4】未显式给 --physical-scale：行为不变（上面各 JSON 已按 periods 约定断言），但 stderr 明确告警并引导 --physical-scale container；
    // stdout 仍为纯 JSON（告警若串到 stdout，上面的 JSON.parse 会直接抛）。显式 periods / container 不再告警。
    const WARN = /未指定 --physical-scale/;
    for (const [name, se] of [['slice', psStderr.slice], ['cfd-polyMesh', psStderr.cfd]]) {
      assert.match(se, WARN, `${name} 默认口径应在 stderr 告警未指定 --physical-scale`);
      assert.match(se, /--physical-scale container/, `${name} 告警须引导 --physical-scale container`);
      assert.match(se, /域全宽 = 4 mm/, `${name} 告警须列出 periods 约定域全宽（实得：${se.slice(0, 200)}）`);
      assert.match(se, /域全宽 21\.0526 mm/, `${name} 告警须列出容器原文件域全宽 2d = 21.0526 mm（实得：${se.slice(0, 200)}）`);
      assert.equal(se.split('\n').filter((l) => l.trim()).length, 1, `${name} 告警应为单行`);
    }
    assert.doesNotMatch(String(explicit.stderr), WARN, '显式 --physical-scale periods 不应告警');
    assert.doesNotMatch(psStderr.ctrSlice, WARN, '--physical-scale container 不应告警');
  });
}

// ───────────── 收尾 ─────────────
if (CSV) {
  mkdirSync(path.dirname(path.resolve(CSV)), { recursive: true });
  const head = Object.keys(rows[0]);
  const uniq = new Set(head.map((h) => h.toLowerCase()));
  if (uniq.size !== head.length) { failures.push('CSV 列名大小写不唯一'); }
  writeFileSync(CSV, [head.join(','), ...rows.map((r) => head.map((h) => String(r[h] ?? '').replace(/[\r\n,]/g, ' ')).join(','))].join('\r\n') + '\r\n', 'utf8');
  console.log(`CSV 已写出：${CSV}（${rows.length} 行）`);
}
rmSync(TMP, { recursive: true, force: true });
console.log(`\n== RESULT: ${pass} PASS / ${failures.length} FAIL ==  (CONTAINER UNITS${QUICK ? ' · QUICK' : ''})`);
for (const x of failures) console.log('  ✗ ' + x);
process.exit(failures.length ? 1 : 0);
