/**
 * calibrated-benchmarks.ts — 高保真标定锚点单源（M2）
 *
 * 严令：本文件所有数值逐字核对自权威源，零编造、零旧值：
 *   - 固体侧 docs/fea-calibration.md「T4 EXPL 三点」节（2026-11-29/30）
 *   - 流体侧 docs/cfd-wss-window-caliber.md（2026-11-21 定案）
 *   - 报告层 sim/.../multifidelity_verification_report.json → docs/cfd-multifidelity-report.json T3/T4 行
 * 禁抄：T3 ×1000 修正前旧压降（30.907/309.171 Pa）、旧 β=272（×1000 通量噪声）。
 * 适用域：T4 EXPL 标定域 k≥2（k=1 偏软 −16%/−31%，见 fea-calibration 尺寸效应注）。
 */

// ── 固体侧：T4 ABAQUS EXPL 三点（gyroid k2 R20 cs4mm，C3D10M，5ms/2e-7/μ0.3）──

export interface ExplCalPoint {
  /** 孔隙率 ε（0~1） */
  porosity: number;
  /** 实测 Rp0.2（MPa） */
  rp02_MPa: number;
  /** 实测平台应力 σ_pl（MPa） */
  plateau_MPa: number;
  /** 实测 E*（EXPL toe 补偿，MPa，E=2000MPa 基体） */
  E_MPa: number;
  /** T1 解析代理预测 Rp0.2（MPa） */
  pred_rp02_MPa: number;
  /** T1 解析代理预测平台应力（MPa） */
  pred_plateau_MPa: number;
  /** Standard 律预测 E*（MPa，1.02·ρ̄^2.25 口径） */
  pred_E_MPa: number;
  /** Rp0.2 偏差（实测−预测)/预测 */
  dev_rp02: number;
  /** 平台偏差 */
  dev_plateau: number;
  /** E* 偏差（EXPL vs Standard 律） */
  dev_E: number;
}

/** T4 EXPL 三点实测锚（docs/fea-calibration.md 56-60 行逐字） */
export const EXPL_THREE_POINT: readonly ExplCalPoint[] = [
  {
    porosity: 0.70, rp02_MPa: 2.768, plateau_MPa: 4.987, E_MPa: 133.1,
    pred_rp02_MPa: 2.549, pred_plateau_MPa: 4.820, pred_E_MPa: 136.3,
    dev_rp02: 0.086, dev_plateau: 0.035, dev_E: -0.023,
  },
  {
    porosity: 0.60, rp02_MPa: 5.051, plateau_MPa: 9.442, E_MPa: 253.2,
    pred_rp02_MPa: 4.616, pred_plateau_MPa: 9.787, pred_E_MPa: 260.4,
    dev_rp02: 0.094, dev_plateau: -0.035, dev_E: -0.028,
  },
  {
    porosity: 0.50, rp02_MPa: 8.117, plateau_MPa: 16.840, E_MPa: 416.0,
    pred_rp02_MPa: 7.316, pred_plateau_MPa: 16.952, pred_E_MPa: 430.2,
    dev_rp02: 0.110, dev_plateau: -0.007, dev_E: -0.033,
  },
];

/** 幂律（docs/fea-calibration.md 19-22 行，STL 实测口径） */
export const POWER_LAWS = {
  // E*/Es = 1.02·ρ̄^2.25（Standard C3D10 线弹性四点）
  E_std: { C1: 1.02, n: 2.25 },
  // Rp0.2/σys = 0.54·ρ̄^2.02（Explicit 三点，屈服 bending 型）
  rp02: { C2: 0.54, n: 2.02 },
  // 平台σ/σys = 1.64·ρ̄^2.41（Explicit 三点，屈曲加权）
  plateau: { C: 1.64, n: 2.41 },
  // Explicit E* 旧律 0.81·ρ̄^2.19 —— 降级历史口径（2026-11-29 勘误），勿用于预测
  E_expl_legacy: { C: 0.81, n: 2.19, deprecated: true },
} as const;

/** 适用域披露（docs/fea-calibration.md「尺寸效应与经典相反」注） */
export const SOLID_APPLICABILITY = {
  minPeriods: 2,
  note: 'T4 EXPL 标定域 k≥2；k=1 显著偏软（E* −16%/平台 −31%），顶底单相位截面效应。',
} as const;

// ── 流体侧：T3 WSL OF13 + T4 COMSOL MPh 双解互证 ──

export interface FluidAnchor {
  /** 渗透率 K（mm²） */
  K_mm2: number;
  /** 渗透率 K（m²） */
  K_m2: number;
  /** Forchheimer 惯性系数 β（m⁻¹） */
  beta_m1: number;
  /** β 范围（双解一致带） */
  beta_range_m1: readonly [number, number];
  /** WSS 成骨窗口比（OF 面元口径，可引单值） */
  wssWindowPct: number;
  /** 口径说明 */
  caliberNote: string;
}

/**
 * 流体标定锚（docs/cfd-multifidelity-report.json T3_wsl_openfoam13 + T4_comsol_mph 行；
 * docs/cfd-wss-window-caliber.md 终判 29.4%）。
 * 禁抄：旧 dp 30.907/309.171 Pa（×1000 修正前）、旧 β=272（数值噪声）。
 */
