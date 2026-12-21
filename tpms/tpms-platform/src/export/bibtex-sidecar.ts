import type { AppState, PhysicsMetrics } from '../types';

const DOI_MAP: Record<string, string> = {
  gyroid: '10.1016/j.ijsolstr.2017.02.015',
  diamond: '10.1016/j.actbio.2018.04.011',
  schwarz: '10.1016/j.addma.2017.03.019',
  'i-wp': '10.1016/j.mechmat.2022.104504',
  'f-rd': '',
  neovius: '10.1016/j.eml.2020.100688',
  lidinoid: '10.1039/FT9908600769', // Lidin & Larsson 1990 Faraday Trans.（2026-09-15 检索到——旧登记"无 DOI"过时）
  splitp: '',
  octo: '',
  karcher: '',
  fks: '',
  fky: '',
  gprime: '',
  fcks: '',
  dprime: '',
  dp: '',
  dd: '',
  dg: '',
  fcky: '',
  cdd: '',
  custom: '',
  slotp: '',
  fs: '',
  qstar: '',
  ws: '',
  // f-rd / splitp：原始数学文献（Schoen 1970 NASA TN D-5541）无 DOI 为定论（2026-09-15 复检确认），
  // NTRS 永久链接 https://ntrs.nasa.gov/citations/19700020472 替代；宁缺毋滥保持空。
  // lidinoid DOI 已补（2026-09-15：10.1039/FT9908600769，旧登记过时）。
  // C2 扩展族（含 fcks/fcky/cdd/dprime/dp/dd/dg）同口径：公式对标 MiniSurf
  // （Hsieh & Valdevit 2020, Software Impacts, DOI 10.1016/j.simpa.2020.100026——
  // 该 DOI 归属软件论文本身，附于平台引用而非单曲面）。
  // slotp/fs/qstar/ws（第六批）：公式出自 jwf23/Equation-Based-Lattice-Structure-Dataset
  // （CC BY 4.0，github.com/jwf23/Equation-Based-Lattice-Structure-Dataset）——数据集无单曲面 DOI。
};

function mapType(type: string): string {
  if (type === 'iwp') return 'i-wp';
  if (type === 'frd') return 'f-rd';
  return type;
}

/**
 * BibTeX 自由文本转义：LaTeX 编译 .bbl 时 % 起注释作用（静默吞掉其后内容），
 * & 报 Misplaced alignment tab，_ # 同样需转义。URL 统一用 \url{...} 包裹（需 \usepackage{url}）。
 */
