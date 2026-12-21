/**
 * 全工程唯一的物理单位换算源（ SCALE 统一，2026-07-26 P2-2）。
 *
 * 关键事实：Surface Nets 输出的顶点坐标域恒为 wc ∈ [-π, π]。
 * 周期数 k（state.cellSize，1~5）不扩展坐标域，而是通过频率 sin(k·x) 编码。
 *
 * 物理约定：1 period = 1 mm，即 k 个周期的模型总宽 = k mm。
 * 因此 wc → mm 的缩放因子 = cellSize / (2π)：
 *   总宽 wc 跨度 2π × cellSize/(2π) = cellSize mm ✓
 *
 * 渲染/测量/导出（STL/VTK/物理指标）必须引用本模块，禁止再手写 0.33 或
 * cellSize/(2π) 字面量，防止两套比例尺漂移（历史上 caliper 用 ÷0.33 把
 * 弧度值当 mm、metrics 用 cellSize/(2π)，跨面板读数不可比）。
 */

/** wc → 屏幕显示空间的视觉缩放（与 main.ts 中 mesh.scale 保持一致） */
export const DISPLAY_SCALE = 0.33;

/**
 * wc 坐标 → 物理毫米的换算因子。
 * @param cellSize 周期数（state.cellSize）
 * @returns 每单位 wc 对应的毫米数
 */
export function wcToMmFactor(cellSize: number): number {
  return cellSize / (2 * Math.PI);
}

/**
 * 以试样总宽（mm）为基准的 wc→mm 换算因子（2026-10-24 实用性审查 #1 尺寸契约统一）。
 *
 * 尺寸契约三层量（单一真源，禁止入口各写一套换算）：
 *   · 总宽 specimenSizeMm —— 显式给定时为唯一基准（STL/INP/报告全部消费本接口）
 *   · 周期数 periods      —— 几何频率（sin(k·x)），不改变坐标域
 *   · 单胞 mm = specimenSizeMm / periods —— 派生量，仅披露用
 *
 * 【两套 cellSize 同名异义警示】state.cellSize（UI/手动设计）= 周期数（1 period=1mm，
 * 总宽=k mm）；inverse-design.ts 的 DesignParams.cellSize = 单胞 mm [1,5]。推荐/逆设计
 * 候选传入构建时必须显式换算（周期数与总宽分开传），不得把单胞 mm 直接写进周期数。
 *
 * @param specimenSizeMm 试样总宽（mm）
 * @returns 每单位 wc 对应的毫米数（总宽 = 2π wc × 因子 = specimenSizeMm）
 */
export function wcToMmFactorByWidth(specimenSizeMm: number): number {
  return specimenSizeMm / (2 * Math.PI);
}

/**
 * 生效 wc→mm 因子（批六 UI 独立尺寸唯一入口）：显式总宽优先，null 回落
 * 「1 period=1mm」legacy 因子。所有 mm 口径消费点必须经本函数，禁止各自判断。
 */
export function effectiveMmFactor(periods: number, specimenSizeMm: number | null): number {
  return specimenSizeMm != null ? wcToMmFactorByWidth(specimenSizeMm) : wcToMmFactor(periods);
}

/**
 * 【2026-12-20 第三轮】外部 STL 容器的尺度入口（单一来源）。
 *
 * 三套坐标互不混算：
 *   · 原始 STL：毫米；原点与朝向随原文件（容器中心偏移是另一项变换，不并入尺度）
 *   · phys：容器归一化域 [-1,1]³；d = domain.scale = 最长轴半宽 / 0.95（mm/phys，computeMeshSDF）
 *   · wc：Surface Nets 输出域 [-π,π]³，且 wc = phys × π
 * 所以 mm/wc = d/π；容器体积 mm³ = volumePhys × d³；表面积 mm² = wc 面积 × (d/π)²。
 *
 * 容器自带固有毫米尺度，与「1 period = 1 mm」及显式总宽都无关。d 缺失、非有限或非正时
 * 一律抛错，不得回退每周期 1 mm 的 legacy 因子——20 mm 立方壳曾因此导出成约 63 mm。
 */
