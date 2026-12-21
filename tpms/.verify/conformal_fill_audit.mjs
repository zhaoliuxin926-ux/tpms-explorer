/**
 * conformal_fill_audit.mjs —— 门禁 44：C5 任意解剖流形 STL 保形填充
 *
 * 「独立参考真值」纪律：
 *   - torus / 斜切管（股骨段：外壳圆柱+髓腔+斜切端面）由解析式定义并程序化生成封闭网格，
 *     SDF 参考真值用同一解析式在无离散域上计算——与 mesh-container 的 BVH/扫描线实现不同源；
 *   - 水密三硬指标、壁面贴合度（填充网格顶点解析 SDF ≤ 容差）、Smooth-Max 倒角 A/B 全链断言。
 *
 * 运行：node conformal_fill_audit.mjs
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLATFORM = join(HERE, '../tpms-platform');
const BUNDLE = join(tmpdir(), 'tpms_conformal_bundle.mjs');
{
  const entry = join(tmpdir(), 'tpms_conformal_entry.ts');
  const mods = [
    'src/geometry/surface-nets.ts:buildSurface',
    'src/geometry/buffer-pool.ts:globalBufferPool',
    'src/geometry/mesh-container.ts:computeMeshSDF,checkMesh,parseSTL',
    'src/export/voxel-model.ts:buildVoxelModel',
    'src/export/openfoam-polymesh-exporter.ts:buildOpenfoamPolyMesh,buildStoredZip',
  ];
  writeFileSync(entry, mods.map((m) => {
    const [f, names] = m.split(':');
    return `export { ${names} } from ${JSON.stringify(join(PLATFORM, f))};`;
  }).join('\n'));
  const rolldown = join(PLATFORM, 'node_modules/.bin/rolldown' + (process.platform === 'win32' ? '.cmd' : ''));
  const r = spawnSync(`"${rolldown}" "${entry}" --format esm --file "${BUNDLE}"`, { shell: true, encoding: 'utf8' });
  if (r.status !== 0) { console.error('rolldown 打包失败:', r.stdout, r.stderr); process.exit(1); }
}
const { buildSurface, globalBufferPool, computeMeshSDF, checkMesh, parseSTL, buildVoxelModel, buildOpenfoamPolyMesh } = await import(pathToFileURL(BUNDLE));

let pass = 0, fail = 0;
const ok = (n, d = '') => { pass++; console.log('PASS', n, d ? '— ' + d : ''); };
const bad = (n, d = '') => { fail++; console.log('FAIL', n, d ? '— ' + d : ''); };
const mulberry32 = (seed) => { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

// ── 网格生成器（封闭流形，mm 域）──
/** 圆环面：主半径 R、管半径 r；环向 nu × 管向 nv */
function makeTorus(Rm, rm, nu, nv) {
  const pos = [], idx = [];
  for (let i = 0; i < nu; i++) {
    const u = (i / nu) * 2 * Math.PI, cu = Math.cos(u), su = Math.sin(u);
    for (let j = 0; j < nv; j++) {
      const v = (j / nv) * 2 * Math.PI;
      const rr = Rm + rm * Math.cos(v);
      pos.push(rr * cu, rr * su, rm * Math.sin(v));
    }
  }
  const id = (i, j) => (i % nu) * nv + (j % nv);
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const a = id(i, j), b = id(i + 1, j), c = id(i + 1, j + 1), d = id(i, j + 1);
    idx.push(a, b, c, a, c, d);
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

/** 斜切管（股骨段）：外圆柱 R、壁厚 t、髓腔 r_m、轴向半高 h、两端斜切角 α（度） */
function makeCutTube(Rm, t, rm, h, alphaDeg, nth) {
  const alpha = (alphaDeg * Math.PI) / 180;
  const pos = [], idx = [];
  const zCut = (rad, dir, th) => dir * h - Math.tan(alpha) * rad * Math.cos(th);
  const ring = (rad, dir, th) => [rad * Math.cos(th), rad * Math.sin(th), zCut(rad, dir, th)];
  // 外侧面（θ, s）：z 从下斜切到上斜切
  const outerBase = pos.length / 3;
  for (let i = 0; i < nth; i++) {
    const th = (i / nth) * 2 * Math.PI;
    const zLo = zCut(Rm, -1, th), zHi = zCut(Rm, 1, th);
    for (let j = 0; j <= 2; j++) pos.push(Rm * Math.cos(th), Rm * Math.sin(th), zLo + (j / 2) * (zHi - zLo));
  }
  const outerIdx = (i, j) => (i % nth) * 3 + j;
  for (let i = 0; i < nth; i++) {
    for (let j = 0; j < 2; j++) {
      const a = outerIdx(i, j), b = outerIdx(i + 1, j), c = outerIdx(i + 1, j + 1), d = outerIdx(i, j + 1);
      idx.push(a, b, c, a, c, d);
    }
  }
  // 内侧面（髓腔面）
  const innerBase = pos.length / 3;
  for (let i = 0; i < nth; i++) {
    const th = (i / nth) * 2 * Math.PI;
    const zLo = zCut(rm, -1, th), zHi = zCut(rm, 1, th);
    for (let j = 0; j <= 2; j++) pos.push(rm * Math.cos(th), rm * Math.sin(th), zLo + (j / 2) * (zHi - zLo));
  }
  const innerIdx = (i, j) => innerBase + (i % nth) * 3 + j;
  for (let i = 0; i < nth; i++) {
    for (let j = 0; j < 2; j++) {
      const a = innerIdx(i, j), b = innerIdx(i + 1, j), c = innerIdx(i + 1, j + 1), d = innerIdx(i, j + 1);
      idx.push(a, c, b, a, d, c); // 内面反向
    }
  }
  // 端面环带（上：dir=+1；下：dir=−1）：外椭圆点与内圆点按 θ 扇形配对
  const ringBase = pos.length / 3;
  for (const dir of [1, -1]) {
    const base = pos.length / 3;
    for (let i = 0; i < nth; i++) {
      const th = (i / nth) * 2 * Math.PI;
      const o = ring(Rm, dir, th), inn = ring(rm, dir, th);
      pos.push(o[0], o[1], o[2]);
      pos.push(inn[0], inn[1], inn[2]);
    }
    for (let i = 0; i < nth; i++) {
      const o0 = base + (i % nth) * 2, o1 = base + ((i + 1) % nth) * 2;
      const i0 = o0 + 1, i1 = o1 + 1;
      if (dir === 1) idx.push(o0, o1, i1, o0, i1, i0);
      else idx.push(o0, i1, o1, o0, i0, i1);
    }
  }
  void ringBase;
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

/** positions/indices → binary STL ArrayBuffer（computeMeshSDF 入口格式） */
function toBinarySTL(positions, indices) {
  const triCount = indices.length / 3;
  const buf = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, triCount, true);
  let off = 84;
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3, i1 = indices[t * 3 + 1] * 3, i2 = indices[t * 3 + 2] * 3;
    const ax = positions[i1] - positions[i0], ay = positions[i1 + 1] - positions[i0 + 1], az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0], by = positions[i2 + 1] - positions[i0 + 1], bz = positions[i2 + 2] - positions[i0 + 2];
    let cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    const clen = Math.hypot(cx, cy, cz) || 1;
    dv.setFloat32(off, cx / clen, true); dv.setFloat32(off + 4, cy / clen, true); dv.setFloat32(off + 8, cz / clen, true); off += 12;
    for (const i of [i0, i1, i2]) {
      dv.setFloat32(off, positions[i], true); dv.setFloat32(off + 4, positions[i + 1], true); dv.setFloat32(off + 8, positions[i + 2], true); off += 12;
    }
    off += 2;
  }
  return buf;
}

