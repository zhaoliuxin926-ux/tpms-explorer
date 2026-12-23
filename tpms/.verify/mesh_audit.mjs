/**
 * mesh_audit.mjs —— 网格本体质量审计（纯 Node，无浏览器）
 *
 * 守护对象：「STL 不可用」类缺陷。历史教训：
 *  - Surface Nets 面提取不检查网格边穿越 → 内部裂缝边界边 / 非流形边
 *  - 三角形缠绕与场梯度无关（靠法线点积事后翻转）
 *  - Laplacian 平滑使表面积/体积系统性收缩 5-9%
 *
 * 指标（对 buildSurface 返回的三角网格）：
 *  - degenTris       零面积/重复顶点三角形（应为 0）
 *  - openEdges       仅被 1 个三角形引用的边（裂缝边界，应为 0 = 水密）
 *  - nonManifoldEdges 被超过 2 个三角形引用的边（理想 0；门禁容差档 max(256, 0.2%·E)、
 *    倍频族 0.8%·E——dual 面提取鞍点掐捏已知极限）
 *  - misorientedEdges 被两边共享但两条有向边同向（定向不一致；理想 0，容差 0.4%·E）
 *  - volRelErr       发散定理体积 vs Monte Carlo 孔隙率推算固相体积的相对误差
 *
 * 运行：node mesh_audit.mjs [--json out.json]
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLATFORM = join(HERE, '../tpms-platform');

// ── 用项目自带 rolldown 打当前 TS 源码为临时 ESM bundle（保证测的是源码而非产物）──
const BUNDLE = join(tmpdir(), 'tpms_mesh_audit_bundle.mjs');
{
  const entry = join(tmpdir(), 'tpms_mesh_audit_entry.ts');
  const mods = [
    'src/geometry/surface-nets.ts:buildSurface',
    'src/geometry/buffer-pool.ts:globalBufferPool',
    'src/core/units.ts:wcToMmFactor,RES_CAP_HD',
    'src/core/tpms-functions.ts:getTpmsFunction,TPMS_FUNCTIONS',
    'src/core/export-gate-recs.ts:buildExportBlockRecommendations,getExportGateMatrix,EXPORT_ESCALATE_PER_PERIOD,MAX_EXPORT_PERIODS',
  ];
  writeFileSync(entry, mods.map((m) => {
    const [f, names] = m.split(':');
    return `export { ${names} } from ${JSON.stringify(join(PLATFORM, f))};`;
  }).join('\n'));
  const rolldown = join(PLATFORM, 'node_modules/.bin/rolldown' + (process.platform === 'win32' ? '.cmd' : ''));
  if (!existsSync(rolldown)) { console.error('rolldown 不存在:', rolldown); process.exit(1); }
  const r = spawnSync(`"${rolldown}" "${entry}" --format esm --file "${BUNDLE}"`, { shell: true, encoding: 'utf8' });
  if (r.status !== 0) { console.error('rolldown 打包失败:', r.stdout, r.stderr); process.exit(1); }
}
const {
  buildSurface,
  globalBufferPool,
  wcToMmFactor,
  RES_CAP_HD,
  getTpmsFunction,
  TPMS_FUNCTIONS,
  buildExportBlockRecommendations,
  getExportGateMatrix,
  EXPORT_ESCALATE_PER_PERIOD,
  MAX_EXPORT_PERIODS,
} = await import(pathToFileURL(BUNDLE));

/**
 * 连续公式 MC 固相分数（权威参照，无格子量化偏差）。
 * 与 surface-nets 的 tpmsAt 语义一致：solid: v<bias；shell/gradient_shell: (v)²−(t/2·scale)²>0。
 */