function escapeBibText(s: string): string {
  return s.replace(/%/g, '\\%').replace(/&/g, '\\&').replace(/_/g, '\\_').replace(/#/g, '\\#');
}

/**
 * 生成 BibTeX 引用文本（供论文 supplementary 引用使用）
 * meshHash：基于网格数据的确定性哈希，保证同参数多次导出得到一致 cite key（科研可复现）
 * shareUrl：按当前状态构造的分享链接（state.buildShareURL）——第三方可直达该设计；
 *   缺省回退地址栏（2026-10-24 审查 #8：地址栏可能是裸首页，无法补足修改后的设计）
 */
export function generateBibTeX(state: AppState, metrics: PhysicsMetrics | null, meshHash: string, shareUrl?: string): string {
  const now = new Date().toISOString();
  // 用确定性 meshHash 截断作为 cite key，保证可复现（与 generateJSONSidecar 对齐）
  const hash = meshHash.replace(/[^a-zA-Z0-9]/g, '').substring(0, 8) || 'unnamed';
  const doi = DOI_MAP[mapType(state.type)] || '';
  const doiLine = doi ? `  doi = {https://doi.org/${doi}},\n` : '';
  const url = shareUrl ?? window.location.href;

  // 单胞物理尺寸 mm = 总宽 ÷ 周期数（显式总宽优先；自动 = 1 period = 1 mm）。
  // 此前把周期数直接当 mm 写进标题：显式总宽 10 mm / 4 周期写成 “Cell Size 4 mm”（实为 2.5 mm），
  // 自动模式 3 周期写成 “Cell Size 3 mm”（实为 1 mm）——2026-12-20 尺度一致性批更正，周期数另注。
  const cellMm = (state.specimenSizeMm ?? state.cellSize) / state.cellSize;
  const cellText = Number.isInteger(cellMm) ? String(cellMm) : String(+cellMm.toFixed(3));
  const title = escapeBibText(
    `TPMS ${state.type} Scaffold: Porosity ${state.porosity}% | Cell Size ${cellText} mm (${state.cellSize} periods)`
  );

  // 指标段仅在 metrics 可用时输出，避免 "Sv=undefined" 进入引用
  let metricsLine = '';
  if (metrics) {
    metricsLine =
      ` Sv=${metrics.svRatio.toFixed(3)} mm$^{-1}$, E*/Es=${metrics.gibsonAshbyE.toFixed(4)}, ` +
      `C1=${metrics.C1.toFixed(2)}, K=${(metrics.permeability * 1e6).toFixed(2)} um$^2$. ` +
      `Mean pore: ${metrics.poreStats.meanDiameter.toFixed(3)} mm.`;
  }

  return `@misc{tpms_explorer_${hash},
  title = {${title}},
  author = {TPMS Explorer Platform},
  year = {${new Date().getFullYear()}},
${doiLine}  keywords = {TPMS, ${state.type}, scaffold, porosity, additive manufacturing, bone tissue engineering},
  note = {Generated on ${now}. Structure: ${escapeBibText(state.structureMode)}, Container: ${escapeBibText(state.containerShape)}.${metricsLine} Reproducible via: \\url{${url}}},
  url = {\\url{${url}}}
}`;
}

/**
 * 生成 JSON sidecar（含 mesh hash 校验值）
 * @param build 构建上下文（分辨率与二分 iso）——第三方按参数重建网格时对齐壁厚/顶点密度所需
 * @param shareUrl 按当前状态构造的分享链接（state.buildShareURL）；缺省回退地址栏。
 *   v2.2（2026-10-24 审查 #8）：parameters 补全全部影响几何/构型的配置（endplateMm/isoGrad/
 *   manifold/stress/hierarchical/neural——此前任一模式启用即失配，文件不足以重建设计）；
 *   reproducibility.url 改为分享链接（地址栏在"打开默认页→改设计→导出"时无法补足配置）。
 *   v2.3（2026-10-25 批六 UI 独立尺寸）：parameters 补 specimenSizeMm（null=自动 1 period=1mm；
 *   显式总宽决定全部 mm 口径，导出/指标/检查随行）。
 */
export function generateJSONSidecar(
  state: AppState,
  metrics: PhysicsMetrics | null,
  meshHash: string,
  build?: { resolution: number; isoUsed: number | null },
  shareUrl?: string,
): string {
  return JSON.stringify({
    version: '2.3',
    generatedAt: new Date().toISOString(),
    parameters: {
      type: state.type,
      porosity: state.porosity,
      cellSize: state.cellSize,
      specimenSizeMm: state.specimenSizeMm,
      thickness: state.thickness,
      weights: state.weights,
      structureMode: state.structureMode,
      containerShape: state.containerShape,
      material: state.material,
      gradientDir: state.gradientDir,
      hybrid: state.hybrid,
      customFormula: state.customFormula,
      endplateMm: state.endplateMm,
      isoGrad: state.isoGrad,
      manifold: state.manifold,
      stress: state.stress,
      hierarchical: state.hierarchical,
      neural: state.neural,
    },
    build: {
      resolution: build?.resolution ?? null,
      isoUsed: build?.isoUsed ?? null,
    },
    metrics: metrics ? {
      surfaceArea: metrics.surfaceArea,
      envelopeVolume: metrics.envelopeVolume,
      svRatio: metrics.svRatio,
      gibsonAshbyE: metrics.gibsonAshbyE,
      youngsModulusGPa: metrics.youngsModulusGPa,
      yieldStrengthMPa: metrics.yieldStrengthMPa,
      gibsonAshbySigma: metrics.gibsonAshbySigma,
      C1: metrics.C1,
      permeability_mm2: metrics.permeability,
      permeability_um2: metrics.permeability * 1e6,
      poreMeanDiameter_mm: metrics.poreStats.meanDiameter,
      poreMinDiameter_mm: metrics.poreStats.minDiameter,
      poreMaxDiameter_mm: metrics.poreStats.maxDiameter,
      tortuosity: metrics.poreStats.tortuosity,
    } : null,
    meshHash,
    reproducibility: {
      platform: 'TPMS Explorer v1.3.0',
      url: shareUrl ?? window.location.href,
    },
  }, null, 2);
}