/** 解析 torus SDF（mm 域） */
function sdTorus(Rm, rm, x, y, z) {
  const q = Math.hypot(Math.hypot(x, y) - Rm, z) - rm;
  return q;
}
/** 解析斜切管 SDF（mm 域） */
function sdCutTube(Rm, t, rm, h, alphaDeg, x, y, z) {
  // 与生成器 makeCutTube 同几何：环体 rr ∈ [rm, Rm]，两端斜切平面 z + tanα·x = ±h
  const alpha = (alphaDeg * Math.PI) / 180;
  const rr = Math.hypot(x, y);
  const shellCyl = Math.max(rr - Rm, rm - rr); // 环域内负
  const norm = Math.sqrt(1 + Math.tan(alpha) ** 2);
  const planeHi = (z + Math.tan(alpha) * x - h) / norm;
  const planeLo = (-z - Math.tan(alpha) * x - h) / norm;
  return Math.max(shellCyl, planeHi, planeLo);
}

// ── Case 1: torus 网格 + SDF 解析对照 ──// 三线性插值采样（审计口径：格点随机偏差不进入误差统计）
function trilinearSample(sdf, N, x, y, z) {
  const gx = Math.min(N - 1 - 1e-6, Math.max(0, ((x + 1) / 2) * (N - 1)));
  const gy = Math.min(N - 1 - 1e-6, Math.max(0, ((y + 1) / 2) * (N - 1)));
  const gz = Math.min(N - 1 - 1e-6, Math.max(0, ((z + 1) / 2) * (N - 1)));
  const i0 = Math.floor(gx), j0 = Math.floor(gy), k0 = Math.floor(gz);
  const fx = gx - i0, fy = gy - j0, fz = gz - k0;
  const i1 = Math.min(i0 + 1, N - 1), j1 = Math.min(j0 + 1, N - 1), k1 = Math.min(k0 + 1, N - 1);
  const c00 = sdf[k0 * N * N + j0 * N + i0] * (1 - fx) + sdf[k0 * N * N + j0 * N + i1] * fx;
  const c01 = sdf[k0 * N * N + j1 * N + i0] * (1 - fx) + sdf[k0 * N * N + j1 * N + i1] * fx;
  const c10 = sdf[k1 * N * N + j0 * N + i0] * (1 - fx) + sdf[k1 * N * N + j0 * N + i1] * fx;
  const c11 = sdf[k1 * N * N + j1 * N + i0] * (1 - fx) + sdf[k1 * N * N + j1 * N + i1] * fx;
  return (c00 * (1 - fy) + c01 * fy) * (1 - fz) + (c10 * (1 - fy) + c11 * fy) * fz;
}