function continuousSolidFraction(tc, isoUsed, samples = 1_200_000) {
  const k = tc.k, R = tc.R;
  const half = Math.PI;
  const w = tc.weights ?? [1, 1, 1, 1];
  const fn = getTpmsFunction(tc.type === 'custom' ? 'custom' : tc.type, tc.customFormula ?? '');
  const cyl = tc.container === 'cylinder';
  const grad = tc.mode === 'gradient_shell';
  let solid = 0, inside = 0;
  let seed = 123456789;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let s = 0; s < samples; s++) {
    const px = rnd() * 2 - 1, py = rnd() * 2 - 1, pz = rnd() * 2 - 1;
    const bound = cyl ? Math.max(px * px + py * py - 1, Math.abs(pz) - 1)
      : Math.max(Math.abs(px) - 1, Math.max(Math.abs(py) - 1, Math.abs(pz) - 1));
    if (bound >= 0) continue;
    inside++;
    const mx = px * half * k, my = py * half * k, mz = pz * half * k;
    const v = fn(mx, my, mz, w);
    let f;
    if (tc.mode === 'solid_network') f = isoUsed - v;
    else if (grad) {
      let scale;
      if (tc.gradientDir === 'radial') scale = Math.max(1.5 - Math.min((px * px + py * py) / 2, 1.4), 0.1);
      else if (tc.gradientDir === 'spherical') scale = Math.max(1.5 - Math.min((px * px + py * py + pz * pz) / 3, 1.4), 0.1);
      else scale = 1.5 - (pz + 1) * 0.5;
      f = v * v - (isoUsed * scale) * (isoUsed * scale);
    } else f = v * v - isoUsed * isoUsed;
    if (f > 0) solid++;
  }
  return inside > 0 ? solid / inside : 0;
}

/** 网格拓扑审计：输入 positions/indices，返回缺陷计数与发散体积 */
function auditMesh(positions, indices, normals) {
  const triCount = indices.length / 3 | 0;
  let degenTris = 0;
  // 有向边计数：key = min*KEY_MUL + max
  let maxVert = 0;
  for (let i = 0; i < indices.length; i++) if (indices[i] > maxVert) maxVert = indices[i];
  const KEY_MUL = maxVert + 1;
  const edgeOut = new Map();   // 无向边 key → [ab方向数, ba方向数]
  for (let t = 0; t < triCount; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    if (a === b || b === c || a === c) { degenTris++; continue; }
    const tris = [[a, b], [b, c], [c, a]];
    for (const [u, v] of tris) {
      const k = u < v ? u * KEY_MUL + v : v * KEY_MUL + u;
      let rec = edgeOut.get(k);
      if (!rec) { rec = [0, 0]; edgeOut.set(k, rec); }
      if (u < v) rec[0]++; else rec[1]++;
    }
  }
  // 零面积三角形（几何退化但索引互异）
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3, i1 = indices[t * 3 + 1] * 3, i2 = indices[t * 3 + 2] * 3;
    if (i0 === i1 || i1 === i2 || i0 === i2) continue; // 已计入 degenTris
    const ax = positions[i1] - positions[i0], ay = positions[i1 + 1] - positions[i0 + 1], az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0], by = positions[i2 + 1] - positions[i0 + 1], bz = positions[i2 + 2] - positions[i0 + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    if (cx * cx + cy * cy + cz * cz <= 1e-18) degenTris++;
  }
  let openEdges = 0, nonManifoldEdges = 0, misorientedEdges = 0;
  for (const [, [ab, ba]] of edgeOut) {
    const total = ab + ba;
    if (total === 1) openEdges++;
    else if (total > 2) nonManifoldEdges++;
    else if ((ab === 0 || ba === 0)) misorientedEdges++; // total==2 但同向
  }
  // 发散定理有符号体积（域 [-π,π]，未缩放；mm³ 换算后同比例比较）
  let vol6 = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3, i1 = indices[t * 3 + 1] * 3, i2 = indices[t * 3 + 2] * 3;
    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  let zeroNormals = 0;
  if (normals) {
    for (let i = 0; i < normals.length / 3 | 0; i++) {
      if (Math.abs(normals[i * 3]) + Math.abs(normals[i * 3 + 1]) + Math.abs(normals[i * 3 + 2]) < 1e-6) zeroNormals++;
    }
  }
  return { triCount, degenTris, openEdges, nonManifoldEdges, misorientedEdges, zeroNormals, signedVol: vol6 / 6 };
}

