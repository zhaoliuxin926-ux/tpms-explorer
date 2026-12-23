/**
 * Surface Nets v2 等值面重建算法（2026-08-27 全面重写，见 agent_memory/mission_2026-08-27.md）
 *
 * 核心流程：
 *  1. 预计算 sin/cos 查表
 *  2. 计算基础 TPMS 场 V（弧度域）
 *  3. 容器边界场 boundArr（原始 SDF，仅作符号判定）
 *  4. 模式公式与孔隙率二分搜索（预排序 + lower_bound）
 *  5. 生成最终场 field：容器外(b>=0)或网格边界层 ⇒ 无条件空气(-1e-6)，
 *     否则 max(f_formula, bound) —— 实体相在表面自然截断（防反相/包裹）
 *  6. Surface Nets 顶点生成（每 cell 取边交点均值质心）
 *  7. 三角面提取：以「网格边穿越等值面」为键 —— 每条穿越边恰产出一个 quad，
 *     同一网格面两侧的 quad 段严格配对，水密由构造保证
 *     （参照 Lysenko surface-nets、Gibson 1998 constrained elastic surface nets）
 *  8. 端面封盖：孔口开口环 succ 链追踪 + 质心扇面（与开口有向边反向配对，
 *     盖片缠绕自动继承「外向=离实体」约定）
 *  9. 切向平滑（剥法向分量，体积保真）+ 每轮解析 Newton 投影（仅 solid_network，
 *     消除栅格低通偏差；梯度病态守卫防漂移）
 * 9c. 鞍点掐捏边顶点分裂（默认禁用，见块内说明）
 * 10. 解析法线（隐函数梯度 ∇f；preview 用离散 computeVertexNormals）
 * 11. 几何指标 + 网格实测固相体积分数（porosityEstimate = 1 − 实测，供 UI/物理指标）
 */

import { BufferPool, globalBufferPool } from './buffer-pool';
import type { BuildParams, WorkerResponse } from '../types';
import { ENDPLATE_CLAMP_FRAC } from '../types';
import { getGradientEvaluator } from '../core/gradient-functions';
import { createHybridField } from '../core/hybrid-functions';
import { getTpmsFunction, type Weights } from '../core/tpms-functions';
import { transformByStress, stressThicknessScale } from '../core/stress-driven-field';
import { radialGradTransform, schwarzPPhase, radialGradThresholdAt, validateRadialGrad } from '../core/radial-grad';
import { createHierarchicalField } from '../core/hierarchical-functions';
import { createNeuralField } from '../core/neural-implicit-field';
import { computeSurfaceArea, computeEnvelopeVolume, computeSvRatio } from '../physics/surface-area';
import { containerMmPerWc, wcToMmFactor } from '../core/units';
import { computeVertexColors } from './vertex-coloring';
import { orientSurface } from './mesh-orientation';
import { buildPeriodicSurface } from './periodic-surface';

/** 线性索引辅助函数：将三维网格坐标 (ix, iy, iz) 展平为一维 */
const idxF = (N: number) => (ix: number, iy: number, iz: number) => ix + iy * N + iz * N * N;

/**
 * 离散顶点法线计算（逐面法线加权平均）
 * 供 preview 模式替代耗时的解析法线，节省约 30% 重建时间。
 */
function computeVertexNormals(positions: Float32Array, indices: Uint32Array, normals: Float32Array): void {
  const vertCount = positions.length / 3;
  normals.fill(0);

  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i] * 3;
    const i1 = indices[i + 1] * 3;
    const i2 = indices[i + 2] * 3;

    const ax = positions[i1] - positions[i0];
    const ay = positions[i1 + 1] - positions[i0 + 1];
    const az = positions[i1 + 2] - positions[i0 + 2];

    const bx = positions[i2] - positions[i0];
    const by = positions[i2 + 1] - positions[i0 + 1];
    const bz = positions[i2 + 2] - positions[i0 + 2];

    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;

    normals[i0] += nx; normals[i0 + 1] += ny; normals[i0 + 2] += nz;
    normals[i1] += nx; normals[i1 + 1] += ny; normals[i1 + 2] += nz;
    normals[i2] += nx; normals[i2 + 1] += ny; normals[i2 + 2] += nz;
  }

  for (let i = 0; i < vertCount; i++) {
    const i3 = i * 3;
    let nx = normals[i3], ny = normals[i3 + 1], nz = normals[i3 + 2];
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    normals[i3] = nx / len;
    normals[i3 + 1] = ny / len;
    normals[i3 + 2] = nz / len;
  }
}

/**
 * 主重建函数
 * @param params  构建参数（类型、分辨率、孔隙率、结构模式等）
 * @param pool    BufferPool 实例（默认使用全局单例）
 * @returns       WorkerResponse 兼容的结果对象
 */