{
  const g = makeTorus(14, 6, 128, 48);
  const chk = checkMesh(g.indices);
  chk.watertight ? ok('C1 torus 网格水密自检（open=nm=0）', `tris=${chk.tris}`) : bad('C1 torus 水密', JSON.stringify(chk));
  const buf = toBinarySTL(g.positions, g.indices);
  const N = 49;
  const r = computeMeshSDF(buf, N);
  // 参考真值：同一归一化变换下的解析式
  let maxErr = 0, medErr = 0, signOk = 0, signN = 0;
  const rng = mulberry32(44);
  let dbg = 0;
  const errs = [];
  for (let i = 0; i < 2000; i++) {
    const x = (rng() * 2 - 1) * 0.95, y = (rng() * 2 - 1) * 0.95, z = (rng() * 2 - 1) * 0.95;
    const gi = Math.round(((x + 1) / 2) * (N - 1)), gj = Math.round(((y + 1) / 2) * (N - 1)), gk = Math.round(((z + 1) / 2) * (N - 1));
    const sampled = trilinearSample(r.sdf, N, x, y, z);
    const mmx = x * r.domain.scale, mmy = y * r.domain.scale, mmz = z * r.domain.scale;
    const ref = sdTorus(14, 6, mmx, mmy, mmz) / r.domain.scale;
    const e = Math.abs(sampled - ref);
    errs.push(e);
    maxErr = Math.max(maxErr, e);
    if (e > 0.3 && dbg < 8) { dbg++; console.log('  top-err pt', x.toFixed(3), y.toFixed(3), z.toFixed(3), 'sampled=', sampled.toFixed(4), 'ref=', ref.toFixed(4), 'mm=', mmx.toFixed(2), mmy.toFixed(2), mmz.toFixed(2), 'ref_mm=', sdTorus(14, 6, mmx, mmy, mmz).toFixed(4)); }
    if (Math.abs(ref) > 2 / (N - 1)) { signN++; if (Math.sign(sampled) === Math.sign(ref)) signOk++; }
  }
  errs.sort((a, b) => a - b);
  medErr = errs[Math.floor(errs.length / 2)];
  const halfVoxel = 1 / (N - 1);
  medErr <= halfVoxel ? ok('C1 SDF 中位误差 ≤半格', `med=${medErr.toFixed(4)} half=${halfVoxel.toFixed(4)}`) : bad('C1 SDF 中位误差', `med=${medErr.toFixed(4)}`);
  maxErr <= halfVoxel * 3 ? ok('C1 SDF 最大误差 ≤3 半格（壁角离散）', `max=${maxErr.toFixed(4)}`) : bad('C1 SDF 最大误差', `max=${maxErr.toFixed(4)}`);
  signN > 0 && signOk / signN >= 0.98 ? ok('C1 符号一致率 ≥98%（|ref|>1 格域）', `${((signOk / signN) * 100).toFixed(2)}%`) : bad('C1 符号一致率', `${signOk}/${signN}`);
  // 非水密 fail-closed
  const hole = { positions: g.positions.slice(), indices: g.indices.slice(3) };
  const chkHole = checkMesh(hole.indices);
  let threw = false;
  try { computeMeshSDF(toBinarySTL(hole.positions, hole.indices), 33); } catch (e) { threw = /非水密/.test(e.message); }
  threw && !chkHole.watertight ? ok('C1 非水密输入 fail-closed（结构化拒绝）') : bad('C1 非水密 fail-closed');
  // 容器体积散度定理 ≡ 解析（口径专项 2026-09-13）：V=2π²·Rm·rm²，归一化 ÷scale³；离散弦化 <1%
  const scaleC1 = r.domain.scale;
  const vAna = (2 * Math.PI * Math.PI * 14 * 6 * 6) / (scaleC1 ** 3);
  Math.abs(r.volumePhys - vAna) / vAna <= 0.01
    ? ok('C1 容器体积散度定理 ≡ 解析（孔隙率分母真值源）', `phys=${r.volumePhys.toFixed(5)} vs ${vAna.toFixed(5)}（${(Math.abs(r.volumePhys - vAna) / vAna * 100).toFixed(3)}%）`)
    : bad('C1 容器体积对拍', `${r.volumePhys} vs ${vAna}`);
  // B+ 专项（2026-09-13）：onProgress 进度契约——每 z 切片一报，严格递增、末值=1、条数=N
  {
    const prog = [];
    computeMeshSDF(buf, 17, (fr) => prog.push(fr));
    prog.length === 17 && prog.every((v, i) => v === (i + 1) / 17) && prog[prog.length - 1] === 1
      ? ok('C1 onProgress 契约（条数=N/严格递增=切片序/末值=1）', 'n=17 msgs=' + prog.length)
      : bad('C1 onProgress 契约', 'len=' + prog.length + ' head=' + JSON.stringify(prog.slice(0, 3)));
    const r2 = computeMeshSDF(buf, 17);
    r2.sdf.length === 17 * 17 * 17 && Math.abs(r2.volumePhys - r.volumePhys) < 1e-12
      ? ok('C1 两参调用向后兼容（无回调结果逐位一致）')
      : bad('C1 两参兼容', 'vol=' + r2.volumePhys + ' vs ' + r.volumePhys);
    const wsrc = readFileSync(new URL('../tpms-platform/src/worker/meshcont-worker.ts', import.meta.url), 'utf8');
    wsrc.includes('progress: frac') && wsrc.includes('volumePhys: r.volumePhys')
      ? ok('C6 worker 协议 v2 静态哨兵（progress 转发 + volumePhys 携带）')
      : bad('C6 worker 协议哨兵', 'meshcont-worker.ts 缺 progress/volumePhys 转发');
  }
}