const CASES = [
  // 轴向切片（custom sin(ax)）：只激活单轴边的提取器，用于定位轴向缠绕错误
  { name: 'slabX sin(x) 50%', type: 'custom', customFormula: 'sin(x)', mode: 'solid_network', p: 0.50, k: 2, R: 48 },
  { name: 'slabY sin(y) 50%', type: 'custom', customFormula: 'sin(y)', mode: 'solid_network', p: 0.50, k: 2, R: 48 },
  { name: 'slabZ sin(z) 50%', type: 'custom', customFormula: 'sin(z)', mode: 'solid_network', p: 0.50, k: 2, R: 48 },
  { name: 'gyroid solid75 k3 R61', type: 'gyroid', mode: 'solid_network', p: 0.75, k: 3, R: 61 },
  { name: 'diamond solid75 k3 R61', type: 'diamond', mode: 'solid_network', p: 0.75, k: 3, R: 61 },
  { name: 'schwarz shell70 k3 R61', type: 'schwarz', mode: 'shell', p: 0.70, k: 3, R: 61 },
  { name: 'gyroid shell80 k5 R89', type: 'gyroid', mode: 'shell', p: 0.80, k: 5, R: Math.min(96, 19 + 5 * 14) },
  { name: 'schwarz solid50 k1 R33', type: 'schwarz', mode: 'solid_network', p: 0.50, k: 1, R: Math.min(64, 19 + 14) },
  // 扩展覆盖：容器 / 混合 / 梯度壳 / preview 低分辨率
  { name: 'gyroid solid75 k3 R61 CYLINDER', type: 'gyroid', mode: 'solid_network', p: 0.75, k: 3, R: 61, container: 'cylinder' },
  // 【C1 圆柱容器短边焊接解锁回归】亚格距非流形短边（≤0.6·hStep）焊接+顶点紧缩后严格水密（open=nm=degen=0）
  { name: 'C1 gyroid solid80 k2 R64 CYLINDER(strict)', type: 'gyroid', mode: 'solid_network', p: 0.80, k: 2, R: 64, container: 'cylinder', strictWatertight: true },
  { name: 'C1 diamond solid60 k1 R48 CYLINDER(strict)', type: 'diamond', mode: 'solid_network', p: 0.60, k: 1, R: 48, container: 'cylinder', strictWatertight: true },
  { name: 'C1 diamond solid70 k2 R64 CYLINDER(strict)', type: 'diamond', mode: 'solid_network', p: 0.70, k: 2, R: 64, container: 'cylinder', strictWatertight: true },
  { name: 'C1 schwarz solid80 k1 R48 CYLINDER(strict)', type: 'schwarz', mode: 'solid_network', p: 0.80, k: 1, R: 48, container: 'cylinder', strictWatertight: true },
  // 预设精确复现（骨支架 = gradient_shell×cylinder×p84，曾现撕裂）
  { name: 'PRESET bone gyroid gradZ cyl p84 t1.3', type: 'gyroid', mode: 'gradient_shell', p: 0.84, k: 3, R: 61, container: 'cylinder', gradientDir: 'z', thickness: 1.3 },
  { name: 'PRESET cyl×shell70 k3', type: 'gyroid', mode: 'shell', p: 0.70, k: 3, R: 61, container: 'cylinder' },
  { name: 'hybrid gyroid+diamond solid75', type: 'gyroid', mode: 'solid_network', p: 0.75, k: 3, R: 61, hybrid: { enabled: true, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 } },
  { name: 'gyroid gradient_shell75 k3 R61', type: 'gyroid', mode: 'gradient_shell', p: 0.75, k: 3, R: 61, gradientDir: 'z' },
  { name: 'gyroid gradshell RADIAL k3 R96(补偿)', type: 'gyroid', mode: 'gradient_shell', p: 0.75, k: 3, R: 96, gradientDir: 'radial', tolGrad: true },
  { name: 'gyroid gradshell SPHERICAL k3 R96(补偿)', type: 'gyroid', mode: 'gradient_shell', p: 0.75, k: 3, R: 96, gradientDir: 'spherical', tolGrad: true },
  { name: 'gyroid solid75 k3 R28 PREVIEW', type: 'gyroid', mode: 'solid_network', p: 0.75, k: 3, R: 28, preview: true },
  // 全曲面类型扫描 + 非对称权重
  { name: 'neovius solid75 k3 R96(倍频补偿)', type: 'neovius', mode: 'solid_network', p: 0.75, k: 3, R: 96, tol2k: true },
  { name: 'iwp solid75 k3 R96(倍频补偿)', type: 'iwp', mode: 'solid_network', p: 0.75, k: 3, R: 96, tol2k: true },
  { name: 'frd solid75 k3 R96(倍频补偿)', type: 'frd', mode: 'solid_network', p: 0.75, k: 3, R: 96, tol2k: true },
  { name: 'lidinoid solid75 k2 R61', type: 'lidinoid', mode: 'solid_network', p: 0.75, k: 2, R: 61 },
  { name: 'splitp solid75 k2 R61', type: 'splitp', mode: 'solid_network', p: 0.75, k: 2, R: 61 },
  // C2 第四批：fcky（低谐波，R48/R96 均可产——实测 nm=0，2026-09-11）
  { name: 'fcky solid60 k6 R61', type: 'fcky', mode: 'solid_network', p: 0.60, k: 6, R: 61 },
  // C2 第五批：cdd（谐波 3×，R96 可产 / R48 薄壁自触——与 dprime 同族，2026-09-11）
  { name: 'cdd solid60 k3 R96(谐波3×)', type: 'cdd', mode: 'solid_network', p: 0.60, k: 3, R: 96, tol2k: true },
  { name: 'diamond w=[1,1.2,0.8,1] solid75', type: 'diamond', mode: 'solid_network', p: 0.75, k: 3, R: 61, weights: [1, 1.2, 0.8, 1] },
  { name: 'gyroid w=[1.3,0.7,1.1] shell70', type: 'gyroid', mode: 'shell', p: 0.70, k: 3, R: 61, weights: [1.3, 0.7, 1.1, 1] },
  // C2 第六批（2026-09-15，jwf23 数据集）：R96 k2 探针实测全档水密可产（slotp R48 p0.5 miso 超陈如实登记，案例用 p0.6 档）
  { name: 'slotp solid60 k2 R96', type: 'slotp', mode: 'solid_network', p: 0.60, k: 2, R: 96 },
  { name: 'fs solid60 k2 R96', type: 'fs', mode: 'solid_network', p: 0.60, k: 2, R: 96 },
  { name: 'qstar solid60 k2 R96', type: 'qstar', mode: 'solid_network', p: 0.60, k: 2, R: 96 },
  { name: 'ws solid60 k2 R96', type: 'ws', mode: 'solid_network', p: 0.60, k: 2, R: 96 },
  // 红队回归（2026-08-27 攻击战果的修复守护）
  { name: 'RT 全零权重→必须抛错', type: 'gyroid', mode: 'solid_network', p: 0.75, k: 2, R: 41, weights: [0, 0, 0, 0], expectThrow: true },
  { name: 'RT NaN 公式→必须抛错', type: 'custom', customFormula: 'sqrt(-1)', mode: 'solid_network', p: 0.5, k: 2, R: 41, expectThrow: true },
  { name: 'RT 除零公式→必须抛错', type: 'custom', customFormula: '1/0', mode: 'solid_network', p: 0.5, k: 2, R: 41, expectThrow: true },
  // 超池红队边界随 C2 第二批场缓冲扩容同步上移：2.5M 采样点 ⇒ N=136³ > 2.5M（R≥135 超池）
  { name: 'RT 超容量 R140→必须抛错', type: 'gyroid', mode: 'solid_network', p: 0.75, k: 2, R: 140, expectThrow: true },
  { name: 'RT 混叠公式(守卫后)', type: 'custom', customFormula: 'sin(x*40)*sin(y*40)*sin(z*40)', mode: 'solid_network', p: 0.50, k: 5, R: 61, tolAlias: true },
];