export function containerMmPerWc(mmPerPhys: number | null | undefined): number {
  if (typeof mmPerPhys !== 'number' || !Number.isFinite(mmPerPhys) || mmPerPhys <= 0)
    throw new Error('外部容器尺度无效（应传 computeMeshSDF 的 domain.scale，mm/phys，有限且 > 0）——不得回退每周期 1 mm 口径');
  return mmPerPhys / Math.PI;
}

/** 外部容器封闭体积（mm³）= volumePhys（phys³）× d³；volumePhys 非法即抛错（不回退 AABB 盒体积） */
export function containerVolumeMm3(volumePhys: number | null | undefined, mmPerPhys: number | null | undefined): number {
  if (typeof volumePhys !== 'number' || !Number.isFinite(volumePhys) || volumePhys <= 0 || volumePhys > 8)
    throw new Error('外部容器体积无效（应传 computeMeshSDF 的 volumePhys，phys³，(0,8]）');
  return volumePhys * Math.pow(containerMmPerWc(mmPerPhys) * Math.PI, 3);
}

/**
 * 生效 wc→mm 因子的唯一解析口：外部容器优先（容器自带尺度），否则显式总宽，否则 legacy。
 * 所有 mm 口径的导出与测量都必须经本函数，禁止各处再写 `meshCont ? meshCont.scale : effMm(s)`。
 */
export function resolveMmPerWc(periods: number, specimenSizeMm: number | null | undefined, containerMmPerPhys?: number | null): number {
  return containerMmPerPhys != null ? containerMmPerWc(containerMmPerPhys) : effectiveMmFactor(periods, specimenSizeMm ?? null);
}

/**
 * 网格分辨率的「每周期格数」系数。
 * I-WP / F-RD / Neovius 的公式含 cos(2kx) 与 cos³ 积项，特征空间频率高于
 * 基频曲面（谐波至 2k~3k）；相同 R 下每特征周期的格数减少，弦切离散误差
 * 显著放大（IWP@R61 实测 −17%、Neovius −7%）。因此这三类曲面的分辨率
 * 密度加倍补偿。分辨率全局上限 128（C2 第二批场离散补偿：BufferPool 场缓冲扩至 2.5M 采样点，2026-09-09；高谐波族 HD 密度触顶让渡后可达 128）。
 */
export function resolutionPerPeriod(type: string, structureMode?: string, gradientDir?: string): number {
  if (type === 'iwp' || type === 'frd' || type === 'neovius') return 28;
  // 梯度壳非 z 向：壁厚尺度 [0.1,1.5]·t 全程变化，亚格化区域大（raw 实测 −10.6%），密度加倍补偿
  if (structureMode === 'gradient_shell' && gradientDir && gradientDir !== 'z') return 28;
  return 14;
}

/** HD 分辨率上限（BufferPool 场缓冲 2.5M 采样点 ⇒ N≤135，留余量定 128） */
export const RES_CAP_HD = 128;

/**
 * 【A2 密度保优】HD 重建分辨率（单一来源；main.ts / script-exporter / app.html 同步消费）。
 *
 * 旧公式 min(96, 19+k·pp) 在触顶后把「19 格截距」也压进 96 预算，每周期实际
 * 密度跌至 (96−19)/k——倍频 k=5 时仅 15.4/周期，较设计值 28 断崖 −45%
 * （毛刺诊断报告 R1）。修正语义：
 *   · 未触顶：线性式原样保留（既有审计标定与渲染体验零变动）
 *   · 触顶：预算全部让渡给特征周期密度 ceil(k·pp)，砍掉无效截距
 */
export function hdResolution(type: string, structureMode?: string, gradientDir?: string, k = 3): number {
  const pp = resolutionPerPeriod(type, structureMode, gradientDir);
  const linear = 19 + k * pp;
  if (linear <= RES_CAP_HD) return Math.round(linear);
  return Math.min(RES_CAP_HD, Math.ceil(k * pp));
}

/** L2 中间档分辨率（同 A2 触顶语义，cap=72、密度带 10/14 折扣） */
export function l2Resolution(type: string, structureMode?: string, gradientDir?: string, k = 3): number {
  const pp = resolutionPerPeriod(type, structureMode, gradientDir) * 10 / 14;
  const linear = 19 + k * pp;
  if (linear <= 72) return Math.round(linear);
  return Math.min(72, Math.ceil(k * pp));
}