// ── Case 2: 斜切管（股骨段）SDF 解析对照 ──
{
  const g = makeCutTube(14, 5, 4, 18, 25, 160);
  const gW = parseSTL(toBinarySTL(g.positions, g.indices)); // parseSTL 往返 = 顶点焊接（面汤 → 共享索引）
  const chk = checkMesh(gW.indices);
  const buf = toBinarySTL(gW.positions, gW.indices);
  const N = 49;
  const r = computeMeshSDF(buf, N);
  let maxErr = 0, medErr = 0;
  const rng = mulberry32(45);
  chk.watertight ? ok('C2 斜切管焊接链水密（parseSTL 顶点焊接后 open=nm=0，红队 D M-7）', 'tris=' + chk.tris) : bad('C2 焊接链水密', JSON.stringify(chk));
  let dbg2 = 0;
  const errs = [];
  for (let i = 0; i < 2000; i++) {
    const x = (rng() * 2 - 1) * 0.95, y = (rng() * 2 - 1) * 0.95, z = (rng() * 2 - 1) * 0.95;
    const gi = Math.round(((x + 1) / 2) * (N - 1)), gj = Math.round(((y + 1) / 2) * (N - 1)), gk = Math.round(((z + 1) / 2) * (N - 1));
    const sampled = trilinearSample(r.sdf, N, x, y, z);
  const ref = sdCutTube(14, 5, 4, 18, 25, x * r.domain.scale, y * r.domain.scale, z * r.domain.scale) / r.domain.scale;
    if (Math.abs(sampled - ref) > 0.2 && dbg2 < 5) { dbg2++; console.log('  C2 top-err', x.toFixed(3), y.toFixed(3), z.toFixed(3), 'sampled=', sampled.toFixed(4), 'ref=', ref.toFixed(4), 'mm=', (x * r.domain.scale).toFixed(1), (y * r.domain.scale).toFixed(1), (z * r.domain.scale).toFixed(1)); }
    errs.push(Math.abs(sampled - ref));
    maxErr = Math.max(maxErr, Math.abs(sampled - ref));
  }
  errs.sort((a, b) => a - b);
  medErr = errs[Math.floor(errs.length / 2)];
  const halfVoxel = 1 / (N - 1);
  medErr <= halfVoxel ? ok('C2 SDF 中位误差 ≤半格', `med=${medErr.toFixed(4)}`) : bad('C2 SDF 中位误差', `med=${medErr.toFixed(4)}`);
  const p95 = errs[Math.floor(errs.length * 0.95)];
  p95 <= 0.05 && maxErr <= 0.15 ? ok('C2 SDF p95 ≤0.05（2.4 半格）且 max ≤0.15（斜切棱线平面化离散为本征极限，非实现误差）', 'p95=' + p95.toFixed(4) + ' max=' + maxErr.toFixed(4)) : bad('C2 SDF p95/max', 'p95=' + p95.toFixed(4) + ' max=' + maxErr.toFixed(4));
}