export function buildSurface(params: BuildParams, pool: BufferPool = globalBufferPool): WorkerResponse {
  // 【v3.0 阶段 II】周期性 RVE 模式：wrapped 提取 + 域平面裁剪 + PBC 配对
  // （独立管线，见 periodic-surface.ts 头部算法说明）
  if (params.periodicRve) return buildPeriodicSurface(params, pool);
  const t0 = performance.now();

  const {
    type, iso, periods, resolution: R, targetPorosity,
    weights, structureMode: mode, containerShape: container,
    thickness, gradientDir, hybrid, customFormula, preview: isPreview,
    endplateMm: endplateRaw,
  } = params;

  // 【实心加载端板】单侧厚度 mm → 物理带判据 |z_mm| ≥ L/2 − t ⟺ |pz| ≥ 1 − 2t/L。
  // 生效值钳制至 0.4·L：保证两端板之间至少留 0.2·L 的孔隙试验段（AM/压缩试样规范）。
  // L 取生效总宽（显式总宽经 BuildParams.mmPerWc 传入；缺省 = legacy 的 1 period = 1 mm）：
  // 端板厚度是固定 mm，不随单胞放大——此前恒取 periods，显式总宽≠周期数时实际板厚 = 名义 × L/periods。
  const L_mm = params.mmPerWc != null ? 2 * Math.PI * params.mmPerWc : periods;
  const endplateMm = Math.min(Math.max(endplateRaw ?? 0, 0), ENDPLATE_CLAMP_FRAC * L_mm);
  const epOn = endplateMm > 1e-9;
  // 半格补偿：收口使实际面内缩 h/2，故带下缘外扩同一半格，令名义厚度处的
  // 实测板厚与理论对齐（体积断言 dev≤3% 达成的关键，否则系统性 −3.3%）
  const zThresh = 1 - (2 * endplateMm) / L_mm - 2 / R;

  const N = R + 1;
  // 红队守卫（V-6）：超池分辨率会被 TypedArray.subarray 静默钳制，产出截肢几何
  // 且零告警——必须显式失败（UI 的 min(88,…) 公式不会触达；脚本/API 侧防护）
  pool.ensureFields(N * N * N);
  if (N * N * N > 2_500_000) {
    throw new Error(`分辨率 ${R}³ 超出缓冲池容量（${N * N * N} > 2,500,000 采样点），请降低周期数或分辨率`);
  }
  const half = Math.PI;
  const span = 2 * half;
  const k = periods;
  const w = weights as Weights;

  const index = idxF(N);

  // ──────────────────────────────────────────────────────────────
  // 梯度评估器（仅在 gradient_shell 模式下生效）
  // ──────────────────────────────────────────────────────────────
  const gradientEvaluator = mode === 'gradient_shell' ? getGradientEvaluator(gradientDir) : null;

  // hybrid / custom / lidinoid / splitp 无法使用 sin/cos 查表，需实时求值
  // 【自定义公式动态参数】k=周期数 / t=壁厚系数 / iso=基准等值（构建配置值，非二分产物——
  // 公式引用二分结果会构成循环依赖）。每次 build 新建对象，场/法线/投影各获取路径共享直读。
  const eqDyn = { k: periods, t: thickness, iso };
  const hybridEnabled = hybrid.enabled;
  // 【v3.0 阶段 IV】应力场引导：主轴各向异性变换 + 壳壁厚 vm 自适应；
  // 变换是逐点非线性 warp，sin/cos 查表失效 ⇒ 强制实时求值路径
  const stressCfg = params.stress && params.stress.preset !== 'none' ? params.stress : null;
  const stressOn = stressCfg !== null;
  const hierCfg = params.hierarchical?.enabled ? params.hierarchical : null;
  // 【v7.0 Stage I】隐式神经场：enabled 时覆盖代数场（SIREN Fourier 特征精确周期，
  // 输入口径 = 弧度/周期数；非法潜在码显式抛错走 error 通道，不静默回退）
  let neuralFn: ((mx: number, my: number, mz: number) => number) | null = null;
  if (params.neural?.enabled && params.neural.z) {
    neuralFn = createNeuralField(params.neural.z);   // 内部 sanitize（长度/有限性/clamp）
  }
  const neuralOn = neuralFn !== null;
  // 【M(r) 空间映射径向梯度】（论文几何借鉴，2026-09-15）：tpmFn 返回 |P|（逆映射相位场
  // 绝对值）、biasAt 返回壁厚补偿阈值 C(r)——实体 |P| ≤ C(r)（壳语义，K=1 退化均匀 P）。
  // 逐点非线性 warp + 径向 bias ⇒ 查表失效，与 stress/isoGrad 各自同构接入
  const radialCfg = params.radialGrad ?? null;
  if (radialCfg) {
    validateRadialGrad(radialCfg, periods);
    if (mode !== 'solid_network') throw new Error('radial-grad 仅支持 solid_network 模式（实体语义 |P| ≤ C(r)）');
    if (type !== 'schwarz') throw new Error(`radial-grad 仅支持 schwarz（P 曲面，论文口径）；收到 "${type}"`);
    if (container !== 'cube') throw new Error('radial-grad 须 --container cube（立方采样域 + 场内圆柱裁剪 max(F, r1²−1, |z|−1)——论文 export_stl.py 同方案；不用 cylinder 容器机制：壳场×容器交线是平台既有盲区）');
    if (params.containerMeshSdf) throw new Error('radial-grad 与 mesh 容器互斥（归一化域即映射域）');
    if (params.isoGrad) throw new Error('radial-grad 与 isoGrad 互斥（径向阈值场已由 C(r) 承担）');
    if (hybridEnabled || stressOn || hierCfg || neuralOn) throw new Error('radial-grad 与 hybrid/stress/hierarchical/neural 互斥');
    if (customFormula) throw new Error('radial-grad 与 customFormula 互斥');
    if (typeof targetPorosity === 'number') throw new Error('radial-grad 与 targetPorosity 二分互斥——设计密度由公式决定（K=1 ≈50%）；iso 传 0');
  }
  const radialOn = radialCfg !== null;
  // 含 2 倍频谐波/常偏置的曲面族无法使用 sin/cos 查表，需实时求值（C2 扩展族与 lidinoid/splitp 同语义；
  // 第六批 slotp/fs/qstar/ws 同列——漏列会静默回退查表默认项产出 schwarz 几何，探针 iso 同值实锤）
  // 【G3 2026-10-11】strut 双族同列：漏列曾使 V 场走查表尾项 schwarz 公式（实测同参数
  // strutbcc 与 schwarz 三角数逐位相同=交付物实为 schwarz 嵌合体，仅投影/iso 用了真 SDF）
  const useLookup = !radialOn && !hybridEnabled && !stressOn && !hierCfg && !neuralOn && type !== 'custom' && type !== 'lidinoid' && type !== 'splitp' &&
    type !== 'octo' && type !== 'karcher' && type !== 'fks' && type !== 'fky' && type !== 'gprime' && type !== 'fcks' &&
    type !== 'dprime' && type !== 'dp' && type !== 'dd' && type !== 'dg' && type !== 'fcky' && type !== 'cdd' &&
    type !== 'slotp' && type !== 'fs' && type !== 'qstar' && type !== 'ws' &&
    type !== 'strutbcc' && type !== 'strutoctet';

  let tpmFn: ((mx: number, my: number, mz: number, w: Weights) => number) | null = null;
  let hybridFn: ((mx: number, my: number, mz: number, px: number, py: number, pz: number, w: Weights) => number) | null = null;

  if (radialOn) {
    // 度规坐标 mx=wc·k → 归一化物理 X=wc/π=mx/(kπ)。单一复合场函数（2026-09-15 解锁定案，
    // 论文 export_stl.py「场内 max 裁剪」方案照搬）：
    //   v = max( P² − C(r)²,  r1² − 1,  |Z| − 1 )
    //   ① P²−C²：平方壳场（⟺|P|≤C 实体；|P| 在 P=0 骨架有折痕是 surface-nets 结构性毒药，
    //      K=1 实测 nm=992——平方化消除，论文 MC 查表无此问题）
    //   ② r1²−1 / |Z|−1：场内圆柱裁剪（立方采样域实现圆柱边界，等值面精确落位且水密——
    //      绕过「壳场 × cylinder 容器交线」的容器裁剪机制：实测原生 shell×cylinder 也 nm=280
    //      拒产，属平台既有盲区；论文 2026-08-13 同方案解决同问题）
    // tpmsAt 走通用 solid_network 语义（bias=0：v<0 为固相），法线/投影对复合场数值差分
    const rCfg = radialCfg!;
    const Ln = 2 / periods;
    const invKP = 1 / (periods * Math.PI);
    tpmFn = (mx: number, my: number, mz: number) => {
      const X = mx * invKP, Y = my * invKP, Z = mz * invKP;
      const [x2, y2, z2] = radialGradTransform(X, Y, Z, rCfg.K);
      const P = schwarzPPhase(x2, y2, z2, Ln);
      const r1 = Math.sqrt(X * X + Y * Y);
      const C = radialGradThresholdAt(X, Y, rCfg, periods);
      return Math.max(P * P - C * C, r1 * r1 - 1, Math.abs(Z) - 1);
    };
  } else if (hybridEnabled) {
    const hf = createHybridField(type, hybrid.typeB, hybrid, customFormula, customFormula, eqDyn);
    // 【2026-09-12 stress×hybrid 组合定案（bugs.md 登记项清欠）】混合场双坐标域：A/B 曲面在
    // wc·k 度规坐标求值、波前混合在物理坐标——应力 warp 只变换度规坐标，与 tpmFn 包装同构，
    // 四处调用点（V 场/Newton 投影/切向平滑/数值法线）经创建点包装统一生效；
    // 壳厚 vm 调制在 tpmsAt 物理域（stressThicknessScale）本就与 hybrid 天然组合。
    // 语义与脚本导出侧「A/B 同变换坐标 + 波前/容器物理空间」定案对齐。
    hybridFn = stressOn
      ? (mx: number, my: number, mz: number, px: number, py: number, pz: number, w: Weights) => {
          const [qx, qy, qz] = transformByStress(stressCfg!, mx, my, mz);
          return hf(qx, qy, qz, px, py, pz, w);
        }
      : hf;
  } else if (!useLookup) {
    if (neuralOn) {
      const nf = neuralFn!;
      tpmFn = (mx, my, mz) => nf(mx / k, my / k, mz / k);
    } else {
    const baseFn = getTpmsFunction(type, customFormula, eqDyn);
    // 【阶段 V】分级调制叠加在最外层（宏观侧可再含应力变换）
    const hierFn = hierCfg ? createHierarchicalField(type, hierCfg, customFormula, eqDyn) : null;
    const core = hierFn ?? baseFn;
    tpmFn = stressOn
      ? (mx: number, my: number, mz: number, w: Weights) => {
          const [qx, qy, qz] = transformByStress(stressCfg!, mx, my, mz);
          return core(qx, qy, qz, w);
        }
      : core;
    }
  }

  // ──────────────────────────────────────────────────────────────
  // 1. 预计算 sin/cos 查表（非 hybrid / custom 时大幅加速内层循环）
  // ──────────────────────────────────────────────────────────────
  const sn = new Float32Array(N);
  const cs = new Float32Array(N);
  const cs2 = new Float32Array(N);

  if (useLookup) {
    for (let i = 0; i < N; i++) {
      const a = (-half + (i / R) * span) * k;
      sn[i] = Math.sin(a);
      cs[i] = Math.cos(a);
      cs2[i] = Math.cos(2 * a);
    }
  }

  // 物理坐标映射：ix/R ∈ [0,1] → [-1,1]
  const phys = (i: number) => (i / R) * 2 - 1;

  // ──────────────────────────────────────────────────────────────
  // 2. 计算基础 TPMS 场 V（存入 pool.field；后续会被最终场覆盖）
  //    【v3.0 阶段 I】params.gpuVField 携带 WebGPU 预计算场时直接采用
  //    （数学语义与 CPU 路径同源，webgpu_parity_audit ≤1e-6 守门），
  //    跳过三角函数热循环；长度必须精确 N³，否则显式失败不静默截肢。
  // ──────────────────────────────────────────────────────────────
  const V = pool.field.subarray(0, N * N * N);
  let minV = Infinity;
  let maxV = -Infinity;
  let nonFiniteCount = 0;

  if (params.gpuVField) {
    const gpuV = params.gpuVField;
    if (gpuV.length !== N * N * N) {
      throw new Error(`WebGPU 预计算场长度 ${gpuV.length} ≠ N³ = ${N * N * N}，拒绝采用（防静默截肢）`);
    }
    V.set(gpuV);
    for (let i = 0; i < V.length; i++) {
      const v = V[i];
      if (!Number.isFinite(v)) nonFiniteCount++;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  } else if (useLookup) {
    for (let iz = 0; iz < N; iz++) {
      const Sz = sn[iz], Cz = cs[iz], C2z = cs2[iz];
      const zB = iz * N * N;
      for (let iy = 0; iy < N; iy++) {
        const Sy = sn[iy], Cy = cs[iy], C2y = cs2[iy];
        const yB = zB + iy * N;
        for (let ix = 0; ix < N; ix++) {
          const Sx = sn[ix], Cx = cs[ix], C2x = cs2[ix];
          let v: number;
          if (type === 'gyroid') {
            v = w[0] * Sx * Cy + w[1] * Sy * Cz + w[2] * Sz * Cx;
          } else if (type === 'neovius') {
            v = w[0] * 3 * (Cx + Cy + Cz) + w[1] * 4 * Cx * Cy * Cz;
          } else if (type === 'iwp') {
            v = w[0] * 2 * (Cx * Cy + Cy * Cz + Cz * Cx) - w[1] * (C2x + C2y + C2z);
          } else if (type === 'frd') {
            v = w[0] * 4 * Cx * Cy * Cz - w[1] * (C2x * C2y + C2y * C2z + C2z * C2x);
          } else if (type === 'diamond') {
            v = w[0] * Sx * Sy * Sz + w[1] * Sx * Cy * Cz + w[2] * Cx * Sy * Cz + w[3] * Cx * Cy * Sz;
          } else {
            v = w[0] * Cx + w[1] * Cy + w[2] * Cz;
          }
          const idx = yB + ix;
          V[idx] = v;
          if (!Number.isFinite(v)) nonFiniteCount++;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
      }
    }
  } else {
    for (let iz = 0; iz < N; iz++) {
      const zB = iz * N * N;
      for (let iy = 0; iy < N; iy++) {
        const yB = zB + iy * N;
        for (let ix = 0; ix < N; ix++) {
          const mx = (-half + (ix / R) * span) * k;
          const my = (-half + (iy / R) * span) * k;
          const mz = (-half + (iz / R) * span) * k;
          const px = phys(ix);
          let v: number;
          if (hybridFn) {
            v = hybridFn(mx, my, mz, px, phys(iy), phys(iz), w);
          } else {
            v = tpmFn!(mx, my, mz, w);
          }
          const idx = yB + ix;
          V[idx] = v;
          if (!Number.isFinite(v)) nonFiniteCount++;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
      }
    }
  }

  // ──────────────────────────────────────────────────────────────
  // 3. 容器边界函数与预计算 boundArr
  // ──────────────────────────────────────────────────────────────
  const boundAt = (px: number, py: number, pz: number): number => {
    if (container === 'cylinder') {
      // 平方比较，省去 N³ 次 sqrt
      return Math.max(px * px + py * py - 1, Math.abs(pz) - 1);
    }
    return Math.max(Math.abs(px) - 1, Math.max(Math.abs(py) - 1, Math.abs(pz) - 1));};

  // ── 【C5】mesh 容器：连续 SDF 三线性采样（params.containerMeshSdf，N³ 与本网格同构）──
  const meshSdf = params.containerMeshSdf ?? null;
  const blendH = meshSdf ? (params.containerBlend ?? 0) : 0;
  const sampleSdf = (px: number, py: number, pz: number): number => {
    if (!meshSdf) return 1;
    const gx = Math.min(R - 1e-6, Math.max(0, ((px + 1) / 2) * R));
    const gy = Math.min(R - 1e-6, Math.max(0, ((py + 1) / 2) * R));
    const gz = Math.min(R - 1e-6, Math.max(0, ((pz + 1) / 2) * R));
    const i0 = Math.floor(gx), j0 = Math.floor(gy), k0 = Math.floor(gz);
    const fx = gx - i0, fy = gy - j0, fz = gz - k0;
    const i1 = Math.min(i0 + 1, R), j1 = Math.min(j0 + 1, R), k1 = Math.min(k0 + 1, R);
    const c00 = meshSdf[k0 * N * N + j0 * N + i0] * (1 - fx) + meshSdf[k0 * N * N + j0 * N + i1] * fx;
    const c01 = meshSdf[k0 * N * N + j1 * N + i0] * (1 - fx) + meshSdf[k0 * N * N + j1 * N + i1] * fx;
    const c10 = meshSdf[k1 * N * N + j0 * N + i0] * (1 - fx) + meshSdf[k1 * N * N + j0 * N + i1] * fx;
    const c11 = meshSdf[k1 * N * N + j1 * N + i0] * (1 - fx) + meshSdf[k1 * N * N + j1 * N + i1] * fx;
    const c0 = c00 * (1 - fy) + c01 * fy;
    const c1 = c10 * (1 - fy) + c11 * fy;
    return c0 * (1 - fz) + c1 * fz;
  };
  if (meshSdf && epOn) throw new Error('mesh 容器 × 加载端板组合未支持（v9.0）');
  if (meshSdf && params.containerBlend !== undefined && (params.containerBlend < 0 || params.containerBlend > 1))
    throw new Error('containerBlend 须 0 ≤ h ≤ 1（>1 全域实体化/负值空网格——红队 A MINOR-3）');
  if (meshSdf && (params as { periodicRve?: boolean }).periodicRve)
    throw new Error('mesh 容器与 periodicRve 互斥（红队 A MINOR-2：原静默忽略且产空网格）');
  if (meshSdf && meshSdf.length !== N * N * N) throw new Error('containerMeshSdf 长度 ≠ N³（防静默截肢）');
  // 容器口径专项（2026-09-13）：meshSdf 激活时孔隙率/Sv 分母必须用容器散度体积，
  // 缺失/非法即 fail-closed——静默回退 AABB 盒会把分母放大数倍（torus 容器 porosityEstimate
  // 实测失真 +30pp），属报告数字可信度红线
  if (meshSdf && !(typeof params.containerVolumePhys === 'number'
    && Number.isFinite(params.containerVolumePhys) && params.containerVolumePhys > 0 && params.containerVolumePhys <= 8))
    throw new Error('mesh 容器缺少有效体积参数 containerVolumePhys（应传 computeMeshSDF 的 volumePhys）——孔隙率分母不可回退 AABB 盒，fail-closed');
  // 【2026-12-20 第三轮】容器原始尺度（mm/phys）必须随 SDF 一起传入。缺了它，面积/包络/固相体积
  // 只能回退「每周期 1 mm」的 legacy 因子：20 mm 立方壳按 k=4 算出包络 54.9 mm³（实为 8000 mm³）。
  if (meshSdf && !(typeof params.containerMmPerPhys === 'number'
    && Number.isFinite(params.containerMmPerPhys) && params.containerMmPerPhys > 0))
    throw new Error('mesh 容器缺少有效尺度参数 containerMmPerPhys（应传 computeMeshSDF 的 domain.scale，mm/phys）——不得回退每周期 1 mm 口径，fail-closed');

  const boundArr = pool.boundArr.subarray(0, N * N * N);
  let containerInside = 0;

  for (let iz = 0; iz < N; iz++) {
    const pz = phys(iz);
    const zB = iz * N * N;
    for (let iy = 0; iy < N; iy++) {
      const py = phys(iy);
      const yB = zB + iy * N;
      for (let ix = 0; ix < N; ix++) {
        const b = meshSdf ? sampleSdf(phys(ix), py, pz) : boundAt(phys(ix), py, pz);
        // 容器边界面上 b 恰为 0：与内部负值无符号变化 → 不产生 crossing → 网格边界开口（非水密）。
        // 把 >=0 的点抬升为严格正值后边界处生成盖板，导出网格闭合；不影响统计（MC/二分用原始符号判定）。
        boundArr[yB + ix] = b < 0 ? b : Math.max(b, 1e-6);
        if (b < 0) containerInside++;
      }
    }
  }

  // ──────────────────────────────────────────────────────────────
  // 4. 模式公式与孔隙率二分搜索
  // ──────────────────────────────────────────────────────────────
  const biasForShell = 0;
  let tEffBase = Math.max(0.05, thickness * 1.5);
  let biasBase = iso;

  // ── C1 渐变等值场：bias 基准沿指定轴分段线性偏移（phys 域 [-1,1]，端点外钳制）──
  // 零面连续 ⇒ 水密性天然保持；与 targetPorosity 二分互斥（下方守卫显式抛错）。
  const isoGradCfg = params.isoGrad;
  let gradAmp = 0;
  const biasAt = (px: number, py: number, pz: number): number => {
    // 【M(r) 径向梯度】bias 恒 0——阈值由 tpmsAt 的平方壳场接管（t(r)=2C(r)）；
    // C(r) 的壁厚补偿与封口语义不变，仅场表达从 |P|−C 换为等价光滑式 P²−C²
    if (radialOn) return 0;
    if (!isoGradCfg) return biasBase;
    const coord = isoGradCfg.dir === 'x' ? px : isoGradCfg.dir === 'y' ? py : pz;
    const st = isoGradCfg.stops;
    let off: number;
    if (coord <= st[0][0]) off = st[0][1];
    else if (coord >= st[st.length - 1][0]) off = st[st.length - 1][1];
    else {
      let i = 0;
      while (i < st.length - 2 && coord > st[i + 1][0]) i++;
      const [x0, y0] = st[i], [x1, y1] = st[i + 1];
      off = y0 + (y1 - y0) * ((coord - x0) / (x1 - x0));
    }
    return biasBase + off;
  };
  if (isoGradCfg) {
    if (mode !== 'solid_network') throw new Error('isoGrad 渐变等值场暂仅支持 solid_network 模式（壳类平方场渐变语义待定案）');
    if (typeof params.targetPorosity === 'number') throw new Error('isoGrad 与 targetPorosity 二分互斥——渐变模式请显式给定 iso（可用 solve 命令按目标孔隙率求基准值）');
    const st = isoGradCfg.stops;
    if (!Array.isArray(st) || st.length < 2 || st.some(([x]) => !Number.isFinite(x)) || st.some(([, y]) => !Number.isFinite(y))) {
      throw new Error('isoGrad.stops 须为 ≥2 个 [phys坐标, iso偏移] 折线点（数值有限）');
    }
    for (let i = 1; i < st.length; i++) {
      if (st[i][0] <= st[i - 1][0]) throw new Error('isoGrad.stops 坐标须严格升序');
    }
    gradAmp = Math.max(...st.map(([, y]) => Math.abs(y)));
  }

  const tpmsAt = (v: number, bias: number, tEff: number, px?: number, py?: number, pz?: number): number => {
    if (mode === 'solid_network') return bias - v;
    const dv = v - bias;
    if (mode === 'gradient_shell') {
      // gradientDir 驱动厚度缩放：tGrad = tEff * gradientEvaluator(px, py, pz)
      const tScale = gradientEvaluator!(px!, py!, pz!);
      const tGrad = tEff * tScale;
      return dv * dv - (tGrad / 2) * (tGrad / 2);
    }
    // 【阶段 IV】应力壳：壁厚按 von Mises 自适应（高应力增厚 → 高应力区相对密度提升）
    const tS = stressOn ? stressThicknessScale(stressCfg!, px ?? 0, py ?? 0, pz ?? 0) : 1;
    const tLoc = tEff * tS;
    return dv * dv - (tLoc / 2) * (tLoc / 2);
  };

  if (typeof targetPorosity === 'number') {
    // targetPorosity 已由主线程转换为 0~1 小数（main.ts 中 s.porosity / 100）
    const targetSolid = Math.max(0.02, Math.min(0.98, 1 - targetPorosity));

    // 提取容器内 V 值，建「桶前缀和 + 桶内精确计数」分位结构供 lower_bound 使用
    // 注意：boundArr 已叠加封盖皮肤环（±ε），容器内外判定必须用原始 boundAt
    const insideV = pool.insideV.subarray(0, containerInside);
    let insideIdx = 0;
    for (let iz = 0; iz < N; iz++) {
      const pz = phys(iz);
      const zB = iz * N * N;
      for (let iy = 0; iy < N; iy++) {
        const py = phys(iy);
        const yB = zB + iy * N;
        for (let ix = 0; ix < N; ix++) {
          if ((meshSdf ? sampleSdf(phys(ix), py, pz) : boundAt(phys(ix), py, pz)) < 0) {
            insideV[insideIdx++] = V[yB + ix];
          }
        }
      }
    }
    const insideN = insideIdx;
    // 桶分区（计数排序放置，O(n)）替代全量比较排序（O(n log n)，R96 曾 ~0.4s）：
    // lb 语义保持逐元素精确等价——前缀和给桶基址，桶内真元素扫描给 <value 计数
    const NBUCKETS = 8192;
    const vSpan = maxV - minV;
    const bucketOf = (x: number): number => {
      const b = Math.floor((x - minV) / vSpan * NBUCKETS);
      return b < 0 ? 0 : b >= NBUCKETS ? NBUCKETS - 1 : b;
    };
    const bucketStart = new Int32Array(NBUCKETS + 1);
    for (let i = 0; i < insideN; i++) bucketStart[bucketOf(insideV[i]) + 1]++;
    for (let b = 0; b < NBUCKETS; b++) bucketStart[b + 1] += bucketStart[b];
    const bucketArr = new Float32Array(insideN);
    {
      const cursor = bucketStart.slice(0, NBUCKETS);
      for (let i = 0; i < insideN; i++) {
        const b = bucketOf(insideV[i]);
        bucketArr[cursor[b]++] = insideV[i];
      }
    }

    /** lower_bound：返回第一个 >= value 的索引；[0, idx) 均 < value */
    const lb = (value: number): number => {
      if (value <= minV) return 0;
      if (value > maxV) return insideN;
      const b = bucketOf(value);
      let c = bucketStart[b]; // 前面所有桶的元素全部 < value（桶界保证）
      const e = bucketStart[b + 1];
      for (let j = c; j < e; j++) {   // 所在桶内逐元素精确计数（元素 == value 不计入，与二分一致）
        if (bucketArr[j] < value) c++;
      }
      return c;
    };

    if (mode === 'solid_network') {
      const countSolid = (bias: number) => lb(bias);
      let lo = minV - 0.5, hi = maxV + 0.5;

      // 单调性预检：非对称权重下 countSolid 可能非单调
      const samples = 5;
      let monotone = true, prev = -1;
      for (let s = 0; s <= samples; s++) {
        const v = lo + (hi - lo) * s / samples;
        const c = countSolid(v);
        if (prev >= 0 && c < prev) { monotone = false; break; }
        prev = c;
      }
      if (!monotone) {
        lo = minV - 1.0; hi = maxV + 1.0;
      }

      for (let iter = 0; iter < 16; iter++) {
        const mid = (lo + hi) / 2;
        if (countSolid(mid) / insideN > targetSolid) hi = mid;
        else lo = mid;
      }
      biasBase = (lo + hi) / 2;
    } else {
      // shell / gradient_shell：统一用 lower_bound 近似（与原代码行为一致）
      const countSolidShell = (tEff: number) => lb(-tEff / 2) + (insideN - lb(tEff / 2));
      let lo = 0.02, hi = (maxV - minV) * 4;

      for (let iter = 0; iter < 18; iter++) {
        const mid = (lo + hi) / 2;
        if (countSolidShell(mid) / insideN > targetSolid) lo = mid;
        else hi = mid;
      }
      tEffBase = (lo + hi) / 2;
      biasBase = biasForShell;
    }
  }

  // 红队守卫（V-1/V-2）：退化场（权重全零/常数公式）与非有限场（公式产生
  // NaN/Inf，如 sqrt(-1)、1/0）必须走 error 通道，而不是静默产出
  // 「满容器方糖」或空网格
  if (nonFiniteCount > 0) {
    throw new Error(`公式结果含 ${nonFiniteCount} 个非有限值（NaN/Inf），请检查公式定义域（如 sqrt 的负数输入、除零）`);
  }
  if (!Number.isFinite(maxV - minV) || maxV - minV < 1e-9) {
    throw new Error('曲面场退化为常数：权重不能全为 0，公式不能与坐标无关');
  }

  // 【2026-08-27】格子中心 MC 孔隙率估算已移除：porosityEstimate 改为网格实测口径
  // （1 − 发散体积/包络，见 return 处）。格子 MC 对薄壁/倍频曲面有最高 13pp
  // 量化偏差，且每构建白跑 R³ 次三角函数——移除后重建提速且数字更诚实。
  const isoUsedReport = mode === 'solid_network' ? biasBase : tEffBase / 2;

  // ──────────────────────────────────────────────────────────────
  // 6. 生成最终场 field（覆盖 pool.field，V 不再被需要）
  //    F_final = max(F_tpms, F_bound)，等值面取 0
  // ──────────────────────────────────────────────────────────────
  const field = pool.field.subarray(0, N * N * N);

  for (let iz = 0; iz < N; iz++) {
    const pz = phys(iz);
    const zB = iz * N * N;
    for (let iy = 0; iy < N; iy++) {
      const py = phys(iy);
      const yB = zB + iy * N;
      for (let ix = 0; ix < N; ix++) {
        const px = phys(ix);
        const fRaw = tpmsAt(V[yB + ix], biasAt(px, py, pz), tEffBase, px, py, pz);
        // P0 修 2（eps_snap=1e-6 场钳位，2026-11-06）：解析零点振荡（diamond p50⇔c=0
        // 时 sin(π)~1e-16 类）使 iso=0 邻域插值点距格点 δ~1e-15 → 边界封盖退化三角 →
        // Gmsh sliver 放大（Q1 机制链）。钳位保号——solid 判定（>0）语义不变，仅
        // 抬升插值分母；配合导出层 1e-5 量化聚类（stl-exporter 修 1）双防线闭环
        const f = fRaw >= 0 ? (fRaw < 1e-6 ? 1e-6 : fRaw) : (fRaw > -1e-6 ? -1e-6 : fRaw);
        const b = boundArr[yB + ix];
        // 统一封盖规则（v2）：容器外(b>=0)或网格边界层(dAx==0)一律空气。
        // max(f, clip) 不行——公式在圆柱角落的正瓣会压过负 clip（+109%→+27% 教训），
        // 公式不知道容器的存在，容器裁剪必须无条件覆写。
        // 覆写后实体相在容器表面自然截断，孔口以开口环留在面/柱面上，由 8c 封盖。
        const dAx = Math.min(ix, R - ix, iy, R - iy, iz, R - iz);
        // 【实心加载端板】z 带内（|pz| ≥ zThresh）且侧向界内 ⇒ 强制实体；
        //   · x/y 出侧壁仍空气：端板不得扩大容器横截面（CFD sides 分类/体积断言依赖）
        //   · z 向最外层（dAz==0）保持空气收口：等值面需一侧负值闭合，端板外
        //     表面落在 ±L/2 半格以内（k3/R61 ≈ 25µm），打印首层补偿即可对齐
        if (epOn && Math.abs(pz) >= zThresh) {
          const dAz = Math.min(iz, R - iz);
          let sideB: number;
          if (container === 'cylinder') sideB = px * px + py * py - 1;
          else sideB = Math.max(Math.abs(px) - 1, Math.abs(py) - 1);
          // 对称幅值对(±1.0)：首版曾用 +1.0 对收口层 −1e-6，悬殊幅值使插值 t≈1
          // 临界吸附格线 → 共线 sliver → miso 200~400/端面破洞 10%（audit 首轮实测）。
          // 对称后 t=0.5 健康插值，代价仅为体积断言扣除两端半格内缩。
          field[yB + ix] = (dAz !== 0 && sideB < 0) ? 1.0 : -1.0;
          continue;
        }
        // 【R3-2】meshSdf 容器外（b>=0 && dAx>0）保留真实到壁距离幅值 -Math.max(b, 1e-6)，
        // 容器内保持原有 TPMS 场语义不变（不改变内部边插值与孔隙率）；容器壁跨越边在 §7 顶点生成处
        // 直接按 boundArr 有符号距离求零点，彻底消除外侧常数 -1e-6 导致的 1 体素离散外凸。
        field[yB + ix] = (dAx === 0) ? -1e-6
          : meshSdf ? (b >= 0 ? -Math.max(b, 1e-6) : (blendH > 0 ? Math.max(f + blendH * Math.exp(-((b / blendH) ** 2)), b) : Math.max(f, b))) // 红队 A C-2：bump 仅容器内侧（b<0）——原 b>=blendH 才覆写致 (0,blendH) 带恒实体穿壁壳
          : ((b >= 0 || dAx === 0) ? -1e-6 : Math.max(f, b));
      }
    }
  }
  // 红队 A M-1：容器内格点过少（细管/薄片容器低于采样密度）时二分统计失效，
  // 静默产出实心容器复制（实测 rm=0.15mm torus 52/117649 格点）——fail-closed 拒绝
  if (meshSdf && containerInside < Math.max(64, Math.floor(N * N * N * 0.005)))
    throw new Error('容器特征小于采样格距（内部格点 ' + containerInside + '/' + (N * N * N) + '），请升分辨率或检查 STL 几何尺度（红队 A M-1）');

  // ──────────────────────────────────────────────────────────────
  // 7. Surface Nets 顶点生成
  // ──────────────────────────────────────────────────────────────
  // 顶点池/索引池一次到位（活跃 cell ≤ R³）。提取索引的结构性上界 = 3 向边 ×
  // 每 quad 2 tri × 3 idx = 18·R(R−1)² < 18·R³（aspect/k10 实测曾 3 次踩满 6×N³
  // 经验池）。实际容量 = min(绝对帽, 18R³)：索引帽 18M（2026-09-29 提帽 9M→18M，
  // cdd k10 R116 实测需求 9,000,003 曾距旧帽仅 3 走 fail-closed）；顶点帽 2.2M
  // 覆盖 R128 N³=2.15M（R124 曾爆）。超帽仍走 pushTri/顶点守卫显式抛错
  // （fail-closed 不变量不变）。提取中途不再扩容。
  pool.ensureVerts(Math.min(2_200_000, N * N * N));
  pool.ensureIndices(Math.min(18_000_000, R * R * R * 18));
  const wcTable = new Float32Array(N);
  for (let i = 0; i < N; i++) wcTable[i] = -half + (i / R) * span;
  const cellVert = pool.cellVert.subarray(0, R * R * R);
  cellVert.fill(-1);

  let vertCount = 0;
  const positions = pool.positions;
  const activeCells: number[] = [];  // 存储有顶点的 cell 编码索引（cx + cy*R + cz*R*R）

  // 12 条边的端点定义
  const ED = [
    [[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]],
    [[0, 0, 1], [1, 0, 1]], [[0, 1, 1], [1, 1, 1]],
    [[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]],
    [[0, 0, 1], [0, 1, 1]], [[1, 0, 1], [1, 1, 1]],
    [[0, 0, 0], [0, 0, 1]], [[1, 0, 0], [1, 0, 1]],
    [[0, 1, 0], [0, 1, 1]], [[1, 1, 0], [1, 1, 1]],
  ];

  for (let cz = 0; cz < R; cz++) {
    for (let cy = 0; cy < R; cy++) {
      for (let cx = 0; cx < R; cx++) {
        const corners = [
          field[index(cx, cy, cz)],
          field[index(cx + 1, cy, cz)],
          field[index(cx, cy + 1, cz)],
          field[index(cx + 1, cy + 1, cz)],
          field[index(cx, cy, cz + 1)],
          field[index(cx + 1, cy, cz + 1)],
          field[index(cx, cy + 1, cz + 1)],
          field[index(cx + 1, cy + 1, cz + 1)],
        ];

        let solid = 0;
        for (let i = 0; i < 8; i++) if (corners[i] > 0) solid++;
        if (solid === 0 || solid === 8) continue;

        let sx = 0, sy = 0, sz = 0, sc = 0;
        for (const [a, b] of ED) {
          const ia = index(cx + a[0], cy + a[1], cz + a[2]);
          const ib = index(cx + b[0], cy + b[1], cz + b[2]);
          const va = field[ia];
          const vb = field[ib];
          if ((va > 0) !== (vb > 0)) {
            let t: number;
            if (meshSdf) {
              const ba = boundArr[ia], bb = boundArr[ib];
              // 容器壁跨越边（一端在容器内 b<0、另一端在容器外 b>=0）：按容器 SDF 求真壁面零点，
              // 避免 TPMS 场幅值 O(1) 与外侧 SDF 幅值 O(1/R) 量纲悬殊导致交点吸附到壁外格点
              t = ((ba < 0) !== (bb < 0)) ? (0 - ba) / (bb - ba) : (0 - va) / (vb - va);
            } else {
              t = (0 - va) / (vb - va);
            }
            if (!isFinite(t)) t = 0.5;
            t = t < 0 ? 0 : t > 1 ? 1 : t;

            const ax = wcTable[cx + a[0]], ay = wcTable[cy + a[1]], az = wcTable[cz + a[2]];
            const bx = wcTable[cx + b[0]], by = wcTable[cy + b[1]], bz = wcTable[cz + b[2]];

            sx += ax + (bx - ax) * t;
            sy += ay + (by - ay) * t;
            sz += az + (bz - az) * t;
            sc++;
          }
        }

        let vx: number, vy: number, vz: number;
        if (sc > 0) {
          vx = sx / sc; vy = sy / sc; vz = sz / sc;
        } else {
          vx = wcTable[cx] + (wcTable[cx + 1] - wcTable[cx]) * 0.5; vy = wcTable[cy] + (wcTable[cy + 1] - wcTable[cy]) * 0.5; vz = wcTable[cz] + (wcTable[cz + 1] - wcTable[cz]) * 0.5;
        }

        const i3 = vertCount * 3;
        // 【2026-09-10 容量守卫】与 pushTri 同不变量：顶点池 OOB 写是静默截断，
        // vertCount 与返回 buffer 脱钩会让下游 audit/STL 全部错位（红队 A-1 实锤）
        if (i3 + 2 >= positions.length) {
          throw new Error(`顶点池溢出：需要第 ${vertCount + 1} 个顶点 > 容量 ${positions.length / 3 | 0}（该曲面族在当前分辨率下顶点过多）`);
        }
        positions[i3] = vx;
        positions[i3 + 1] = vy;
        positions[i3 + 2] = vz;
        cellVert[cx + cy * R + cz * R * R] = vertCount;
        activeCells.push(cx + cy * R + cz * R * R);
        vertCount++;
      }
    }
  }

  // ──────────────────────────────────────────────────────────────
  // 8. 三角面提取（v2）：以「网格边穿越等值面」为键
  //    历史 v1 缺陷：只判「四个邻接 cell 是否有顶点」，不校验共享边是否穿越，
  //    鞍点/退化构型下产生成片虚假 quad 与裂缝（实测单模型 4.7 万开放边 +
  //    7 万非流形边，STL 完全不可打印）。新不变量：
  //      · field>0 视为实体、≤0 为空气；穿越 = 边两端符号互异
  //      · 每条穿越网格边恰产出一个 quad，连接环绕该边的 4 个 cell 质心顶点
  //        （这些 cell 必含穿越端点 ⇒ 必有顶点，无需降级补三角）
  //      · 同一网格面两侧的 quad 段一一配对 ⇒ 无开放边 / 非流形边
  //      · 缠绕方向由场符号决定：几何法线始终指向空气侧（外向）
  // ──────────────────────────────────────────────────────────────
  let indexCount = 0;
  const indices = pool.indices;

  const pushTri = (a: number, b: number, c: number) => {
    // 【2026-09-10 容量守卫】TypedArray OOB 写是静默截断：截断后 indexCount 继续膨胀，
    // 边键构建阶段 OOB 读出 undefined → NaN 键 → 分组循环 NaN!==NaN 死循环
    // （fcks R120 曾据此挂死 4.5h 被误判为重计算）。溢出必须显式抛错（fail-closed，
    // 与池的「超容量必须抛错」红队不变量一致）。
    if (indexCount + 3 > indices.length) {
      throw new Error(`索引池溢出：需要 ${(indexCount + 3).toLocaleString()} > 容量 ${indices.length.toLocaleString()}（该曲面族在当前分辨率下三角面过多，请提高 periods 域下的分辨率预算或降低分辨率）`);
    }
    indices[indexCount++] = a;
    indices[indexCount++] = b;
    indices[indexCount++] = c;
  };
  const R2 = R * R;
  const NN = N * N;   // field 布局 z 向步长（cellVert 用 R2，两套索引严禁混用）

  /**
   * 发射四边形 A→B→C→D（环绕一条穿越网格边的 4 个 cell 顶点，按周边序）。
   * o = 外向单位方向（实体端指向空气端的轴向）：以周边序叉积 n=(B−A)×(D−A)
   * 定缠绕符号，flip 时逐三角形交换末两端 ⇒ 缠绕与场符号严格一致。
   *
   * 【B1 最短对角线】对角线不再硬编码 v0-v2：比较 |v0−v2| 与 |v1−v3| 取短者，
   * 抑制固定取向造成的各向异性斜纹与细长面。同一顶点集重新剖分，拓扑不变量
   * （开放边/非流形边/体积）不受影响，由 mesh_audit/mesh_audit 34 案例守门。
   * 镜像钳位会让相邻角共享同一 cell 顶点：4 顶点去重后按剩余顶点发射
   * 定向三角形（3 个）或跳过（<3 个，纯退化）。
   */
  const pushOrientedQuad = (
    a: number, b: number, c: number, d: number,
    ox: number, oy: number, oz: number,
  ) => {
    let v0 = a, v1 = b, v2 = c, v3 = d;
    // 去重（保持周边序）：两两相同则收缩
    if (v0 === v1 || v0 === v2 || v0 === v3 || v1 === v2 || v1 === v3 || v2 === v3) {
      const list = [v0, v1, v2, v3];
      // 4 元去重：includes O(n²) 在热路径（每退化 quad）上可测——改小数组扫描
      const uniq: number[] = [];
      for (const x of list) {
        let seen = false;
        for (let u = 0; u < uniq.length; u++) if (uniq[u] === x) { seen = true; break; }
        if (!seen) uniq.push(x);
      }
      if (uniq.length === 3) { v0 = uniq[0]; v1 = uniq[1]; v2 = uniq[2]; v3 = -1; }
      else if (uniq.length < 3) return;
      else { v0 = uniq[0]; v1 = uniq[1]; v2 = uniq[2]; v3 = uniq[3]; }
    }
    const i0 = v0 * 3, i1 = v1 * 3;
    const b1x = positions[i1] - positions[i0];
    const b1y = positions[i1 + 1] - positions[i0 + 1];
    const b1z = positions[i1 + 2] - positions[i0 + 2];
    const iE = (v3 >= 0 ? v3 : v2) * 3;
    const d1x = positions[iE] - positions[i0];
    const d1y = positions[iE + 1] - positions[i0 + 1];
    const d1z = positions[iE + 2] - positions[i0 + 2];
    const windingPositive =
      b1x * d1y * oz + b1y * d1z * ox + b1z * d1x * oy
      - b1z * d1y * ox - b1y * d1x * oz - b1x * d1z * oy >= 0;

    // B1：v3 存在时按最短对角线选择拆分方式（两条候选的对角线长度比较）
    let useDiag13 = false;
    if (v3 >= 0) {
      const i2 = v2 * 3, i3b = v3 * 3;
      const d02x = positions[i2] - positions[i0], d02y = positions[i2 + 1] - positions[i0], d02z = positions[i2 + 2] - positions[i0];
      const d13x = positions[i3b] - positions[i1], d13y = positions[i3b + 1] - positions[i1], d13z = positions[i3b + 2] - positions[i1];
      useDiag13 = (d13x * d13x + d13y * d13y + d13z * d13z) < (d02x * d02x + d02y * d02y + d02z * d02z);
    }

    const em = (p: number, q: number, r: number) => { windingPositive ? pushTri(p, q, r) : pushTri(p, r, q); };
    if (!useDiag13) {
      em(v0, v1, v2);
      if (v3 >= 0) em(v0, v2, v3);
    } else {
      // 对角线 v1-v3：周边序 (A,B,C,D) 下 (A,B,D)+(B,C,D)，法向与 diag02 同侧
      em(v0, v1, v3);
      em(v1, v2, v3);
    }
  };

  // cellVert 镜像钳位查询：孔口封盖环落在边界层，环绕 cell 可能越界一格，
  // 钳位后与相邻真实 cell 共享顶点 → 由 pushOrientedQuad 的去重逻辑收缩为三角形
  const cvAt = (x: number, y: number, z: number): number => {
    const xc = x < 0 ? 0 : x >= R ? R - 1 : x;
    const yc = y < 0 ? 0 : y >= R ? R - 1 : y;
    const zc = z < 0 ? 0 : z >= R ? R - 1 : z;
    return cellVert[xc + yc * R + zc * R2];
  };

  for (let cz = 0; cz <= R; cz++) {
    for (let cy = 0; cy <= R; cy++) {
      const rowBase = cz * NN + cy * N;
      for (let cx = 0; cx <= R; cx++) {
        const pIdx = rowBase + cx;
        const fp = field[pIdx];
        const pPos = fp > 0;

        // +x 出边：终点 (cx+1,cy,cz)；环绕 cell 共享 cell-x 层 = cx，周边 y-z 平面
        if (cx < R && ((field[pIdx + 1] > 0) !== pPos)) {
          if (cy >= 1 && cy < R && cz >= 1 && cz < R) {
            pushOrientedQuad(
              cvAt(cx, cy - 1, cz - 1), cvAt(cx, cy, cz - 1), cvAt(cx, cy, cz), cvAt(cx, cy - 1, cz),
              pPos ? 1 : -1, 0, 0,
            );
          }
        }
        // +y 出边：终点 (cx,cy+1,cz)；环绕 cell 共享 cell-y 层 = cy，周边 x-z 平面
        if (cy < R && ((field[pIdx + N] > 0) !== pPos)) {
          if (cx >= 1 && cx < R && cz >= 1 && cz < R) {
            pushOrientedQuad(
              cvAt(cx - 1, cy, cz - 1), cvAt(cx - 1, cy, cz), cvAt(cx, cy, cz), cvAt(cx, cy, cz - 1),
              0, pPos ? 1 : -1, 0,
            );
          }
        }
        // +z 出边：终点 (cx,cy,cz+1)；环绕 cell 共享 cell-z 层 = cz，周边 x-y 平面
        if (cz < R && ((field[pIdx + NN] > 0) !== pPos)) {
          if (cx >= 1 && cx < R && cy >= 1 && cy < R) {
            pushOrientedQuad(
              cvAt(cx - 1, cy - 1, cz), cvAt(cx, cy - 1, cz), cvAt(cx, cy, cz), cvAt(cx - 1, cy, cz),
              0, 0, pPos ? 1 : -1,
            );
          }
        }
      }
    }
  }

  // ──────────────────────────────────────────────────────────────
  // 8c. 端面封盖（pore capping）：把界面在边界层上的开口环用质心扇面封死
  //    ⚠ 当前防御性死代码（红队 E MED-1）：cube/cylinder/meshSdf 三条容器路径
  //    都强制「边界层恒空气」不变量（:565 统一封盖规则）⇒ 不存在被跳过的穿越边
  //    ⇒ 开口环恒空、本段永不触发。该不变量同时是提取水密性与索引上界成立的
  //    共同前提——任何容器/端板语义改动若破坏它，须同步：①回归验证水密；
  //    ②把封盖索引/质心顶点需求计入池预算（36R²+36R 会吃穿 18R³ 头寸）；
  //    ③质心顶点补写法线（其不在 activeCells，解析法线循环不覆盖，池复用会
  //    读到上一构建的陈旧法线）。
  //    边界层强制为空气后，触及表面的孔道以开口环收尾（环躺在端面/柱面
  //    附近）。对每个环：
  //      · 边界流形上每个开口顶点恰有一条出向开口边 → succ 环链直接追踪
  //      · 三角形 (C, ring[i+1], ring[i]) 与既有开口有向边 ring[i]→ring[i+1]
  //        反向配对 ⇒ 盖片缠绕自动继承界面的「外向=离实体」约定，
  //        无需任何平面符号推理；扇心内部边自配对
  //      · 环顶点冻结，不参与平滑/投影，保证盖片贴合端面
  // ──────────────────────────────────────────────────────────────
  // 非流形边计数（鞍点掐捏残留，供 UI 采样定理警示）
  let nmEdgeCount = 0;
  const frozen = new Uint8Array(vertCount + 65536);   // 环顶点（面内约束）+ 扇心（全冻结）
  const frozenCap = new Uint8Array(vertCount + 65536);  // 扇心：完全不动
  {
    const KM = vertCount + 1;
    // 无向边 pack = (min*KM+max)*2 + 方向位（min→max→0）：整数 <2^53，Float64 精确；
    // 排序聚合替代 dirCnt/undCnt 双 Map（R96 165 万边 ×4 次 Map 操作曾是构建最大热点之一）
    const edgeKeys = new Float64Array(indexCount);
    for (let t = 0; t < indexCount; t += 3) {
      const a = indices[t], b = indices[t + 1], c = indices[t + 2];
      edgeKeys[t]     = (a < b ? a * KM + b : b * KM + a) * 2 + (a < b ? 0 : 1);
      edgeKeys[t + 1] = (b < c ? b * KM + c : c * KM + b) * 2 + (b < c ? 0 : 1);
      edgeKeys[t + 2] = (c < a ? c * KM + a : a * KM + c) * 2 + (c < a ? 0 : 1);
    }
    edgeKeys.sort(); // TypedArray 数值排序：同无向边必相邻，方向位在组内区分
    let nmCountLocal = 0;
    const succ = new Map<number, number>();
    for (let i = 0; i < indexCount; ) {
      const undKey = Math.floor(edgeKeys[i] / 2);
      let ab = 0, ba = 0; // ab = min→max 计数，ba = max→min 计数
      while (i < indexCount && Math.floor(edgeKeys[i] / 2) === undKey) {
        if (edgeKeys[i] % 2 === 0) ab++; else ba++;
        i++;
      }
      const cnt = ab + ba;
      if (cnt > 2) nmCountLocal++;
      if (cnt !== 1) continue;
      const u = Math.floor(undKey / KM), v = undKey % KM;
      const su = ab === 1 ? u : v;
      const sv = su === u ? v : u;
      if (succ.has(su)) continue;   // 非流形边界顶点（罕见）：放弃该段，审计暴露
      succ.set(su, sv);
      frozen[su] = 1; frozen[sv] = 1;
    }
    const visited = new Uint8Array(vertCount);
    for (const [start] of succ) {
      if (visited[start]) continue;
      const ring: number[] = [start];
      visited[start] = 1;
      let cur = succ.get(start);
      while (cur !== undefined && cur !== start && !visited[cur]) {
        visited[cur] = 1;
        ring.push(cur);
        cur = succ.get(cur);
      }
      if (cur !== start || ring.length < 3) continue;
      let gx = 0, gy = 0, gz = 0;
      for (const r of ring) { gx += positions[r * 3]; gy += positions[r * 3 + 1]; gz += positions[r * 3 + 2]; }
      const m = ring.length;
      gx /= m; gy /= m; gz /= m;
      // 【2026-09-10 A-2/A-3 守卫统一】旧逻辑：索引溢出静默跳环（留开放边）、
      // 顶点溢出半吊子跳写但仍发射扇面（引用陈旧坐标）——均改为分配前显式抛错
      if (indexCount + m * 3 > indices.length) {
        throw new Error(`索引池溢出（封盖扇面需 ${m * 3}）：${(indexCount + m * 3).toLocaleString()} > 容量 ${indices.length.toLocaleString()}`);
      }
      if ((vertCount + 1) * 3 > positions.length) {
        throw new Error(`顶点池溢出（封盖质心）：第 ${vertCount + 1} 个顶点 > 容量 ${positions.length / 3 | 0}`);
      }
      const cIdx = vertCount++;
      positions[cIdx * 3] = gx; positions[cIdx * 3 + 1] = gy; positions[cIdx * 3 + 2] = gz;
      frozen[cIdx] = 1;
      frozenCap[cIdx] = 1;
      for (let i = 0; i < m; i++) {
        pushTri(cIdx, ring[(i + 1) % m], ring[i]);
      }
    }
    nmEdgeCount = nmCountLocal;
  }

  // ──────────────────────────────────────────────────────────────
  // 9. 切向 Taubin 平滑 + 每轮解析 Newton 投影（Gibson 1998 约束弹性网）
  //    实测教训：法向平滑位移会跨薄壁/细杆拉扯顶点，投影吸附到错误
  //    sheet（shell80 −22%、shell70 −5%）。切向平滑剥掉位移的法向分量，
  //    顶点只沿曲面滑动——体积保真由机制保证，阶梯感由切向平滑消除。
  //    投影把残余法向偏差拉回解析连续场零面（消除栅格低通偏差）。
  // ──────────────────────────────────────────────────────────────
  const projSolidFn = hybridFn ? null : (tpmFn ?? getTpmsFunction(type, customFormula, eqDyn));
  const projectVertices = (newtonIters: number): void => {
    if (vertCount <= 0) return;
    const hStep = span / R;
    const kpi = 1 / (k * Math.PI);
    // 仅 solid 调用（见下方调用处的 A1 定案注释）。壳类平方场 Newton 机理失效,
    // 其修复须用 dv 符号锁边的专用投影, 见 progress.md 2026-08-28 条目。
    const rawAt = (a: number, b2: number, c2: number, p2x: number, p2y: number, p2z: number): number => {
      const v = hybridFn ? hybridFn(a, b2, c2, p2x, p2y, p2z, w) : projSolidFn!(a, b2, c2, w);
      return tpmsAt(v, biasAt(p2x, p2y, p2z), tEffBase, p2x, p2y, p2z);
    };
    const hh = 1e-4;
    for (let it = 0; it < newtonIters; it++) {
      for (let vi = 0; vi < vertCount; vi++) {
        if (frozen[vi]) continue;
        const i3 = vi * 3;
        const wx = positions[i3], wy = positions[i3 + 1], wz = positions[i3 + 2];
        const ppx = wx / Math.PI, ppy = wy / Math.PI, ppz = wz / Math.PI;
        if (Math.abs(ppx) > 0.97 || Math.abs(ppy) > 0.97 || Math.abs(ppz) > 0.97) continue;
        // solidFn 期望弧度参数 mx=k·wc；phys 坐标随弧度联动（与法线段 rawAt 同约定）
        const fC = rawAt(wx * k, wy * k, wz * k, ppx, ppy, ppz);
        // 收敛判据（文献审计 P4）：已达零面精度需求则跳过后续步
        if (Math.abs(fC) < 1e-6 * (1 + Math.abs(biasBase) + gradAmp)) continue;
        const gx = (rawAt(wx * k + hh, wy * k, wz * k, ppx + hh * kpi, ppy, ppz) - rawAt(wx * k - hh, wy * k, wz * k, ppx - hh * kpi, ppy, ppz)) / (2 * hh);
        const gy = (rawAt(wx * k, wy * k + hh, wz * k, ppx, ppy + hh * kpi, ppz) - rawAt(wx * k, wy * k - hh, wz * k, ppx, ppy - hh * kpi, ppz)) / (2 * hh);
        const gz = (rawAt(wx * k, wy * k, wz * k + hh, ppx, ppy, ppz + hh * kpi) - rawAt(wx * k, wy * k, wz * k - hh, ppx, ppy, ppz - hh * kpi)) / (2 * hh);
        const len2 = gx * gx + gy * gy + gz * gz;
        if (!(len2 > 1e-16)) continue;
        // 可靠性守卫：|f| 远超单步钳位可达量（梯度病态/远离曲面）时跳过，
        // 防止 f/|g|² 爆炸被限幅转成「满速定向漂移」。
        // 【2026-09-06 k 倍单位错误根治】梯度 gx/gy/gz 是对 k·wc 域的中心差分（∂f/∂(k·wc)），
        // 而 Newton 位移施加在 wc 域：wc 域步长 = fC/(k·len²)。旧实现缺 k 因子 →
        // 步长放大 k 倍 → 大量顶点被 1.2h 限幅饱和，投影退化为混沌过冲
        // （= 体积损耗 9~11pp /「投影混沌敏感」/ solve 割线过冲的全部根因，
        //   归因实验见 bugs.md 2026-09-06 条：iwp R48 网格固相 12.4%→33.8%）。守卫阈值同步乘 k。
        if (Math.abs(fC) > 2.4 * hStep * k * Math.sqrt(len2)) continue;   // 只滤 |g|→0 病态
        let stepN = fC / (k * len2);
        // 限幅 1.2h：文献审计建议 0.5h，但实测 0.5h 削减高曲率细杆顶点的
        // 可达行程（diamond −5.8→−10.4%）——折叠防护由 |g|→0 守卫独立承担
        const dispLen = Math.sqrt(len2) * Math.abs(stepN);
        if (dispLen > 1.2 * hStep) stepN *= (1.2 * hStep) / dispLen;
        positions[i3] -= gx * stepN;
        positions[i3 + 1] -= gy * stepN;
        positions[i3 + 2] -= gz * stepN;
      }
    }
  };
  const cur = vertCount > 0 ? pool.smoothA.subarray(0, vertCount * 3) : null;

  if (cur) {
    for (let i = 0; i < vertCount * 3; i++) cur[i] = positions[i];

    // 切向 Taubin λ|μ 对（0.5/-0.53）：λ 滑动磨平锯齿，μ 切向膨胀抵消拥挤，
    // 理论体积中性；每轮后立即投影（仅 solid_network，联合迭代）
    const lambda = 0.5;
    const mu = -0.53;
    const passes = 2;   // 实测最优：[λ,μ] 收尾于 μ（膨胀补偿收缩）；[λ,μ,λ] 会重新引入收缩（diamond −5.05→−5.85%）
    const passCoef = (it: number) => (it % 2 === 0 ? lambda : mu);
    const next = pool.smoothB.subarray(0, vertCount * 3);

    for (let it = 0; it < passes; it++) {
      next.set(cur);
      for (const encoded of activeCells) {
        const self = cellVert[encoded];
        if (frozenCap[self]) continue;   // 扇心不动
        const rim = frozen[self] === 1;  // 孔口环顶点：面内约束平滑（磨平轮廓锯齿）
        const cx2 = encoded % R;
        const cy2 = (encoded / R | 0) % R;
        const cz2 = encoded / (R * R) | 0;
        let nx = 0, ny = 0, nz = 0, nc = 0;
        // 6 邻域：直接通过 cellVert 查找，内联边界检查避免 vAt 调用
        if (cx2 > 0) { const nb = cellVert[encoded - 1]; if (nb >= 0) { nx += cur[nb * 3]; ny += cur[nb * 3 + 1]; nz += cur[nb * 3 + 2]; nc++; } }
        if (cx2 < R - 1) { const nb = cellVert[encoded + 1]; if (nb >= 0) { nx += cur[nb * 3]; ny += cur[nb * 3 + 1]; nz += cur[nb * 3 + 2]; nc++; } }
        if (cy2 > 0) { const nb = cellVert[encoded - R]; if (nb >= 0) { nx += cur[nb * 3]; ny += cur[nb * 3 + 1]; nz += cur[nb * 3 + 2]; nc++; } }
        if (cy2 < R - 1) { const nb = cellVert[encoded + R]; if (nb >= 0) { nx += cur[nb * 3]; ny += cur[nb * 3 + 1]; nz += cur[nb * 3 + 2]; nc++; } }
        if (cz2 > 0) { const nb = cellVert[encoded - R * R]; if (nb >= 0) { nx += cur[nb * 3]; ny += cur[nb * 3 + 1]; nz += cur[nb * 3 + 2]; nc++; } }
        if (cz2 < R - 1) { const nb = cellVert[encoded + R * R]; if (nb >= 0) { nx += cur[nb * 3]; ny += cur[nb * 3 + 1]; nz += cur[nb * 3 + 2]; nc++; } }
        if (nc > 0) {
          const i3 = self * 3;
          let dx = nx / nc - cur[i3], dy = ny / nc - cur[i3 + 1], dz = nz / nc - cur[i3 + 2];
          const vx0 = cur[i3], vy0 = cur[i3 + 1], vz0 = cur[i3 + 2];
          const ppx = vx0 / Math.PI, ppy = vy0 / Math.PI, ppz = vz0 / Math.PI;
          if (rim) {
            // 环顶点：面内约束——去掉沿端面/柱面法向的分量，只沿面内滑动
            // （普通均值位移即可：环的邻居都在面附近，面外分量本就小）
            let pnx = 0, pny = 0, pnz = 0;
            if (container === 'cylinder' && Math.abs(ppz) <= 0.96) {
              const r2 = ppx * ppx + ppy * ppy;
              if (r2 > 1e-9) { const rr = Math.sqrt(r2); pnx = ppx / rr; pny = ppy / rr; }
              else { dx = 0; dy = 0; dz = 0; }
            } else if (ppz > 0.96) pnz = 1;
            else if (ppz < -0.96) pnz = -1;
            else if (container === 'cube' && Math.abs(ppx) > 0.96) pnx = ppx > 0 ? 1 : -1;
            else if (container === 'cube' && Math.abs(ppy) > 0.96) pny = ppy > 0 ? 1 : -1;
            else if (Math.abs(ppz) > 0.96) pnz = ppz > 0 ? 1 : -1;
            const dn = dx * pnx + dy * pny + dz * pnz;
            dx -= pnx * dn; dy -= pny * dn; dz -= pnz * dn;
            const coefR = passCoef(it);
            next[i3]     = cur[i3]     + coefR * dx;
            next[i3 + 1] = cur[i3 + 1] + coefR * dy;
            next[i3 + 2] = cur[i3 + 2] + coefR * dz;
            continue;
          }
          // 切向平滑：剥掉位移的法向分量，只沿曲面切面滑动（体积保真的机制保证）
          // 【实测教训】preview 跳过梯度分解会让普通 Laplacian 在薄杆上收缩
          // （R28 −19%）：preview 与 full 必须同管线，保证拖动中所见=导出所得
          if (Math.abs(ppx) <= 0.97 && Math.abs(ppy) <= 0.97 && Math.abs(ppz) <= 0.97) {
            const kpi = 1 / (k * Math.PI);
            const hh = 1e-4;
            const ev = (a: number, b2: number, c2: number, q2x: number, q2y: number, q2z: number): number => {
              const v = hybridFn ? hybridFn(a, b2, c2, q2x, q2y, q2z, w) : projSolidFn!(a, b2, c2, w);
              return tpmsAt(v, biasAt(q2x, q2y, q2z), tEffBase, q2x, q2y, q2z);
            };
            const gxx = (ev(vx0 * k + hh, vy0 * k, vz0 * k, ppx + hh * kpi, ppy, ppz) - ev(vx0 * k - hh, vy0 * k, vz0 * k, ppx - hh * kpi, ppy, ppz)) / (2 * hh);
            const gyy = (ev(vx0 * k, vy0 * k + hh, vz0 * k, ppx, ppy + hh * kpi, ppz) - ev(vx0 * k, vy0 * k - hh, vz0 * k, ppx, ppy - hh * kpi, ppz)) / (2 * hh);
            const gzz = (ev(vx0 * k, vy0 * k, vz0 * k + hh, ppx, ppy, ppz + hh * kpi) - ev(vx0 * k, vy0 * k, vz0 * k - hh, ppx, ppy, ppz - hh * kpi)) / (2 * hh);
            const gl2 = gxx * gxx + gyy * gyy + gzz * gzz;
            if (gl2 > 1e-16) {
              const dot = (dx * gxx + dy * gyy + dz * gzz) / gl2;
              dx -= gxx * dot; dy -= gyy * dot; dz -= gzz * dot;
            }
          }
          const coef = passCoef(it);
          next[i3]     = cur[i3]     + coef * dx;
          next[i3 + 1] = cur[i3 + 1] + coef * dy;
          next[i3 + 2] = cur[i3 + 2] + coef * dz;
        }
      }
      cur.set(next);
      // 每轮平滑后立即写回；投影仍仅 solid_network。
      // 【2026-08-28 A1 尝试定案（已回退）】曾按需求实现壳类门控投影
      // （0.25h 限幅 + |∇f|<1e-4 奇异冻结 + 亚格壁禁动），burr_probe 实测
      // shell 残差纹丝不动（±1% 噪声）——机理解明：平方场 F=dv²−(t/2)² 在
      // 壳中线 dv≈0 处 ∇f≈0 而 fC≈−(t/2)² 为大负值，「|f|>guardK·h·|g|」
      // 守卫恒真 ⇒ 门控系统性跳过的恰是最需要修复的中线顶点；贴近壁面的
      // 顶点本就无需修复。平方场 Newton 对壳类结构性失效。
      // 正确路径（下批候选，高危需独立攻关）：shell-aware 投影——先按 dv
      // 符号锁边、目标解 dv²=(t/2)²−f 偏置、配合薄壁冻结；此即当年
      // projOnly −29.5% 折叠事故的高危领域，须以 29 案例矩阵全程押注验证。
      for (let i = 0; i < vertCount * 3; i++) positions[i] = cur[i];
      if (mode === 'solid_network' && !meshSdf) projectVertices(1); // mesh 容器：投影目标为 TPMS 场会拉离贴壁面——跳过（C5 立项定案）
    }
  }

  // ──────────────────────────────────────────────────────────────
  // 9b. 【B3 解析边界吸附】端面/侧壁/柱面精确平整（仅 frozen 类顶点）
  //     孔口环(frozen)与封盖扇心(frozenCap)天然躺在容器截面上——理论位置是
  //     解析平面 z=±π / x,y=±π 或柱面 r=π。质心均值的浮点抖动虽小，但在端面
  //     上构成「离面高频折痕」的直接来源。判界 ε=0.04 与法线段 BTOL 同口径；
  //     只动 frozen 类顶点避免误拍孔壁过渡区。非 frozen 的一般表面顶点不属
  //     截断线，保持等值面形状不动。
  // ──────────────────────────────────────────────────────────────
  {
    const SNAP_TOL = 0.04;
    for (let vi = 0; vi < vertCount; vi++) {
      if (!frozen[vi]) continue;
      const i3 = vi * 3;
      const px = positions[i3] / Math.PI, py = positions[i3 + 1] / Math.PI, pz = positions[i3 + 2] / Math.PI;
      if (container === 'cylinder') {
        if (pz > 1 - SNAP_TOL) { positions[i3 + 2] = Math.PI; continue; }
        if (pz < -1 + SNAP_TOL) { positions[i3 + 2] = -Math.PI; continue; }
        const r2 = px * px + py * py;
        if (r2 > (1 - SNAP_TOL) * (1 - SNAP_TOL)) {
          const r = Math.sqrt(r2);
          const s = Math.PI / r;   // 径向归一化到精确柱面 r=π(wc)
          positions[i3] *= s;
          positions[i3 + 1] *= s;
        }
        continue;
      }
      // 立方体：逐面互斥判定（一个 frozen 顶点只贴一个面）
      if (pz > 1 - SNAP_TOL) { positions[i3 + 2] = Math.PI; continue; }
      if (pz < -1 + SNAP_TOL) { positions[i3 + 2] = -Math.PI; continue; }
      if (px > 1 - SNAP_TOL) { positions[i3] = Math.PI; continue; }
      if (px < -1 + SNAP_TOL) { positions[i3] = -Math.PI; continue; }
      if (py > 1 - SNAP_TOL) { positions[i3 + 1] = Math.PI; continue; }
      if (py < -1 + SNAP_TOL) { positions[i3 + 1] = -Math.PI; continue; }
    }
  }

  // ──────────────────────────────────────────────────────────────
  // 9c. 鞍点掐捏边顶点分裂：把「4 面共边」的非流形边按面连通性拆成两片，
  //     每片独占自己的边副本 ⇒ 输出对 trimesh/FEA 完全流形。
  //     分 sheet：nm 边不作为连通桥，按其余公共边 BFS 分组；组 0 保留原边，
  //     其余组顶点复制后重挂。若分裂引入开放边（分组病态）则整体回滚。
  //     复制顶点在 splitDupPairs 中登记（原,副本 交替），法线段按对拷贝。
  // ──────────────────────────────────────────────────────────────
  const splitDupPairs: number[] = [];
  // 【2026-08-27 实测结论：此清理禁用】伞面传播分裂在简单 X-掐捏上可安全执行
  // （0 开放边），但簇状掐捏（frd R88 达 1248 条）分裂处会再生新掐捏，
  // 6 轮后计数不降（24→24），且每轮 O(E) 重扫描拖慢重建。残留掐捏
  // 0.008~0.4% 边对切片器/打印无感，netfabb 一键可修——保留守卫代码供
  // 后续「全域拓扑重建」方案参考，当前直接跳过。
  const ENABLE_PINCH_SPLIT = false;
  {
    if (!ENABLE_PINCH_SPLIT) splitDupPairs.length = 0;
    const MAX_SPLIT_PASSES = 6;
    for (let pass = 0; ENABLE_PINCH_SPLIT && pass < MAX_SPLIT_PASSES; pass++) {
      let maxV = 0;
      for (let t = 0; t < indexCount; t++) if (indices[t] > maxV) maxV = indices[t];
      const KM = maxV + 1;
      const ekey = (a: number, b: number) => (a < b ? a * KM + b : b * KM + a);
      const faceAtEdge = new Map<number, number[]>();
      const faceCount = indexCount / 3;
      for (let f = 0; f < faceCount; f++) {
        const a = indices[f * 3], b = indices[f * 3 + 1], c = indices[f * 3 + 2];
        for (const [u, v] of [[a, b], [b, c], [c, a]]) {
          const key = ekey(u, v);
          let arr = faceAtEdge.get(key);
          if (!arr) { arr = []; faceAtEdge.set(key, arr); }
          arr.push(f);
        }
      }
      const nmEdges: { u: number; v: number; faces: number[] }[] = [];
      for (const [key, fs] of faceAtEdge) {
        if (fs.length > 2) nmEdges.push({ u: Math.floor(key / KM), v: key % KM, faces: fs });
      }
      if (nmEdges.length === 0) break;

      // 面邻接（仅经由流形边连通；nm 边不桥接）
      const adj: number[][] = new Array(faceCount);
      for (let f = 0; f < faceCount; f++) adj[f] = [];
      for (const [, fs] of faceAtEdge) {
        if (fs.length !== 2) continue;
        adj[fs[0]].push(fs[1]);
        adj[fs[1]].push(fs[0]);
      }

      const idxSnap = indices.slice(0, indexCount);
      const vertSnap = vertCount;
      let splitAny = false;

      // 逐 nm 边分裂：sheetB（第二个连通片）连同其在 u / v 处的整个伞面
      // 切换到副本顶点 uD / vD。伞面传播沿「过 u(或 v) 的流形轮辐边」BFS——
      // 掐捏顶点的伞面是两个仅共享该顶点的独立环，轮辐两侧同环，
      // 因此传播不越过掐捏边界（越界情形由 openAfter 校验整体回滚兜底）。
      for (const { u, v, faces } of nmEdges) {
        const faceSet = new Set(faces);
        const seen = new Set<number>();
        const sheets: number[][] = [];
        for (const f0 of faces) {
          if (seen.has(f0)) continue;
          const comp = [f0];
          seen.add(f0);
          const queue = [f0];
          while (queue.length) {
            const f = queue.pop()!;
            for (const g of adj[f]) {
              if (faceSet.has(g) && !seen.has(g)) { seen.add(g); comp.push(g); queue.push(g); }
            }
          }
          sheets.push(comp);
        }
        if (sheets.length < 2) continue;
        const sheetB = sheets[1];

        const switchSet = new Set<number>(sheetB);
        const queue = [...sheetB];
        const touches = (f: number, x: number) =>
          indices[f * 3] === x || indices[f * 3 + 1] === x || indices[f * 3 + 2] === x;
        while (queue.length) {
          const f = queue.pop()!;
          const fa = indices[f * 3], fb = indices[f * 3 + 1], fc = indices[f * 3 + 2];
          for (const x of [u, v]) {
            if (!touches(f, x)) continue;
            for (const o of [fa, fb, fc]) {
              if (o === x) continue;
              const fs2 = faceAtEdge.get(ekey(x, o));
              if (!fs2 || fs2.length !== 2) continue;   // 只沿流形轮辐边传播
              for (const g of fs2) {
                if (!switchSet.has(g)) { switchSet.add(g); queue.push(g); }
              }
            }
          }
        }
        if (switchSet.size === 0) continue;
        if (vertCount * 3 + 2 > positions.length) continue;
        const uD = vertCount++;
        const vD = vertCount++;
        positions[uD * 3] = positions[u * 3]; positions[uD * 3 + 1] = positions[u * 3 + 1]; positions[uD * 3 + 2] = positions[u * 3 + 2];
        positions[vD * 3] = positions[v * 3]; positions[vD * 3 + 1] = positions[v * 3 + 1]; positions[vD * 3 + 2] = positions[v * 3 + 2];
        splitDupPairs.push(u, uD, v, vD);
        for (const f of switchSet) {
          for (let j = 0; j < 3; j++) {
            if (indices[f * 3 + j] === u) indices[f * 3 + j] = uD;
            else if (indices[f * 3 + j] === v) indices[f * 3 + j] = vD;
          }
        }
        splitAny = true;
      }
      if (!splitAny) break;

      // 校验：分裂不得引入开放边，否则整体回滚
      const cnt = new Map<number, number>();
      for (let t = 0; t < indexCount; t += 3) {
        const a = indices[t], b = indices[t + 1], c = indices[t + 2];
        for (const [x, y] of [[a, b], [b, c], [c, a]]) {
          const key = ekey(x, y);
          cnt.set(key, (cnt.get(key) ?? 0) + 1);
        }
      }
      let openAfter = 0;
      for (const [, n] of cnt) if (n === 1) openAfter++;
      if (openAfter > 0) {
        indices.set(idxSnap);
        vertCount = vertSnap;
        splitDupPairs.length = 0;
        break;
      }
    }
  }

  // ──────────────────────────────────────────────────────────────
  // 10. 法线计算
  //     full 模式：解析梯度（边界顶点用几何法线，内部用 ∇f）
  //     preview 模式：跳过解析法线，用离散 computeVertexNormals
  // ──────────────────────────────────────────────────────────────
  // ──────────────────────────────────────────────────────────────
  // 9b. 非流形短边焊接（2026-10-11 S8 解锁批 + v1.5 C1 圆柱容器受控扩展）：
  //    · strut 桁架族（strutbcc / strutoctet）：Newton 投影把薄 feature 两侧的胞质心
  //      拉到同一表面点附近 → 亚格距短边被 4 个 sliver 三角共享 = 非流形。只焊「使用次数≠2」
  //      的边，流形边永不动；每轮批量焊全体候选（union-find 合链），迭代至收敛。
  //    · C1 圆柱容器（container === 'cylinder' && !meshSdf）：柱面与 TPMS 曲面在单胞内
  //      相交形成 4 面共边掐捏。仅焊「使用次数≠2」且边长 ≤ 0.6·hStep 的亚格距短边，
  //      流形网格严格 no-op；经典立方体族不进此段（字节级不变量）。
  //    · STRUT-1：焊接后在 §10 法线计算完毕、§11 几何指标与 orientSurface 之前紧缩
  //      未被引用的孤儿顶点，确保 positions/normals 顶点数与导出 STL 一致。
  // ──────────────────────────────────────────────────────────────
  let weldedTotal = 0;
  const isStrutFamily = type === 'strutbcc' || type === 'strutoctet';
  const isCylinderWeld = !isStrutFamily && container === 'cylinder' && !meshSdf;
  if ((isStrutFamily || isCylinderWeld) && indexCount >= 3) {
    const hStep = span / R;
    const maxEdgeLen2 = isCylinderWeld ? (0.6 * hStep) * (0.6 * hStep) : Infinity;
    const vpar = new Int32Array(vertCount);
    for (let i = 0; i < vertCount; i++) vpar[i] = i;
    const vfind = (i: number): number => { while (vpar[i] !== i) { vpar[i] = vpar[vpar[i]]; i = vpar[i]; } return i; };
    for (let round = 0; round < 64; round++) {
      // 边使用计数（当前合并态）
      const use = new Map<number, number>();
      const eu = (a: number, b: number) => {
        if (a === b) return;
        const k = a < b ? a * 4294967296 + b : b * 4294967296 + a;
        use.set(k, (use.get(k) ?? 0) + 1);
      };
      for (let t = 0; t < indexCount; t += 3) {
        eu(vfind(indices[t]), vfind(indices[t + 1]));
        eu(vfind(indices[t + 1]), vfind(indices[t + 2]));
        eu(vfind(indices[t + 2]), vfind(indices[t]));
      }
      // 候选：使用≠2 的边（圆柱容器额外要求亚格距短边 ≤ 0.6·hStep）；每轮全体（union-find 天然处理共享端点链）
      const cands: Array<[number, number]> = [];
      for (const [k, n] of use) {
        if (n === 2) continue;
        const a = Math.floor(k / 4294967296);
        const b = k % 4294967296;
        if (isCylinderWeld) {
          const dx = positions[a * 3] - positions[b * 3];
          const dy = positions[a * 3 + 1] - positions[b * 3 + 1];
          const dz = positions[a * 3 + 2] - positions[b * 3 + 2];
          if (dx * dx + dy * dy + dz * dz > maxEdgeLen2) continue;
        }
        cands.push([a, b]);
      }
      if (cands.length === 0) break;
      let mergedThisRound = 0;
      for (const [a0, b0] of cands) {
        const ra = vfind(a0), rb = vfind(b0);
        if (ra === rb) continue;
        // 位置取中点（低号根保留）
        const lo = Math.min(ra, rb), hi = Math.max(ra, rb);
        positions[lo * 3] = (positions[lo * 3] + positions[hi * 3]) / 2;
        positions[lo * 3 + 1] = (positions[lo * 3 + 1] + positions[hi * 3 + 1]) / 2;
        positions[lo * 3 + 2] = (positions[lo * 3 + 2] + positions[hi * 3 + 2]) / 2;
        vpar[hi] = lo;
        mergedThisRound++;
      }
      if (mergedThisRound === 0) break;
      weldedTotal += mergedThisRound;
      // 重索引 + 去退化三角形（就地压缩）
      let w = 0;
      for (let t = 0; t < indexCount; t += 3) {
        const a = vfind(indices[t]), b = vfind(indices[t + 1]), c = vfind(indices[t + 2]);
        if (a === b || b === c || a === c) continue;
        indices[w++] = a; indices[w++] = b; indices[w++] = c;
      }
      indexCount = w;
    }
  }

  const normals = pool.normals.subarray(0, vertCount * 3);

  if (vertCount > 0 && !isPreview) {
    const BTOL = 0.04;

    // 数值梯度循环不变量外提：c2New/needNumericGrad/solidFn/rawAt 此前在每顶点重算，
    // shell×lookup 族甚至每顶点 getTpmsFunction（真热点）。数值语义不变。
    const c2New = type === 'octo' || type === 'karcher' || type === 'fks' || type === 'fky' || type === 'gprime' || type === 'fcks' || type === 'dprime' || type === 'dp' || type === 'dd' || type === 'dg' || type === 'fcky' || type === 'cdd' || type === 'slotp' || type === 'fs' || type === 'qstar' || type === 'ws' || type === 'strutbcc' || type === 'strutoctet';
    const needNumericGrad = radialOn || hybridEnabled || stressOn || neuralOn || mode !== 'solid_network' || type === 'custom' || c2New;
    let numRawAt: ((a: number, b2: number, c2: number) => number) | null = null;
    if (needNumericGrad) {
      const solidFn = hybridFn ? null : (tpmFn ?? getTpmsFunction(type, customFormula, eqDyn));
      const invKPi = 1 / (k * Math.PI);
      const solidNetNoRadial = mode === 'solid_network' && !radialOn;
      numRawAt = (a: number, b2: number, c2: number): number => {
        const p2x = a * invKPi, p2y = b2 * invKPi, p2z = c2 * invKPi;
        const v = hybridFn ? hybridFn(a, b2, c2, p2x, p2y, p2z, w) : solidFn!(a, b2, c2, w);
        // 【2026-09-29 口径统一（红队 D 定案收口）】法线梯度与提取/投影同走 biasAt：
        // 非 isoGrad 时 biasAt≡biasBase 逐位不变；isoGrad 陡峭 stops 下法线曾与
        // 实际零面偏差 |∇V| 同量级（影响导出法线/着色，不影响拓扑/体积）
        return solidNetNoRadial ? v : tpmsAt(v, biasAt(p2x, p2y, p2z), tEffBase, p2x, p2y, p2z);
      };
    }

    for (const encoded of activeCells) {
      const self = cellVert[encoded];

      const i3 = self * 3;
      const vx = positions[i3], vy = positions[i3 + 1], vz = positions[i3 + 2];
      const px = vx / Math.PI, py = vy / Math.PI, pz = vz / Math.PI;
      let gx: number, gy: number, gz: number;

      // Z 轴上下底面（两种容器通用）
      if (pz > 1 - BTOL) { gx = 0; gy = 0; gz = 1; }
      else if (pz < -1 + BTOL) { gx = 0; gy = 0; gz = -1; }
      // 立方体侧面
      else if (container === 'cube' && px > 1 - BTOL) { gx = 1; gy = 0; gz = 0; }
      else if (container === 'cube' && px < -1 + BTOL) { gx = -1; gy = 0; gz = 0; }
      else if (container === 'cube' && py > 1 - BTOL) { gx = 0; gy = 1; gz = 0; }
      else if (container === 'cube' && py < -1 + BTOL) { gx = 0; gy = -1; gz = 0; }
      // 圆柱侧面：径向外侧法线（平方比较）
      else if (container === 'cylinder') {
        const r2 = px * px + py * py;
        if (r2 > (1 - BTOL) * (1 - BTOL)) {
          const r = Math.sqrt(r2) || 1;
          gx = px / r; gy = py / r; gz = 0;
        } else {
          gx = NaN; gy = NaN; gz = NaN;
        }
      } else {
        gx = NaN; gy = NaN; gz = NaN;
      }

      // 内部顶点法线：
      //  - 纯 solid_network + 非 hybrid + 内置类型：解析梯度（查表/函数一致，parity_math.mjs 守护）
      //  - custom / hybrid / shell / gradient_shell：对最终场做中心差分（解析式对复合场不可靠，
      //    历史 bug：custom 回退到 diamond 梯度、hybrid 用纯 A 侧梯度——法线近反向）
      if (isNaN(gx)) {
        // 【阶段 IV】stress 变换是逐点非线性 warp，解析查表法线不感知 ⇒ 强制数值梯度
        // 【v7.0 Stage I】neural 场同理：解析查表法线与神经场无关 ⇒ 强制数值梯度
        // 【C2 扩展】新 5 族无解析梯度分支——不加守卫会静默落链尾 diamond 公式（v1 审计历史 bug 同款形态）
        if (numRawAt) {
          const rawAt = numRawAt;
          const mx = vx * k, my = vy * k, mz = vz * k;
          const h = 1e-4;
          gx = (rawAt(mx + h, my, mz) - rawAt(mx - h, my, mz)) / (2 * h);
          gy = (rawAt(mx, my + h, mz) - rawAt(mx, my - h, mz)) / (2 * h);
          gz = (rawAt(mx, my, mz + h) - rawAt(mx, my, mz - h)) / (2 * h);
          // STL/仿真惯例：法线指离实体（空气侧）。solid 的 +∇V 即空气侧；
          // shell 类 +∇F 指向 F>0 固体侧 → 取负统一外向（否则导出面定向系统性反转，仿真重建出负体积）
          if (mode !== 'solid_network') { gx = -gx; gy = -gy; gz = -gz; }
        } else {
        const mx = vx * k, my = vy * k, mz = vz * k;
        const Sx = Math.sin(mx), Cx = Math.cos(mx);
        const Sy = Math.sin(my), Cy = Math.cos(my);
        const Sz = Math.sin(mz), Cz = Math.cos(mz);

        if (type === 'gyroid') {
          gx = w[0] * Cx * Cy - w[2] * Sz * Sx;
          gy = w[1] * Cy * Cz - w[0] * Sx * Sy;
          gz = w[2] * Cz * Cx - w[1] * Sy * Sz;
        } else if (type === 'schwarz') {
          gx = -w[0] * Sx; gy = -w[1] * Sy; gz = -w[2] * Sz;
        } else if (type === 'neovius') {
          gx = -3 * w[0] * Sx - 4 * w[1] * Sx * Cy * Cz;
          gy = -3 * w[0] * Sy - 4 * w[1] * Cx * Sy * Cz;
          gz = -3 * w[0] * Sz - 4 * w[1] * Cx * Cy * Sz;
        } else if (type === 'iwp') {
          const S2x = Math.sin(2 * mx), S2y = Math.sin(2 * my), S2z = Math.sin(2 * mz);
          gx = -2 * w[0] * Sx * (Cy + Cz) + 2 * w[1] * S2x;
          gy = -2 * w[0] * Sy * (Cz + Cx) + 2 * w[1] * S2y;
          gz = -2 * w[0] * Sz * (Cx + Cy) + 2 * w[1] * S2z;
        } else if (type === 'frd') {
          const S2x = Math.sin(2 * mx), S2y = Math.sin(2 * my), S2z = Math.sin(2 * mz);
          const C2x = Math.cos(2 * mx), C2y = Math.cos(2 * my), C2z = Math.cos(2 * mz);
          gx = -4 * w[0] * Sx * Cy * Cz + 2 * w[1] * S2x * (C2y + C2z);
          gy = -4 * w[0] * Cx * Sy * Cz + 2 * w[1] * S2y * (C2z + C2x);
          gz = -4 * w[0] * Cx * Cy * Sz + 2 * w[1] * S2z * (C2x + C2y);
        } else if (type === 'lidinoid') {
          const C2x = Math.cos(2 * mx), C2y = Math.cos(2 * my), C2z = Math.cos(2 * mz);
          const S2x = Math.sin(2 * mx), S2y = Math.sin(2 * my), S2z = Math.sin(2 * mz);
          const dAx = 2 * C2x * Cy * Sz + 2 * Sy * Cy * Cz * Cx - 2 * Sz * Cz * Sx * Sy;
          const dAy = -2 * Sx * Cx * Sy * Sz + 2 * C2y * Cz * Sx + 2 * Sz * Cz * Cx * Cy;
          const dAz = 2 * Sx * Cx * Cy * Cz - 2 * Sy * Cy * Sz * Sx + 2 * C2z * Cx * Sy;
          // B = cos2x·cos2y + cos2y·cos2z + cos2z·cos2x → ∂B/∂x = -2·sin2x·(cos2y + cos2z)（历史 bug：第二项循环错位）
          const dBx = -2 * S2x * (C2y + C2z);
          const dBy = -2 * S2y * (C2z + C2x);
          const dBz = -2 * S2z * (C2x + C2y);
          gx = 0.5 * w[0] * dAx - 0.5 * w[1] * dBx;
          gy = 0.5 * w[0] * dAy - 0.5 * w[1] * dBy;
          gz = 0.5 * w[0] * dAz - 0.5 * w[1] * dBz;
        } else if (type === 'splitp') {
          const C2x = Math.cos(2 * mx), C2y = Math.cos(2 * my), C2z = Math.cos(2 * mz);
          const S2x = Math.sin(2 * mx), S2y = Math.sin(2 * my), S2z = Math.sin(2 * mz);
          const dAx = 2 * C2x * Cy * Sz + 2 * Cx * Sy * Cy * Cz - 2 * Sx * Sy * Sz * Cz;
          const dAy = -2 * Sx * Cx * Sy * Sz + 2 * Sx * Cz * C2y + 2 * Cx * Cy * Sz * Cz;
          const dAz = 2 * Sx * Cx * Cy * Cz - 2 * Sx * Sy * Cy * Sz + 2 * Cx * Sy * C2z;
          const dBx = -2 * S2x * (C2y + C2z);
          const dBy = -2 * S2y * (C2z + C2x);
          const dBz = -2 * S2z * (C2x + C2y);
          const dCx = -2 * S2x, dCy = -2 * S2y, dCz = -2 * S2z;
          gx = 1.1 * w[0] * dAx - 0.2 * w[1] * dBx - 0.4 * w[2] * dCx;
          gy = 1.1 * w[0] * dAy - 0.2 * w[1] * dBy - 0.4 * w[2] * dCy;
          gz = 1.1 * w[0] * dAz - 0.2 * w[1] * dBz - 0.4 * w[2] * dCz;
        } else { // diamond：v = w0·Sx·Sy·Sz + w1·Sx·Cy·Cz + w2·Cx·Sy·Cz + w3·Cx·Cy·Sz
          gx = w[0] * Cx * Sy * Sz + w[1] * Cx * Cy * Cz - w[2] * Sx * Sy * Cz - w[3] * Sx * Cy * Sz;
          gy = w[0] * Sx * Cy * Sz - w[1] * Sx * Sy * Cz + w[2] * Cx * Cy * Cz - w[3] * Cx * Sy * Sz;
          gz = w[0] * Sx * Sy * Cz - w[1] * Sx * Cy * Sz - w[2] * Cx * Sy * Sz + w[3] * Cx * Cy * Cz; // w2 项 Sz（历史笔误 Cz）
        }
        }

        const len = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
        gx /= len; gy /= len; gz /= len;
      }

      normals[i3] = gx;
      normals[i3 + 1] = gy;
      normals[i3 + 2] = gz;
    }
    // 掐捏分裂的复制顶点继承原顶点法线
    for (let i = 0; i < splitDupPairs.length; i += 2) {
      const o = splitDupPairs[i] * 3, d = splitDupPairs[i + 1] * 3;
      normals[d] = normals[o]; normals[d + 1] = normals[o + 1]; normals[d + 2] = normals[o + 2];
    }
    // 红队 V-3b：piecewise 常数/混叠公式的数值梯度恒 0 → 法线 (0,0,0) 渲染黑斑。
    // 兜底：对这些顶点用离散面法线（preview 同款）局部重算。
    let zeroNormals = 0;
    for (let i = 0; i < vertCount; i++) {
      if (Math.abs(normals[i * 3]) + Math.abs(normals[i * 3 + 1]) + Math.abs(normals[i * 3 + 2]) < 1e-6) zeroNormals++;
    }
    if (zeroNormals > 0) {
      const scratch = new Float32Array(vertCount * 3);
      computeVertexNormals(
        positions.subarray(0, vertCount * 3),
        indices.subarray(0, indexCount),
        scratch,
      );
      for (let i = 0; i < vertCount; i++) {
        if (Math.abs(normals[i * 3]) + Math.abs(normals[i * 3 + 1]) + Math.abs(normals[i * 3 + 2]) < 1e-6) {
          normals[i * 3] = scratch[i * 3]; normals[i * 3 + 1] = scratch[i * 3 + 1]; normals[i * 3 + 2] = scratch[i * 3 + 2];
        }
      }
    }
  } else if (vertCount > 0) {
    computeVertexNormals(
      positions.subarray(0, vertCount * 3),
      indices.subarray(0, indexCount),
      normals,
    );
  }

  // ──────────────────────────────────────────────────────────────
  // 10b. 【STRUT-1 / C1】焊接后孤儿顶点紧缩（在 §10 法线计算完毕、§11 指标与定向前）
  //     9b 焊接合并后被吞并的 hi 顶点不再被 indices 引用，若留在 positions/normals 中，
  //     清单 meshHash 顶点数段会多于导出 STL 重建顶点数（check-delivery --zip 判 fail）。
  //     两遍升序扫描（nv <= old 不变量）保证就地覆盖安全、保持原顶点序且 O(V + T)。
  // ──────────────────────────────────────────────────────────────
  if (weldedTotal > 0 && vertCount > 0 && indexCount > 0) {
    const used = new Uint8Array(vertCount);
    for (let t = 0; t < indexCount; t++) used[indices[t]] = 1;
    const remap = new Int32Array(vertCount).fill(-1);
    let nextV = 0;
    for (let old = 0; old < vertCount; old++) {
      if (!used[old]) continue;
      const nv = nextV++;
      remap[old] = nv;
      if (nv !== old) {
        const o3 = old * 3, n3 = nv * 3;
        positions[n3] = positions[o3];
        positions[n3 + 1] = positions[o3 + 1];
        positions[n3 + 2] = positions[o3 + 2];
        normals[n3] = normals[o3];
        normals[n3 + 1] = normals[o3 + 1];
        normals[n3 + 2] = normals[o3 + 2];
      }
    }
    for (let t = 0; t < indexCount; t++) indices[t] = remap[indices[t]];
    vertCount = nextV;
  }

  // ──────────────────────────────────────────────────────────────
  // 11. 几何指标：表面积、包围体积、比表面积 Sv
  // ──────────────────────────────────────────────────────────────
  // 分母（表观体积）：mesh 容器 = 自身散度体积 volumePhys（phys³）× containerMmPerPhys³（d³，mm³/phys³），
  // d = domain.scale = 最长轴半宽/0.95；cube 校验：phys 域 [-0.95,0.95] 立方 × d = 1.9d mm 边长 ✓。
  // cube/cylinder = 解析包络（cylinder πL³/4 自 2026-09 前即正确）。
  // mm 因子：wc = phys × π，故 mesh 容器的 mm/wc = d/π（units.containerMmPerWc）；内建容器 = 显式总宽
  // 经 BuildParams.mmPerWc 传入，缺省回落 legacy 因子。
  // 【2026-12-20 第三轮】此前 mesh 容器一律用 legacy 因子 wcToMmFactor(periods)、包络用 (periods/2)³——
  // 等于假定「容器全宽 = 周期数 mm」，与容器原文件的毫米尺寸无关（20 mm 壳包络 54.9 mm³，实为 8000）。
  const mmPerWc = meshSdf ? containerMmPerWc(params.containerMmPerPhys) : (params.mmPerWc ?? wcToMmFactor(params.periods));
  const envVolumeMm3 = meshSdf
    ? params.containerVolumePhys! * params.containerMmPerPhys! * params.containerMmPerPhys! * params.containerMmPerPhys!
    : computeEnvelopeVolume(mmPerWc, params.containerShape);
  let surfaceArea = 0;
  let envelopeVolume = 0;
  let svRatio = 0;

  if (vertCount > 0 && indexCount > 0) {
    surfaceArea = computeSurfaceArea(
      positions.subarray(0, vertCount * 3),
      indices.subarray(0, indexCount),
      mmPerWc,
    );
    envelopeVolume = envVolumeMm3;
    svRatio = computeSvRatio(surfaceArea, envelopeVolume);
  }

  // 网格实测固相体积分数：统一绕向后的有向体积 ÷ 包络体积。
  // 与 porosityEstimate（公式格子 MC）独立——薄壁/倍频曲面下格子 MC 有
  // 最高 13pp 量化偏差，网格实测才是 STL 的真实材料占比。
  // 【2026-12-20 定向口径】体积取自与 STL 导出器同一份统一绕向（mesh-orientation.ts），不再用
  // 原始索引流：三角缠绕与场梯度无关，原始索引流含局部反向三角时发散体积偏离导出 STL 的真值
  //（实测 iwp R48k2 0.339pp、octo 0.208pp、karcher 0.096pp）。原始索引流的比值另以
  // rawIndexSolidFraction 披露；网格非闭合（开放边/非流形边非零）时 meshClosed=false——此时体积
  // 只是估计，不得当作已验收的闭合实体体积。共享的 positions/indices 不被改写（orientSurface 返回新索引）。
  let meshSolidFraction = 0;
  let rawIndexSolidFraction = 0;
  let meshClosed = false;
  if (vertCount > 0 && indexCount > 0) {
    // 分子分母须在同一坐标系：固相体积 × mmPerWc³ ÷ 包络（包络已按同一 mmPerWc 换算）。
    // 此前分子恒用 legacy 因子 wcToMmFactor(periods)³、再 Math.min(1,·) 截断——显式总宽 L≠periods
    // 时固相分数被放大 (periods/L)³：L>k 孔隙率虚高（4 周期 10 mm 实测 98.7%，真值 79.3%），
    // L<k 时越界比值被截成 1、孔隙率读 0%。比值不再钳制：meshSolidFraction 是未钳制的实测比，
    // 越出 [0,1] 即网格/单位异常的可见信号；porosityEstimate 另行钳到 [0,1] 供下游安全消费。
    const mm3 = mmPerWc * mmPerWc * mmPerWc;
    const toFraction = (vol6: number) => (envVolumeMm3 > 0 ? (Math.abs(vol6) / 6) * mm3 / envVolumeMm3 : 0);
    let rawVol6 = 0;
    for (let t = 0; t < indexCount; t += 3) {
      const i0 = indices[t] * 3, i1 = indices[t + 1] * 3, i2 = indices[t + 2] * 3;
      rawVol6 += positions[i0] * (positions[i1 + 1] * positions[i2 + 2] - positions[i1 + 2] * positions[i2 + 1])
        + positions[i0 + 1] * (positions[i1 + 2] * positions[i2] - positions[i1] * positions[i2 + 2])
        + positions[i0 + 2] * (positions[i1] * positions[i2 + 1] - positions[i1 + 1] * positions[i2]);
    }
    rawIndexSolidFraction = toFraction(rawVol6);
    const oriented = orientSurface(positions, vertCount, indices, indexCount / 3);
    meshClosed = oriented.openEdges === 0 && oriented.nonManifoldEdges === 0;
    meshSolidFraction = toFraction(oriented.volume6);
  }

  const buildTimeMs = performance.now() - t0;

  // 顶点颜色（Colormap 热力图）：S(x) 仅依赖顶点坐标，颜色生成不参与等值面
  // 提取，任何一步几何失败都不该被着色逻辑放大——放在最后、独立 try 无必要
  // （内部无除零路径，退化 range 已钳中性感）。mode 由主线程校验后传入。
  const colors =
    params.coloring && params.coloring !== 'none' && vertCount > 0
      ? computeVertexColors(positions, vertCount, {
          mode: params.coloring,
          hybrid: hybridEnabled ? params.hybrid : undefined,
          stress: stressCfg ?? undefined,
          gradientDir: params.gradientDir,          field: {
            type: params.type,
            customFormula: params.customFormula,
            weights: params.weights,
            periods: params.periods,
            thickness: params.thickness,
            iso: params.iso,
          },
        })
      : null;

  return {
    id: 0,
    type: 'result',
    positions: positions.slice(0, vertCount * 3),
    normals: normals.slice(0, vertCount * 3),
    indices: indices.slice(0, indexCount),
    colors: colors ?? undefined,
    vertCount,
    triCount: Math.floor(indexCount / 3),
    // 孔隙率采用网格实测口径（1 − 发散体积/包络），公式格子 MC 仅作二分目标旁证：
    // 薄壁/倍频曲面下格子 MC 有最高 13pp 量化偏差，实测口径让 UI 与物理指标
    // （Gibson-Ashby/渗透率）忠实于导出的 STL 本体。钳到 [0,1]：越界说明网格非有效闭合实体，
    // 未钳制比值见 meshSolidFraction。
    porosityEstimate: Math.max(0, Math.min(1, 1 - meshSolidFraction)),
    isoUsed: isoUsedReport,
    resolution: params.resolution,
    surfaceArea,
    envelopeVolume,
    svRatio,
    meshSolidFraction,
    /** 原始索引流（未统一绕向）的固相体积分数——披露用，与 meshSolidFraction 的差即定向偏差 */
    rawIndexSolidFraction,
    /** 网格是否闭合（统一绕向时的边配对：开放边 0 且非流形边 0）；false 时体积只是估计 */
    meshClosed,
    /** 本结果指标所用的 wc→mm 因子（外部容器 = domain.scale/π）——导出顶点必须用同一因子 */
    mmPerWc,
    nmEdgeCount,
    buildTimeMs,
  };
}