let pass = true;
const results = [];
for (const tc of CASES) {
  const params = {
    type: tc.type, iso: 0, periods: tc.k, resolution: tc.R, targetPorosity: tc.p,
    weights: tc.weights ?? [1, 1, 1, 1], structureMode: tc.mode, containerShape: tc.container ?? 'cube',
    thickness: 1.0, gradientDir: tc.gradientDir ?? 'z',
    hybrid: tc.hybrid ?? { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 },
    customFormula: tc.customFormula ?? '', preview: !!tc.preview,
  };
  globalBufferPool.reset();
  let res = null, threw = null;
  try {
    res = buildSurface(params, globalBufferPool);
  } catch (e) {
    threw = e;
  }
  if (tc.expectThrow) {
    const okT = !!threw;
    console.log(`${tc.name}: ${okT ? '已抛错' : '未抛错!!'} ${threw ? '『' + threw.message + '』' : ''}`);
    results.push({ ...tc, threw: okT, msg: threw?.message });
    if (!okT) pass = false;
    console.log(`${okT ? 'PASS' : 'FAIL'}  ${tc.name}`);
    continue;
  }
  const a = auditMesh(res.positions, res.indices, res.normals);
  // 固相体积一致性：网格发散定理体积（换算 mm³）vs 连续公式 MC 参照 × 包络体积
  // （buildSurface 内置的格子中心 MC 对薄壳有量化偏差，只作旁证打印）
  const mm3 = Math.pow(wcToMmFactor(tc.k), 3);
  const meshVolMm3 = Math.abs(a.signedVol) * mm3;
  // hybrid 场无解析参照（alpha 混合），退回格子 MC（有量化偏差，阈值放宽到 8%）
  const isHybrid = !!tc.hybrid?.enabled;
  const contFrac = isHybrid ? NaN : continuousSolidFraction(tc, res.isoUsed);
  // hybrid 场无解析参照；porosityEstimate 已改为网格实测口径（自引用），
  // 故 hybrid 案例仅作拓扑/水密/定向守卫（volRelErr 置 NaN）
  const expectedSolid = contFrac * res.envelopeVolume;

  const volRelErr = isHybrid ? NaN : (expectedSolid > 0 ? (meshVolMm3 - expectedSolid) / expectedSolid : NaN);
  results.push({ ...tc, poroEst: res.porosityEstimate, contFrac, verts: res.vertCount, ...a, meshVolMm3, expectedSolid, volRelErr });
  console.log(
    `${tc.name}: tris=${a.triCount} | 开放边=${a.openEdges} 非流形=${a.nonManifoldEdges} 定向错=${a.misorientedEdges} 退化面=${a.degenTris} 零法线=${a.zeroNormals ?? 0} | 网格固相=${meshVolMm3.toFixed(3)}mm³ 参照=${expectedSolid.toFixed(3)}mm${isHybrid ? '³(格子MC)' : '³'} 偏差=${(volRelErr * 100).toFixed(2)}%`
  );
}