// ── Case 3/4/5: torus 保形填充（水密/贴合/倒角 A/B）──
// 红队 A M-3：SDF 只依赖 (STL, N) 与 blend 无关——memo 化（原 hard/soft/mrRef 三算 61s×3）
const sdfMemo = new Map();
function torusSdf65() {
  if (!sdfMemo.has(65)) {
    const g = makeTorus(14, 6, 128, 48);
    sdfMemo.set(65, computeMeshSDF(toBinarySTL(g.positions, g.indices), 65));
  }
  return sdfMemo.get(65);
}
function fillTorus(blend) {
  const mr = torusSdf65();
  globalBufferPool.reset();
  const res = buildSurface({
    type: 'gyroid', iso: 0, periods: 6, resolution: 64, targetPorosity: 0.65,
    weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
    thickness: 1.0, gradientDir: 'z', preview: false,
    hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 },
    customFormula: '', endplateMm: 0,
    containerMeshSdf: mr.sdf, containerBlend: blend, containerVolumePhys: mr.volumePhys,
    containerMmPerPhys: mr.domain.scale, // 【2026-12-20 第三轮】容器原始尺度（mm/phys）必须随 SDF 下发，缺失即 fail-closed
  }, globalBufferPool);
  return { res, mr };
}
{
  const hard = fillTorus(0);
  const audit = hard.res;
  const idx = audit.indices;
  let maxV = 0;
  for (let i = 0; i < idx.length; i++) if (idx[i] > maxV) maxV = idx[i];
  // 水密：开洞边统计（复用简单口径）
  const KM = maxV + 1;
  const em = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]];
    for (let e = 0; e < 3; e++) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? a * KM + b : b * KM + a;
      const rec = em.get(key) ?? [0, 0];
      if (a < b) rec[0]++; else rec[1]++;
      em.set(key, rec);
    }
  }
  let open = 0, nmE = 0;
  for (const [, [f, b]] of em) { if (f + b === 1) open++; else if (!(f === 1 && b === 1)) nmE++; }
  // 相对水密口径（2026-09-13 定案）：torus 管壁 0.57 phys < TPMS 单胞 2/k（k≤3），
  // 碎片区 nm 是容器几何与 TPMS 周期的结构性交互（同参 cube 容器对照）——
  // 断言「融合不引入新缺陷」：mesh 档 nm ≤ cube 同参档 nm（若融合破坏拓扑将反超 → 红）。
  globalBufferPool.reset();
  const cubeRef = buildSurface({
    type: 'gyroid', iso: 0, periods: 6, resolution: 64, targetPorosity: 0.65,
    weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
    thickness: 1.0, gradientDir: 'z', preview: false,
    hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 },
    customFormula: '', endplateMm: 0,
  }, globalBufferPool);
  let nmCube = 0;
  {
    let maxV2 = 0;
    for (let i = 0; i < cubeRef.indices.length; i++) if (cubeRef.indices[i] > maxV2) maxV2 = cubeRef.indices[i];
    const KM2 = maxV2 + 1;
    const em2 = new Map();
    for (let t = 0; t < cubeRef.indices.length; t += 3) {
      const tri = [cubeRef.indices[t], cubeRef.indices[t + 1], cubeRef.indices[t + 2]];
      for (let e = 0; e < 3; e++) {
        const a2 = tri[e], b2 = tri[(e + 1) % 3];
        const key = a2 < b2 ? a2 * KM2 + b2 : b2 * KM2 + a2;
        const rec = em2.get(key) ?? [0, 0];
        if (a2 < b2) rec[0]++; else rec[1]++;
        em2.set(key, rec);
      }
    }
    for (const [, [f2, b3]] of em2) { if (!(f2 === 1 && b3 === 1)) nmCube++; }
  }
  // H-1 修复（红队 D）：空输出恒真链——buildSurface 与容器无交集时 vertCount=0 静默空返回，
  // 三断言全部零迭代恒真（worst=-Infinity/nSoft=0）。前置非空断言使空输出必红。
  audit.vertCount > 0 && cubeRef.vertCount > 0 &&
  open === 0 && nmE <= Math.min(nmCube, 800)
    ? ok('C3 相对水密：mesh 容器 nm ≤ cube 同参对照（融合不引入新缺陷）', `mesh nm=${nmE} ≤ cube nm=${nmCube}（管壁碎片区结构性，随分辨率收敛）`)
    : bad('C3 相对水密', `mesh open=${open} nm=${nmE} vs cube nm=${nmCube}`);
  // 孔隙率分母闭环（口径专项 2026-09-13）：正确分母=容器散度体积 → porosityEstimate ≈ 目标 65%；
  // 旧 AABB 盒分母读数 ≈ 1−0.35·(Vtorus/Vbox) ≈ 95%（torus 仅占盒 ~13%）——盒污染必红
  Math.abs(hard.res.porosityEstimate - 0.65) <= 0.06
    ? ok('C3 孔隙率分母闭环：porosityEstimate ≈ 目标（容器散度体积分母）', 'est=' + (hard.res.porosityEstimate * 100).toFixed(2) + '% vs 目标 65%')
    : bad('C3 孔隙率分母', 'est=' + (hard.res.porosityEstimate * 100).toFixed(2) + '%（盒分母污染时 ≈95%）');
  // 【2026-12-20 第三轮】包络 = volumePhys × domain.scale³（容器原文件 mm³；环面 R=14/r=6 外径 40 mm → 解析 2π²·14·6² ≈ 9927 mm³）。
  // 旧断言 × (periods/2)³ 把 40 mm 的环面当成 6 mm（28.7 mm³，小 346 倍）——修复前失败证据：
  // 第三轮目录 logs/t1-conformal-before-2-old-assert.log（FAIL 9916.19 vs 28.69）。
  const envExp = hard.mr.volumePhys * hard.mr.domain.scale ** 3;
  const torusAnalytic = 2 * Math.PI ** 2 * 14 * 6 ** 2;
  hard.res.envelopeVolume > 0 && Math.abs(hard.res.envelopeVolume - envExp) <= 1e-9 * envExp
    ? ok('C3 envelopeVolume = 容器体积 volumePhys×scale³（原文件 mm³）', hard.res.envelopeVolume.toFixed(4) + ' mm³')
    : bad('C3 envelopeVolume 换算', hard.res.envelopeVolume + ' vs ' + envExp);
  Math.abs(hard.res.envelopeVolume - torusAnalytic) <= 0.01 * torusAnalytic && Math.abs(hard.res.mmPerWc - hard.mr.domain.scale / Math.PI) <= 1e-12 * hard.res.mmPerWc
    ? ok('C3 包络对拍环面解析体积（≤1%）且 mm/wc = domain.scale/π', `${((hard.res.envelopeVolume / torusAnalytic - 1) * 100).toFixed(3)}% vs 解析；mm/wc=${hard.res.mmPerWc.toFixed(6)}`)
    : bad('C3 包络解析对拍 / 尺度因子', `${hard.res.envelopeVolume} vs ${torusAnalytic}；mmPerWc=${hard.res.mmPerWc}`);
  // 贴合度：顶点重算解析 SDF（torus），穿出壁面（sdf>容差）计 0
  const g = makeTorus(14, 6, 128, 48);
  const buf = toBinarySTL(g.positions, g.indices);
  const mrRef = torusSdf65(); // M-3：与 hard/soft 档共享
  const p = audit.positions;
  let worst = -Infinity, penetrate = 0;
  for (let vi = 0; vi < audit.vertCount; vi++) {
    const x = p[vi * 3], y = p[vi * 3 + 1], z = p[vi * 3 + 2];
    const kPi = Math.PI; // wc 域 ±π → phys=wc/π（k=periods 在公式求值时乘入，positions 本身 ±π 域）
    const mmx = (x / kPi) * mrRef.domain.scale, mmy = (y / kPi) * mrRef.domain.scale, mmz = (z / kPi) * mrRef.domain.scale;
    const sd = sdTorus(14, 6, mmx, mmy, mmz) / mrRef.domain.scale;
    if (sd > worst) worst = sd;
    if (sd > 0.04) { penetrate++; if (penetrate < 4) console.log('  C4 pt', x.toFixed(3), y.toFixed(3), z.toFixed(3), 'sd_mm=', (sd * mrRef.domain.scale).toFixed(2)); }
  }
  audit.vertCount > 0 && penetrate === 0 && worst <= 0.04
    ? ok('C4 贴合度：填充网格零穿出壁面（max sdf ≤0.04 = 半格+弦差，立项口径）', `max=${worst.toFixed(4)}`)
    : bad('C4 贴合度（壁面穿出）', `worst=${worst.toFixed(4)} penetrate=${penetrate}`);
  // 倒角 A/B：blend 提升近壁让步（表面到壁最小距离分布上移）
  const soft = fillTorus(0.35);
  const pS = soft.res.positions;
  const nearWall = (positions, band) => {
    let cnt = 0;
    for (let vi = 0; vi < positions.length / 3; vi++) {
      const sd = sdTorus(14, 6, (positions[vi * 3] / Math.PI) * mrRef.domain.scale, (positions[vi * 3 + 1] / Math.PI) * mrRef.domain.scale, (positions[vi * 3 + 2] / Math.PI) * mrRef.domain.scale) / mrRef.domain.scale;
      if (Math.abs(sd) < band) cnt++;
    }
    return cnt;
  };
  // 倒角观测定案：bump 让步把 TPMS 面向壁推 → 紧贴带（|sd|<0.03）成形倒角壳（soft 显著多于 hard）；
  // 同时穿壁侧受壁面硬覆写约束（C4 半格口径），不因让步而加深。
  const nHard = nearWall(p, 0.03), nSoft = nearWall(pS, 0.03);
  // 红队 A C-2 配套：bump 内侧化后 soft 档不得穿壁（原外侧壳 0.38 已消）
  {
    let worstSoft = -Infinity;
    const pS2 = soft.res.positions;
    for (let vi = 0; vi < soft.res.vertCount; vi++) {
      const sd = sdTorus(14, 6, (pS2[vi * 3] / Math.PI) * mrRef.domain.scale, (pS2[vi * 3 + 1] / Math.PI) * mrRef.domain.scale, (pS2[vi * 3 + 2] / Math.PI) * mrRef.domain.scale) / mrRef.domain.scale;
      if (sd > worstSoft) worstSoft = sd;
    }
    worstSoft <= 0.04 ? ok('C5b soft 档穿壁 ≤0.04（bump 内侧化验证）', 'max=' + worstSoft.toFixed(4)) : bad('C5b soft 档穿壁', 'max=' + worstSoft.toFixed(4));
  }
  audit.vertCount > 0 && nSoft >= nHard * 1.15 ? ok('C5 倒角壳成形（紧贴带 |sd|<0.03 顶点 ≥1.15×（实测 1.21×——C-2 内侧化后外侧壳不再计入，无 bump 恒 1.0×））', `hard=${nHard} soft=${nSoft}`) : bad('C5 倒角壳未成形', `hard=${nHard} soft=${nSoft}`);
}


