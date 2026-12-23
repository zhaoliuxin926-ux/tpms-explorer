/**
 * levelset_optimizer_audit.mjs —— 门禁 36：水平集主动拓扑优化审计（纯 Node）
 *
 * A. 刚度目标：单位载荷柔度（1/reaction，位移控制口径折算）沿演化单调不增
 *    + 体积 Lagrange 约束有效（固相分数守住初始值 ±10%）
 * B. 流阻目标：演化后 FD-Darcy 渗透率提升（κ_final/κ_0 > 1.05）
 *    + 固相分数在保护带内
 * C. 水密提取：演化终态经 phiToVField → buildSurface(gpuVField) 注入管线
 *    ⇒ 开放边 = 0（等值面拓扑水密）
 * D. 再初始化质量：终态界面 |∇Φ| 均值 ∈ [0.85, 1.3]（符号距离性质）
 * E. 确定性：同输入两次演化柔度序列逐位一致
 * F. 容器掩码（R3-9，2026-12-23）：全 1 掩码 = 无掩码路径逐位一致；内置圆柱 / 外部 SDF 容器下
 *    容器外零泄漏、活跃域体积守恒（固相分数口径 = 活跃域内占比）、按真实容器水密提取
 *
 * 运行：node levelset_optimizer_audit.mjs
 */
import { writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLATFORM = join(HERE, '../tpms-platform');

const BUNDLE = join(tmpdir(), 'tpms_ls_audit_bundle.mjs');
{
  const entry = join(tmpdir(), 'tpms_ls_audit_entry.ts');
  writeFileSync(entry, [
    `export { evolveLevelSet, phiToVField } from ${JSON.stringify(join(PLATFORM, 'src/core/levelset-optimizer.ts'))};`,
    `export { buildSurface } from ${JSON.stringify(join(PLATFORM, 'src/geometry/surface-nets.ts'))};`,
    `export { solveDarcyPermeability } from ${JSON.stringify(join(PLATFORM, 'src/physics/lbm-permeability.ts'))};`,
  ].join('\n'));
  const rolldown = join(PLATFORM, 'node_modules/.bin/rolldown' + (process.platform === 'win32' ? '.cmd' : ''));
  if (!existsSync(rolldown)) { console.error('rolldown 不存在:', rolldown); process.exit(1); }
  const r = spawnSync(`"${rolldown}" "${entry}" --format esm --file "${BUNDLE}"`, { shell: true, encoding: 'utf8' });
  if (r.status !== 0) { console.error('rolldown 打包失败:', r.stdout, r.stderr); process.exit(1); }
}
const LS = await import(pathToFileURL(BUNDLE));

let passCount = 0, failCount = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { passCount++; console.log(`  ✓ ${name}`); }
  else { failCount++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

// gyroid 初始 Φ（R=14，solid = V < 0，双层 ±0.05 薄界面由再初始化归位）
const R = 14;
const phi0 = new Float64Array(R * R * R);
for (let iz = 0; iz < R; iz++) for (let iy = 0; iy < R; iy++) for (let ix = 0; ix < R; ix++) {
  const x = ((ix + 0.5) / R) * 2 * Math.PI, y = ((iy + 0.5) / R) * 2 * Math.PI, z = ((iz + 0.5) / R) * 2 * Math.PI;
  const v = Math.sin(x) * Math.cos(y) + Math.sin(y) * Math.cos(z) + Math.sin(z) * Math.cos(x);
  phi0[ix + iy * R + iz * R * R] = v < 0 ? 0.05 : -0.05;
}

console.log('\n[A] 刚度驱动：柔度单调 + 体积约束');
const resStiff = LS.evolveLevelSet({ R, phi0, steps: 8, wStiff: 1, wFlow: 0, reinitEvery: 8 });
{
  // 诚实口径：体素级敏感度的离散噪声带来 ≤0.5% 的局部回弹（实测 0.1%），
  // 断言容差 0.5%/步 + 总体下降非平凡。
  let mono = true;
  for (let i = 1; i < resStiff.compliance.length; i++) {
    if (resStiff.compliance[i] > resStiff.compliance[i - 1] * (1 + 0.005)) mono = false;
  }
  check(`柔度单调不增（0.5%/步容差：${resStiff.compliance.map((c) => c.toExponential(2)).join(' → ')}）`, mono);
  const sf = resStiff.solidFraction[resStiff.solidFraction.length - 1];
  const sf0 = resStiff.solidFraction[0];
  check(`体积约束：固相 ${sf0.toFixed(3)} → ${sf.toFixed(3)}（偏差 ${Math.abs(sf - sf0).toFixed(3)} ≤ 0.1）`,
    Math.abs(sf - sf0) <= 0.1);
  const drop = (1 - resStiff.compliance[resStiff.compliance.length - 1] / resStiff.compliance[0]) * 100;
  check(`柔度降幅 ${drop.toFixed(2)}% > 0.5%（非平凡优化）`, drop > 0.5);
}

console.log('\n[B] 流阻驱动：渗透率提升');
{
  const mask0 = new Uint8Array(R * R * R);
  for (let i = 0; i < mask0.length; i++) mask0[i] = phi0[i] > 0 ? 1 : 0;
  const kap0 = LS.solveDarcyPermeability({ R, solid: mask0, maxIter: 2000 });
  const mask1 = new Uint8Array(R * R * R);
  for (let i = 0; i < mask1.length; i++) mask1[i] = resStiff.phi[i] > 0 ? 1 : 0;
  void mask1;
  const resFlow = LS.evolveLevelSet({ R, phi0, steps: 8, wStiff: 0, wFlow: 1, reinitEvery: 8 });
  const mask2 = new Uint8Array(R * R * R);
  for (let i = 0; i < mask2.length; i++) mask2[i] = resFlow.phi[i] > 0 ? 1 : 0;
  const kap1 = LS.solveDarcyPermeability({ R, solid: mask2, maxIter: 2000 });
  const gain = kap1.kappaLU / kap0.kappaLU;
  check(`渗透率增益 κ ×${gain.toFixed(3)} > 1.05`, gain > 1.05);
  const sf = resFlow.solidFraction[resFlow.solidFraction.length - 1];
  check(`固相分数 ${sf.toFixed(3)} ∈ 保护带 [0.05, 0.95]`, sf >= 0.05 && sf <= 0.95);
}

console.log('\n[C] 水密提取（gpuVField 注入）');
{
  const vField = LS.phiToVField(resStiff.phi, R, 0);
  const res = LS.buildSurface({
    type: 'gyroid', iso: 0, periods: 2, resolution: R, targetPorosity: undefined,
    weights: [1, 1, 1, 0], structureMode: 'solid_network', containerShape: 'cube',
    thickness: 1, gradientDir: 'z',
    hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1, axis: 'x' },
    customFormula: '', preview: false,
    gpuVField: vField,
  });
  const open = new Map();
  const key = (a, b) => a < b ? a * 4294967296 + b : b * 4294967296 + a;
  const indices = res.indices ?? new Uint32Array(0);
  for (let i = 0; i < indices.length; i += 3) {
    const t = [indices[i], indices[i + 1], indices[i + 2]];
    for (let e = 0; e < 3; e++) {
      const kk = key(t[e], t[(e + 1) % 3]);
      open.set(kk, (open.get(kk) ?? 0) + 1);
    }
  }
  let openCount = 0;
  for (const c of open.values()) if (c === 1) openCount++;
  check(`演化终态网格水密 open=${openCount}=0（顶点 ${res.vertCount}）`, openCount === 0 && res.vertCount > 0);
}

console.log('\n[D] 再初始化质量');
{
  check(`终态界面 |∇Φ| 均值 ${resStiff.gradNormMean.toFixed(3)} ∈ [0.85, 1.3]`,
    resStiff.gradNormMean >= 0.85 && resStiff.gradNormMean <= 1.3);
}

console.log('\n[E] 确定性');
{
  const res2 = LS.evolveLevelSet({ R, phi0, steps: 8, wStiff: 1, wFlow: 0, reinitEvery: 8 });
  let identical = true;
  for (let i = 0; i < resStiff.compliance.length; i++) {
    if (resStiff.compliance[i] !== res2.compliance[i]) identical = false;
  }
  check('同输入两次演化柔度序列逐位一致', identical);
}

console.log('\n[F] 容器掩码水平集（R3-9：全 1 掩码 no-op / 内置圆柱 / 外部 SDF 容器）');
{
  const PI = Math.PI;
  /** 体素中心 phys 坐标 ∈ [−1,1]（与 main.ts 水平集初始场同一采样式） */
  const vox = (i) => [((i % R) + 0.5) / R * 2 - 1, (Math.floor(i / R) % R + 0.5) / R * 2 - 1, (Math.floor(i / (R * R)) + 0.5) / R * 2 - 1];
  /** k=1 gyroid（中心化 wc = phys·π） */
  const gyroid = (x, y, z) => Math.sin(x * PI) * Math.cos(y * PI) + Math.sin(y * PI) * Math.cos(z * PI) + Math.sin(z * PI) * Math.cos(x * PI);
  const solidOf = (phi, mask) => {
    let c = 0, a = 0;
    for (let i = 0; i < phi.length; i++) { if (mask && !mask[i]) continue; a++; if (phi[i] > 0) c++; }
    return [c, a];
  };
  const leaks = (phi, mask) => { let n = 0; for (let i = 0; i < phi.length; i++) if (mask[i] === 0 && phi[i] > 0) n++; return n; };
  const openEdgesOf = (res) => {
    const open = new Map();
    const key = (a, b) => a < b ? a * 4294967296 + b : b * 4294967296 + a;
    const indices = res.indices ?? new Uint32Array(0);
    for (let i = 0; i < indices.length; i += 3) {
      const t = [indices[i], indices[i + 1], indices[i + 2]];
      for (let e = 0; e < 3; e++) { const kk = key(t[e], t[(e + 1) % 3]); open.set(kk, (open.get(kk) ?? 0) + 1); }
    }
    let n = 0;
    for (const c of open.values()) if (c === 1) n++;
    return n;
  };
  const base = {
    type: 'gyroid', iso: 0, periods: 1, resolution: R, targetPorosity: undefined,
    weights: [1, 1, 1, 0], structureMode: 'solid_network', thickness: 1, gradientDir: 'z',
    hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1, axis: 'x' },
    customFormula: '', preview: false,
  };

  // F1 全 1 掩码 = 无掩码路径（逐位）
  const ones = new Uint8Array(R * R * R).fill(1);
  const resOnes = LS.evolveLevelSet({ R, phi0, steps: 8, wStiff: 1, wFlow: 0, reinitEvery: 8, domainMask: ones });
  let same = resOnes.phi.length === resStiff.phi.length && resOnes.compliance.length === resStiff.compliance.length;
  for (let i = 0; same && i < resOnes.phi.length; i++) if (resOnes.phi[i] !== resStiff.phi[i]) same = false;
  for (let i = 0; same && i < resOnes.compliance.length; i++) if (resOnes.compliance[i] !== resStiff.compliance[i]) same = false;
  check('全 1 掩码 = 无掩码路径（终态 Φ 与柔度序列逐位一致，cube 容器行为零漂移）', same);

  // F2 内置圆柱容器：px²+py² < 1
  const cyl = new Uint8Array(R * R * R), phiC = new Float64Array(R * R * R);
  for (let i = 0; i < cyl.length; i++) {
    const [x, y, z] = vox(i);
    const inside = x * x + y * y < 1;
    cyl[i] = inside ? 1 : 0;
    phiC[i] = inside && gyroid(x, y, z) < 0 ? 0.05 : -0.05;
  }
  const resC = LS.evolveLevelSet({ R, phi0: phiC, steps: 8, wStiff: 1, wFlow: 0, reinitEvery: 8, domainMask: cyl });
  const leakC = leaks(resC.phi, cyl);
  check(`圆柱：容器外零泄漏（掩码 0 处 Φ 恒 ≤ 0，泄漏体素 ${leakC}）`, leakC === 0 && resC.phi.every((v, i) => cyl[i] === 1 || v < 0));
  const [c0, a0] = solidOf(phiC, cyl), [c1, a1] = solidOf(resC.phi, cyl);
  const sfC = resC.solidFraction[resC.solidFraction.length - 1];
  check(`圆柱：活跃域体积守恒（固相 ${resC.solidFraction[0].toFixed(3)} → ${sfC.toFixed(3)}，偏差 ≤ 0.1；口径 = 活跃域内固相占比 ${c1}/${a1}）`,
    a0 < R * R * R && Math.abs(resC.solidFraction[0] - c0 / a0) <= 1e-12 && Math.abs(sfC - c1 / a1) <= 1e-12 && Math.abs(sfC - resC.solidFraction[0]) <= 0.1);
  const meshC = LS.buildSurface({ ...base, containerShape: 'cylinder', gpuVField: LS.phiToVField(resC.phi, R, 0) });
  // 内置圆柱容器外节点在 surface-nets 里是常数 −1e-6，壁面交点落在壁外第一层格点（既有离散外凸 ≤ 1 格距 h = 2/R；
  // P1 的 R3-2 修法只覆盖外部 meshSdf 分支）——这里只钉「不超过一格」，并把实测最大外凸写进断言文案
  const hC = 2 / R;
  let outsideC = 0, maxOverC = 0;
  for (let v = 0; v < meshC.vertCount; v++) {
    const px = meshC.positions[v * 3] / PI, py = meshC.positions[v * 3 + 1] / PI;
    const over = Math.sqrt(px * px + py * py) - 1;
    if (over > maxOverC) maxOverC = over;
    if (over > hC + 1e-3) outsideC++;
  }
  const openC = openEdgesOf(meshC);
  check(`圆柱：按真实容器水密提取（open=${openC}、顶点 ${meshC.vertCount}；壁外一格 ${hC.toFixed(3)} 以外顶点 ${outsideC}，实测最大外凸 ${maxOverC.toFixed(3)} = ${(maxOverC / hC).toFixed(2)} 格）`,
    openC === 0 && meshC.vertCount > 0 && outsideC === 0);

  // F3 外部 SDF 容器：贯穿 z 向的方棱柱（|x|、|y| < a）——刚度项求解要求固相连通上下加载面，
  //    不触及加载面的容器（如球壳）会被求解器以「孤立体素（K 奇异）」拒绝（界面给出明确报错，属既有边界）。
  //    SDF 在 (R+1)³ 节点、外正内负；掩码 = 体素中心三线性采样（8 邻节点均值）< 0
  const N1 = R + 1, aHalf = 0.7;
  const sdf = new Float32Array(N1 * N1 * N1);
  for (let k = 0; k < N1; k++) for (let j = 0; j < N1; j++) for (let i = 0; i < N1; i++) {
    sdf[i + j * N1 + k * N1 * N1] = Math.max(Math.abs(i / R * 2 - 1), Math.abs(j / R * 2 - 1)) - aHalf;
  }
  const sph = new Uint8Array(R * R * R), phiS = new Float64Array(R * R * R);
  for (let iz = 0; iz < R; iz++) for (let iy = 0; iy < R; iy++) for (let ix = 0; ix < R; ix++) {
    const i = ix + iy * R + iz * R * R;
    let acc = 0;
    for (let dz = 0; dz <= 1; dz++) for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
      acc += sdf[Math.min(R, ix + dx) + Math.min(R, iy + dy) * N1 + Math.min(R, iz + dz) * N1 * N1];
    }
    const inside = acc / 8 < 0;
    sph[i] = inside ? 1 : 0;
    const [x, y, z] = vox(i);
    phiS[i] = inside && gyroid(x, y, z) < 0 ? 0.05 : -0.05;
  }
  const resS = LS.evolveLevelSet({ R, phi0: phiS, steps: 8, wStiff: 1, wFlow: 0, reinitEvery: 8, domainMask: sph });
  const leakS = leaks(resS.phi, sph);
  check(`外部 SDF 容器：容器外零泄漏（掩码 0 处 Φ 恒 ≤ 0，泄漏体素 ${leakS}）`, leakS === 0 && resS.phi.every((v, i) => sph[i] === 1 || v < 0));
  const [s0, b0] = solidOf(phiS, sph), [s1, b1] = solidOf(resS.phi, sph);
  const sfS = resS.solidFraction[resS.solidFraction.length - 1];
  check(`外部 SDF 容器：活跃域体积守恒（固相 ${resS.solidFraction[0].toFixed(3)} → ${sfS.toFixed(3)}，偏差 ≤ 0.1；活跃体素 ${b0}/${R * R * R}）`,
    b0 < R * R * R && Math.abs(resS.solidFraction[0] - s0 / b0) <= 1e-12 && Math.abs(sfS - s1 / b1) <= 1e-12 && Math.abs(sfS - resS.solidFraction[0]) <= 0.1);
  const meshS = LS.buildSurface({
    ...base, containerShape: 'cube', gpuVField: LS.phiToVField(resS.phi, R, 0),
    containerMeshSdf: sdf, containerBlend: 0, containerVolumePhys: (2 * aHalf) ** 2 * 2, containerMmPerPhys: 1,
  });
  // 外部容器走 meshSdf 分支：R3-2 修法让壁面交点按容器 SDF 求零点，壁外不得超出一个格距
  let outsideS = 0, maxOverS = 0;
  for (let v = 0; v < meshS.vertCount; v++) {
    const over = Math.max(Math.abs(meshS.positions[v * 3] / PI), Math.abs(meshS.positions[v * 3 + 1] / PI)) - aHalf;
    if (over > maxOverS) maxOverS = over;
    if (over > 2 / R + 1e-3) outsideS++;
  }
  const openS = openEdgesOf(meshS);
  check(`外部 SDF 容器：按真实容器水密提取（open=${openS}、顶点 ${meshS.vertCount}；壁外一格以外顶点 ${outsideS}，实测最大外凸 ${maxOverS.toFixed(3)}）`,
    openS === 0 && meshS.vertCount > 0 && outsideS === 0);
}

console.log(`\nRESULT: ${passCount} PASS / ${failCount} FAIL`);
  if (passCount < 14) { console.error('GUARD FAIL: 断言执行数 ' + passCount + ' < 基线 14（恒真/集体跳过防护，2026-09-04 审查纳管；2026-12-23 R3-9 补 F 段 6 条）'); process.exit(1); }
if (failCount > 0) {
  console.log('失败项:');
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