for (const r of results) {
  // 容忍度依据（双方法交叉确认的残留）：
  //  · 非流形边/定向错：面级鞍点棋盘构型的塌缩，dual 方法已知极限，切片器无感修复；
  //    阈值按边总数相对计（0.4%）+ 绝对上限双保险
  //  · 开放边与退化面必须严格为 0
  //  · 固相体积 vs 连续公式 MC：≤6%（hybrid 8%）。这是采样格距下的弦切离散极限
  //    （diamond 高曲率细杆 raw 即 −6.4%；壳类壁厚接近格距时 ±5%），
  //    壁厚 <2 格的结构应提高分辨率（与文献「壁厚≥4 体素」建议一致）
  //  · 【2026-09-10 R128 标定】相对容差规则（6%/12% 倍频/0.2%nm/0.4%定向）的标定域
  //    由 k≤5/R≤96 正式延伸至 k≤5/R128：12 代表族案例实测全部在外推容差内
  //    （最紧 frd 定向错 4230/阈 7562、体积最差 iwp −4.53%/阈 12%）——
  //    标定数据 .verify/r128_tolerance_table.json，复跑 node r128_tolerance_probe.mjs
  //  · 【2026-09-10 k=6 标定】k=6（CLI 默认周期数）11 案例实测 4 超阈
  //    （lidinoid k6 R96 nm=10368、lidinoid k6 R128 体积 −8.83%、diamond R96 体积 −6.22%、
  //    gyroid R48 历史锚点复现 −9.03%+miso 超阈）——
  //    k=6 维持非标定域：官方矩阵口径 k≤5，CLI 文档建议降周期数。数据 k6_tolerance_table.json
  const edgeTotal = r.triCount * 3;
  const isHybrid = !!r.hybrid?.enabled;
  // preview(R≤32) 是屏幕预览，导出走 HD 锁（R≥~50），粗格离散偏差放宽到 8%
  // 梯度壳 radial/spherical：壁厚随尺度函数在 [0.1,1.5]·t 全程变化，局部壁厚
  // 亚格化（scale→0.1 处 « 1 格）是采样极限而非算法缺陷——raw 即 −10.6%；
  // 本组案例作为拓扑/水密/定向回归守卫，体积容差放宽到 18%
  // preview 档 0.12：R28/k3（每周期 ~9.3 格）采样极限——2026-09-06 投影 k 倍步长修复后
  // 正确投影暴露粗拓扑真实缺料（-6.03%→-9.83%，旧混沌过冲偶然垫高体积），
  // 本组案例守卫角色 = 极粗档拓扑/水密/定向回归（同 gradshell 先例）
  const volTol = isHybrid ? 0.08 : (r.preview ? 0.12 : (r.tolGrad ? 0.18 : (r.tol2k ? 0.12 : 0.06)));
  // 混叠公式：采样定理违例的合法输入——零法线兜底后仍有 8% 非流形/30% 体积偏差，
  // 本案例守护「不崩溃 + 水密 + 兜底生效」，并在 UI 走采样定理警示
  // tol2k（倍频曲面）掐捏密度随分辨率增长（R96 frd 0.46%）——相对阈 0.8%
  const nmTol = r.strictWatertight ? 0 : (r.tolAlias ? edgeTotal * 0.12 : (r.tol2k ? Math.max(256, edgeTotal * 0.008) : Math.max(256, edgeTotal * 0.002)));
  const misTol = r.tolAlias ? 0.10 : Math.max(256, edgeTotal * 0.004);
  const volTol2 = r.tolAlias ? 0.30 : volTol;
  const zeroNTol = r.tolAlias ? 0.05 : 0;
  const ok = r.expectThrow ? !!r.threw : r.openEdges === 0 && r.degenTris === 0
    && r.nonManifoldEdges <= nmTol
    && r.misorientedEdges <= misTol
    && (r.zeroNormals ?? 0) / (r.triCount || 1) <= zeroNTol
    && (() => {
      // 体积项：仅 hybrid / expectedSolid=0 允许跳过（拓扑-only 设计）；
      // 其它 NaN/undefined 一律不过——防「算不出体积也绿」
      const volSkip = !!r.hybrid?.enabled || !(r.expectedSolid > 0);
      if (volSkip) return true;
      return Number.isFinite(r.volRelErr) && Math.abs(r.volRelErr) < volTol2;
    })();
  if (!ok) pass = false;
  if (!ok && r.tolAlias) console.log('  [debug]', JSON.stringify({ open: r.openEdges, nm: r.nonManifoldEdges, nmTol, mis: r.misorientedEdges, misTol, zeroN: r.zeroNormals, vol: r.volRelErr, volTol: volTol2, degen: r.degenTris, isHybrid, preview: r.preview, tol2k: r.tol2k, tolGrad: r.tolGrad }));
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${r.name}`);
}

const matrix = getExportGateMatrix();
const allFamilyKeys = Object.keys(TPMS_FUNCTIONS);
const diaRecs = buildExportBlockRecommendations({ type: 'diamond', cellSize: 5 });
const fcksRecs = buildExportBlockRecommendations({ type: 'fcks', cellSize: 5 });
const customRecs = buildExportBlockRecommendations({ type: 'custom', cellSize: 5 });
const recOk = matrix.resCapHd === RES_CAP_HD
  && EXPORT_ESCALATE_PER_PERIOD === matrix.escalatePerPeriod
  && MAX_EXPORT_PERIODS === Math.floor(RES_CAP_HD / EXPORT_ESCALATE_PER_PERIOD)
  && allFamilyKeys.every((t) => Object.prototype.hasOwnProperty.call(matrix.families, t))
  && matrix.fullPassTypes.length > 0
  && diaRecs.length === 3
  && !diaRecs[0].includes('diamond')
  && diaRecs[0].includes(matrix.generatedAt)
  && diaRecs[1].includes('至 4')
  && fcksRecs[1].includes('未全孔隙通过')
  && customRecs.length === 4
  && customRecs[1].includes(`≤${MAX_EXPORT_PERIODS}`);
if (!recOk) pass = false;
console.log(`${recOk ? 'PASS' : 'FAIL'}  export_gate_recs_contract`);

// 【2026-12-20 适用范围】导出门矩阵只按立方体容器实测：圆柱容器不得套用“换族/降周期/走 CLI”矩阵建议
// （圆柱的非流形边来自容器壁折痕，是否出现取决于等值面与网格对齐，随分辨率不单调、不收敛——只有个别参数可导出）
const cylGyroid = buildExportBlockRecommendations({ type: 'gyroid', cellSize: 3, containerShape: 'cylinder' });
const cylFcks = buildExportBlockRecommendations({ type: 'fcks', cellSize: 3, containerShape: 'cylinder', labelOf: (t) => t.toUpperCase() });
const cylDefault = buildExportBlockRecommendations({ type: 'gyroid', cellSize: 3, containerShape: 'cube' });
const cylOk = cylGyroid.length === 3
  && cylGyroid[0].includes('随分辨率不单调、不收敛')
  && cylGyroid[2].includes('πL³/4')
  && cylGyroid[1].includes(matrix.generatedAt) && cylGyroid[1].includes('只按立方体容器实测') && cylGyroid[1].includes('gyroid 在立方体容器下全周期可产')
  && cylFcks[1].includes('FCKS 在立方体容器下全部周期未通过')
  && cylGyroid.every((r) => !/^换族：/.test(r) && !/^降周期/.test(r) && !r.includes('mesh --resolution'))
  && cylDefault[0].includes('换族：');
if (!cylOk) pass = false;
console.log(`${cylOk ? 'PASS' : 'FAIL'}  export_gate_recs_cylinder_scope`);

if (process.argv.includes('--json')) {
  const idx = process.argv.indexOf('--json');
  writeFileSync(process.argv[idx + 1], JSON.stringify(results, null, 2));
}
if (results.length < 34) { console.error('GUARD FAIL: 案例执行数 ' + results.length + ' < 基线 34（恒真/集体跳过防护；2026-10-02 审查 M4 对齐实测 34——旧 30 可静默丢 4 案例）'); process.exit(1); }
console.log(pass ? '\n=== 全部通过 ===' : '\n=== 存在 FAIL ===');
process.exit(pass ? 0 : 1);