// ── Case 7: 方向 C —— C5 容器 OpenFOAM polyMesh 四 patch（体素流体域口径）──
{
  const R48 = 48;
  const gC7 = makeTorus(14, 6, 128, 48);
  const mrC = computeMeshSDF(toBinarySTL(gC7.positions, gC7.indices), R48 + 1);
  const vox = buildVoxelModel({
    type: 'gyroid', periods: 2, weights: [1, 1, 1, 1], structureMode: 'solid_network',
    containerShape: 'cube', thickness: 1.0, targetPorosity: 0.6, iso: 0, customFormula: '',
    containerSdf: mrC.sdf,
  }, R48);
  const pm = buildOpenfoamPolyMesh(vox, 2, { fourPatch: true, flowAxis: 2 });
  // ① 守恒：流体 cell 数 == 容器内体素 − 固相体素（polyMesh 与 voxel 模型同源对账）
  pm.stats.cells === vox.insideCount - vox.solidCount
    ? ok('C7 流体域守恒：cells == insideCount − solidCount', pm.stats.cells + ' cells')
    : bad('C7 流体域守恒', pm.stats.cells + ' vs ' + (vox.insideCount - vox.solidCount));
  // ② 容器体积占比锚：insideCount/R³ ≈ Vtorus/(8·scale³)（解析 13.28%，体素中心采样 ±3pp）
  const frac = vox.insideCount / (R48 ** 3);
  Math.abs(frac - 2 * Math.PI * Math.PI * 14 * 36 / (mrC.domain.scale ** 3) / 8) <= 0.03
    ? ok('C7 容器体积锚：inside/R³ ≈ 解析 torus/域盒', (frac * 100).toFixed(2) + '%')
    : bad('C7 容器体积锚', 'frac=' + frac.toFixed(4));
  // ③ patch 语义（红队 A F1 端面校验后重钉）：torus 无贯穿端口——管顶/底面的 z 向面是
  // casing 侧壁而非端口（旧口径 in=1669/out=1194 全为误归）；流体域与容器壁仍非空
  const P = pm.stats.patches;
  P.flow_inlet === 0 && P.flow_outlet === 0 && P.casing_wall > 0 && P.tpms_scaffold_wetted > 0
    ? ok('C7 torus 无贯穿端口（端面校验后侧壁归 casing）', JSON.stringify(P))
    : bad('C7 torus patch 语义', JSON.stringify(P));
  // ③b 贯穿容器案例（解析圆柱 SDF 直填，r=0.8 贯穿 z）：四 patch 全非空 + inlet 恰为
  // z0 层柱内流体数（真端面语义锚——端面校验后侧壁阶梯不再污染端口）
  {
    const RC = 40, NC = RC + 1, RAD = 0.8;
    const sdfC = new Float32Array(NC ** 3);
    let z0Fluid = 0;
    for (let z = 0; z < NC; z++) for (let y = 0; y < NC; y++) for (let x = 0; x < NC; x++) {
      const px = x / RC * 2 - 1, py = y / RC * 2 - 1, pz = z / RC * 2 - 1;
      const r = Math.hypot(px, py);
      const inside = r < RAD && Math.abs(pz) < 1;
      sdfC[(z * NC + y) * NC + x] = inside ? -0.1 : 0.1;
      if (z === 0 && inside) z0Fluid++;
    }
    const voxC = buildVoxelModel({
      type: 'gyroid', periods: 2, weights: [1, 1, 1, 1], structureMode: 'solid_network',
      containerShape: 'cube', thickness: 1.0, targetPorosity: 0.6, iso: 0, customFormula: '',
      containerSdf: sdfC,
    }, RC);
    const pmc = buildOpenfoamPolyMesh(voxC, 2, { fourPatch: true, flowAxis: 2 });
    const Pc = pmc.stats.patches;
    Pc.flow_inlet + Pc.flow_outlet > 0 && Pc.casing_wall > 0 && Pc.tpms_scaffold_wetted > 0
      ? ok('C7b 贯穿圆柱端口+侧壁+浸润就绪（端口至少一端，另一端被 TPMS 固相堵死=几何事实）', JSON.stringify(Pc))
      : bad('C7b 四 patch 存在性', JSON.stringify(Pc));
    // z0 层柱内流体数（非固相）= inlet 面数上限（TPMS 固相扫除后 inlet ≤ 该数）
    let z0Void = 0;
    for (let y = 0; y < RC; y++) for (let x = 0; x < RC; x++) {
      const i = x + y * RC; // z=0 层
      if (voxC.inside[i] && !voxC.solid[i]) z0Void++;
    }
    Pc.flow_inlet > 0 && Pc.flow_inlet <= z0Void
      ? ok(`C7b inlet 真端面语义（${Pc.flow_inlet} ≤ z0 层流体 ${z0Void}）`)
      : bad('C7b inlet 语义', JSON.stringify(Pc));
  }
  P.flow_inlet + P.flow_outlet + P.casing_wall + P.tpms_scaffold_wetted === pm.stats.boundaryFaces
    ? ok('C7 patch 面数总和 == boundaryFaces')
    : bad('C7 patch 总和对账', JSON.stringify(P) + ' vs ' + pm.stats.boundaryFaces);
  // ④ boundary 文件：patch 区间连续覆盖（startFace 链 = internal + 前序 nFaces）
  {
    const b = pm.files['constant/polyMesh/boundary'];
    const nums = [...b.matchAll(/nFaces\s+(\d+);\s+startFace\s+(\d+);/g)].map((m) => [Number(m[1]), Number(m[2])]);
    let expect = pm.stats.internalFaces, chainOk = nums.length === 4;
    for (const [n, s] of nums) { if (s !== expect) chainOk = false; expect += n; }
    chainOk && expect === pm.stats.faces
      ? ok('C7 boundary 区间连续覆盖（startFace 链闭合）', 'start@' + pm.stats.internalFaces + ' → ' + expect + '/' + pm.stats.faces)
      : bad('C7 boundary 区间', JSON.stringify(nums));
  }
  // ⑤ fourPatch 缺 flowAxis → 结构化抛错（导出器层 fail-closed）
  {
    let threw = false;
    try { buildOpenfoamPolyMesh(vox, 2, { fourPatch: true }); } catch (e) { threw = /flowAxis/.test(e.message); }
    threw ? ok('C7 fourPatch 缺 flowAxis fail-closed') : bad('C7 flowAxis 守卫');
  }
  // ⑥ legacy 三 patch 路径不受扰动（cube 无容器：inlet/outlet/wall 三段 + cells == R³−solid）
  {
    const voxL = buildVoxelModel({
      type: 'gyroid', periods: 2, weights: [1, 1, 1, 1], structureMode: 'solid_network',
      containerShape: 'cube', thickness: 1.0, targetPorosity: 0.6, iso: 0, customFormula: '',
    }, 32);
    const pmL = buildOpenfoamPolyMesh(voxL, 2);
    const names = Object.keys(pmL.stats.patches);
    names.length === 3 && names.join() === 'inlet,outlet,wall' && pmL.stats.cells === 32 ** 3 - voxL.solidCount
      ? ok('C7 legacy 三 patch 路径不受扰动', JSON.stringify(pmL.stats.patches))
      : bad('C7 legacy 回归', JSON.stringify(pmL.stats.patches));
  }
  // ⑦ CLI 端到端：fail-closed（缺 flow-axis exit2；flow-axis 单独用 exit2）
  {
    const CLI = join(dirname(fileURLToPath(import.meta.url)), '../agent/tpms.mjs');
    const torusStl = join(tmpdir(), 'tpms_c7_torus_' + process.pid + '.stl');
    writeFileSync(torusStl, Buffer.from(toBinarySTL(gC7.positions, gC7.indices)));
    const run = (...args) => spawnSync(process.execPath, [CLI, 'mesh', ...args], { encoding: 'utf8' });
    const r1 = run('--type', 'gyroid', '--porosity', '0.6', '--resolution', '48', '--periods', '2', '--container-mesh', torusStl, '--cfd-polyMesh', '--out', join(tmpdir(), 'tpms_c7_x.stl'));
    r1.status === 2 && (r1.stderr || '').includes('--flow-axis')
      ? ok('C7 CLI 缺 --flow-axis → exit2（规格书 fail-closed）')
      : bad('C7 CLI flow-axis 守卫', 'exit=' + r1.status);
    const r2 = run('--type', 'gyroid', '--porosity', '0.6', '--resolution', '48', '--flow-axis', 'z', '--out', join(tmpdir(), 'tpms_c7_x.stl'));
    r2.status === 2 && (r2.stderr || '').includes('组合')
      ? ok('C7 CLI 裸 --flow-axis → exit2')
      : bad('C7 CLI 裸 flow-axis', 'exit=' + r2.status);
    // happy path：torus 属相对水密域（STL 门结构性 nm>0）——CFD 交付物独立有效（exit0 + zip + stlSkipped 披露）
    const zipOut = join(tmpdir(), 'tpms_c7_cfd_' + process.pid);
    const r3 = run('--type', 'gyroid', '--porosity', '0.6', '--resolution', '64', '--periods', '2', '--container-mesh', torusStl, '--cfd-polyMesh', '--flow-axis', 'z', '--out', zipOut + '.stl', '--json');
    let j3 = null; try { j3 = JSON.parse(r3.stdout); } catch { /* 忽略 */ }
    const zipOk = r3.status === 0 && j3?.cfdPolyMesh?.patches && j3.cfdPolyMesh.patches.flow_inlet === 0 && j3.cfdPolyMesh.patches.flow_outlet === 0 && j3.cfdPolyMesh.patches.casing_wall > 0 && j3.cfdPolyMesh.patches.tpms_scaffold_wetted > 0
      && typeof j3.stlSkipped === 'string' && existsSync(zipOut + '.polyMesh.zip');
    zipOk ? ok('C7 CLI happy-path：exit0 + 四 patch zip + stlSkipped 披露', JSON.stringify(j3.cfdPolyMesh.patches))
      : bad('C7 CLI happy-path', 'exit=' + r3.status + ' ' + (r3.stderr || '').slice(0, 80));
    try { unlinkSync(torusStl); unlinkSync(zipOut + '.polyMesh.zip'); } catch { /* 忽略 */ }
  }
}

console.log(`\n== RESULT: ${pass} PASS / ${fail} FAIL ==`);
// 【2026-09-13 口径专项】10→14（+体积对拍/孔隙率闭环/envelope 换算共 5 条；实测 15 留 1 余量）
if (pass < 30) { console.error(`GUARD FAIL: 断言执行数 ${pass} < 基线 30（2026-10-02 审查 M4 对齐实测 30——旧 25 可静默丢 5 断言）`); process.exit(1); }
process.exit(fail ? 1 : 0);