export const FLUID_ANCHOR: FluidAnchor = {
  K_mm2: 0.11515,
  K_m2: 1.1515e-7,
  beta_m1: 562.7,
  beta_range_m1: [500, 583],
  wssWindowPct: 29.4,
  caliberNote:
    'K=T3 WSL OF13 snappy（0.11515 mm²）× T4 COMSOL MPh 双解 0.4% 互证（0.11472 mm²）；' +
    'β=562.7 m⁻¹（COMSOL 三点二次律，OF@10mm/s 独立点差 1.2%），带 β≈500–583；' +
    'WSS 窗口 29.4%（OF 面元口径可引单值），COMSOL 7.03% 低偏口径仅随附；' +
    'Δp@1mm/s=0.030917 Pa（T3，修正后）/0.031031 Pa（COMSOL，0.4% 差）。',
} as const;

/** T3/T4 修正后压降（禁用修正前 30.907/309.171） */
export const FLUID_DP_PA = { v1_1mms: 0.030917, v2_10mms: 0.309171, comsol_v1: 0.031031 } as const;

// ── 邻域判定与展示 ──

export interface CalNeighborhood {
  inBand: boolean;
  /** 最近标定点 */
  nearest: ExplCalPoint;
  /** |ε − nearest.porosity| */
  dPorosity: number;
}

/**
 * 判断当前设计（族=gyroid、周期 k、孔隙率 ε）是否落入 T4 EXPL 标定邻域。
 * 邻域定义：族=gyroid ∧ k≥2 ∧ |ε−标定点|≤0.05（三点 p50/60/70 覆盖 0.45–0.75）。
 */
export function matchExplNeighborhood(type: string, porosity01: number, periods: number): CalNeighborhood | null {
  if (type !== 'gyroid') return null;
  if (periods < SOLID_APPLICABILITY.minPeriods) return null;
  let best: ExplCalPoint = EXPL_THREE_POINT[0];
  let bestD = Infinity;
  for (const p of EXPL_THREE_POINT) {
    const d = Math.abs(porosity01 - p.porosity);
    if (d < bestD) { bestD = d; best = p; }
  }
  return { inBand: bestD <= 0.05 + 1e-9, nearest: best, dPorosity: bestD };
}

/** 对照带文案（落入标定邻域时展示） */
export function formatExplBand(nb: CalNeighborhood): string {
  const p = nb.nearest;
  return (
    `高保真标定对照带（T4 ABAQUS EXPL · gyroid k2 · p${Math.round(p.porosity * 100)}）：` +
    `E*=${p.E_MPa.toFixed(1)} MPa（Standard 律 ${p.pred_E_MPa.toFixed(1)}，偏差 ${(p.dev_E * 100).toFixed(1)}%）· ` +
    `Rp0.2=${p.rp02_MPa.toFixed(3)} MPa（代理 ${p.pred_rp02_MPa.toFixed(3)}，偏差 +${(p.dev_rp02 * 100).toFixed(1)}%）· ` +
    `平台=${p.plateau_MPa.toFixed(3)} MPa（偏差 ${(p.dev_plateau * 100).toFixed(1)}%）` +
    `｜来源 docs/fea-calibration.md T4 EXPL 三点｜适用域 k≥2｜Rp0.2 系统性 ~10% 偏移归因待 Gemini 外裁`
  );
}

/** 外推域诚实披露（未落入标定邻域时展示） */
export function formatExtrapolation(type: string, porosity01: number, periods: number): string {
  if (type !== 'gyroid') {
    return `解析外推域：${type} 族无 T4 EXPL 实测锚，当前 E*/Rp0.2/平台为解析代理预测（Gibson-Ashby/幂律），非 FE 标定值。`;
  }
  if (periods < SOLID_APPLICABILITY.minPeriods) {
    return `解析外推域：k=${periods} < 2，T4 标定适用域 k≥2（k=1 显著偏软 E* −16%）。预测仅供趋势参考。`;
  }
  const nearestPp = Math.min(...EXPL_THREE_POINT.map(p => Math.abs(porosity01 - p.porosity)));
  return `解析外推域：孔隙率 ${(porosity01 * 100).toFixed(0)}% 距最近标定点差 ${(nearestPp * 100).toFixed(0)}pp（标定带 p50/60/70 ±5pp）。当前读数为解析代理预测。`;
}

/** 流体锚展示（CFD 读数区 / Pareto κ 轴引用） */
export function formatFluidBand(): string {
  return (
    `高保真标定对照带（T3 OF13 + T4 COMSOL 双解互证）：` +
    `K=${FLUID_ANCHOR.K_mm2.toFixed(5)} mm²（双解差 0.4%）· ` +
    `β=${FLUID_ANCHOR.beta_m1.toFixed(1)} m⁻¹（带 ${FLUID_ANCHOR.beta_range_m1[0]}–${FLUID_ANCHOR.beta_range_m1[1]}）· ` +
    `WSS 窗口 ${FLUID_ANCHOR.wssWindowPct}%（OF 面元可引）｜来源 docs/cfd-wss-window-caliber.md｜` +
    `禁抄旧值 β=272/旧压降 30.9 Pa`
  );
}

/** 综合判读：固体侧 + 流体侧（供工程观察卡一键展示） */
export function formatCalibrationSummary(type: string, porosity01: number, periods: number): string {
  const nb = matchExplNeighborhood(type, porosity01, periods);
  const solid = nb && nb.inBand ? formatExplBand(nb) : formatExtrapolation(type, porosity01, periods);
  return solid + '\n' + formatFluidBand();
}
