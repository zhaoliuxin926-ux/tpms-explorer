import type { AppState, PhysicsMetrics, CorrectionRecord, IsoSource } from '../types';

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
 * 【2026-12-20 第三轮 T3】正式快照里的网格来源记录（export-controller.meshProvenanceOf 产出）。
 * JSON 侧车 / BibTeX / 交付包清单 / 配图元数据共用同一份：目标值、网格值、单位、实际 R、iso 及来源、
 * 几何标识（meshHash）、交付门审计与读数有效性。没有完整审计不得显示已通过。
 */
export interface MeshProvenance {
  resolution: number;
  isoUsed: number;
  isoSource: IsoSource;
  correction: CorrectionRecord | null;
  meshClosed: boolean | null;
  meshHash: string;
  mmPerWc: number | null;
  porosityTarget: number;
  porosityMesh: number;
  solidFractionMesh: number | null;
  surfaceAreaMm2: number | null;
  envelopeVolumeMm3: number | null;
  audit: { openEdges: number; nonManifoldEdges: number; degenTris: number };
  auditPassed: boolean;
  escalated: boolean;
  validity: { status: 'accepted' | 'audit-failed'; label: string; note: string };
  units: Readonly<Record<string, string>>;
  /** 外部 STL 容器：原文件不随文件保存，复现须重新上传同一文件（按 fingerprint 核对） */
  container: {
    source: 'external-stl';
    file: string;
    fingerprint: string;
    extentsMm: [number, number, number];
    volumeMm3: number;
  } | null;
}

/** 网格来源一行（BibTeX note / annote 共用） */
function provenanceText(p: MeshProvenance): string {
  const corr = p.isoSource === 'analytic' ? 'analytic' : p.isoSource === 'secant' ? 'analytic + same-R secant step' : 'voxel bisection';
  const audit = p.auditPassed
    ? 'watertight audit passed'
    : `watertight audit FAILED (open edges ${p.audit.openEdges}, non-manifold edges ${p.audit.nonManifoldEdges}, degenerate faces ${p.audit.degenTris})`;
  return `Mesh R${p.resolution}, iso=${p.isoUsed.toFixed(6)} (${corr}), mesh hash=${p.meshHash.slice(0, 16)}, `
    + `closed=${p.meshClosed == null ? 'unknown' : p.meshClosed ? 'yes' : 'no'}, ${audit}. `
    + `Target porosity ${p.porosityTarget.toFixed(4)}, mesh porosity ${p.porosityMesh.toFixed(4)} (dimensionless, 0-1). `
    + (p.auditPassed ? 'Readings validated.' : 'UNVALIDATED: readings are observational only.');
}

/**
 * 生成 BibTeX 引用文本（供论文 supplementary 引用使用）
 * meshHash：基于网格数据的确定性哈希，保证同参数多次导出得到一致 cite key（科研可复现）
 * shareUrl：按当前状态构造的分享链接（state.buildShareURL）——第三方可直达该设计；
 *   缺省回退地址栏（2026-10-24 审查 #8：地址栏可能是裸首页，无法补足修改后的设计）
 * prov：网格来源与读数有效性——平台导出路径必传（读数必须能追溯到同一正式网格）；缺省时不输出网格来源行并注明
 *   未附来源、读数未验收（保持本函数对旧调用方式可用：parity_math 的转义 / URL 用例只传前三项）
 */
export function generateBibTeX(state: AppState, metrics: PhysicsMetrics | null, meshHash: string, shareUrl: string | undefined, prov?: MeshProvenance | null): string {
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

  // 指标段仅在 metrics 可用时输出，避免 "Sv=undefined" 进入引用。
  // 【第三轮 T3】单位随读数列出；交付门审计未通过时指标前冠以 UNVALIDATED（观察值，未验收）
  const units = ` Units: Sv mm^-1, E*/Es dimensionless, K um^2, pore mm.`;
  let metricsLine = '';
  if (metrics) {
    metricsLine =
      (prov?.auditPassed ? '' : prov ? ' UNVALIDATED (observational, mesh failed the watertight audit):' : ' UNVALIDATED (no mesh provenance attached):')
      + ` Sv=${metrics.svRatio.toFixed(3)} mm$^{-1}$, E*/Es=${metrics.gibsonAshbyE.toFixed(4)}, `
      + `C1=${metrics.C1.toFixed(2)}, K=${(metrics.permeability * 1e6).toFixed(2)} um$^2$. `
      + `Mean pore: ${metrics.poreStats.meanDiameter.toFixed(3)} mm.${units}`;
  }
  const provText = prov ? escapeBibText(provenanceText(prov)) : 'No mesh provenance attached to this entry; readings are not validated.';
  const containerText = prov?.container
    ? escapeBibText(` External STL container "${prov.container.file}" (fingerprint ${prov.container.fingerprint}) is not included; re-upload the same file to reproduce.`)
    : '';

  return `@misc{tpms_explorer_${hash},
  title = {${title}},
  author = {TPMS Explorer Platform},
  year = {${new Date().getFullYear()}},
${doiLine}  keywords = {TPMS, ${state.type}, scaffold, porosity, additive manufacturing, bone tissue engineering},
  note = {Generated on ${now}. Structure: ${escapeBibText(state.structureMode)}, Container: ${escapeBibText(state.containerShape)}.${metricsLine} Reproducible via: \\url{${url}}},
  annote = {${provText}${containerText}},
  url = {\\url{${url}}}
}`;
}

/**
 * 生成 JSON sidecar（含 mesh hash 校验值）
 * @param build 构建上下文（分辨率与 iso）——第三方按参数重建网格时对齐壁厚/顶点密度所需
 * @param shareUrl 按当前状态构造的分享链接（state.buildShareURL）；缺省回退地址栏。
 *   v2.2（2026-10-24 审查 #8）：parameters 补全全部影响几何/构型的配置（endplateMm/isoGrad/
 *   manifold/stress/hierarchical/neural——此前任一模式启用即失配，文件不足以重建设计）；
 *   reproducibility.url 改为分享链接（地址栏在"打开默认页→改设计→导出"时无法补足配置）。
 *   v2.3（2026-10-25 批六 UI 独立尺寸）：parameters 补 specimenSizeMm（null=自动 1 period=1mm；
 *   显式总宽决定全部 mm 口径，导出/指标/检查随行）。
 *   v2.4（2026-12-20 第三轮 T3）：读数取自正式快照（与交付包 / BibTeX / 配图同一网格）——新增 mesh（目标值、
 *   网格值、单位、实际 R、iso 及来源、几何标识、审计）与 container；metrics 带 validity，审计未通过时不得当作已验收读数。
 */
export function generateJSONSidecar(
  state: AppState,
  metrics: PhysicsMetrics | null,
  meshHash: string,
  build: { resolution: number; isoUsed: number },
  shareUrl: string | undefined,
  prov: MeshProvenance,
): string {
  return JSON.stringify({
    version: '2.4',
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
      resolution: build.resolution,
      isoUsed: build.isoUsed,
      isoSource: prov.isoSource,
      correction: prov.correction,
      escalated: prov.escalated,
    },
    mesh: {
      resolution: prov.resolution,
      isoUsed: prov.isoUsed,
      isoSource: prov.isoSource,
      correction: prov.correction,
      meshClosed: prov.meshClosed,
      meshHash,
      mmPerWc: prov.mmPerWc,
      porosityTarget: prov.porosityTarget,
      porosityMesh: prov.porosityMesh,
      solidFractionMesh: prov.solidFractionMesh,
      surfaceAreaMm2: prov.surfaceAreaMm2,
      envelopeVolumeMm3: prov.envelopeVolumeMm3,
      audit: prov.audit,
      auditPassed: prov.auditPassed,
      escalated: prov.escalated,
      validity: { status: prov.validity.status, label: prov.validity.label, note: prov.validity.note },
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
      // 读数有效性：accepted = 交付已验收；audit-failed = 网格未通过审计，以上为观察值、未验收
      validity: prov.validity.status,
      validityNote: prov.validity.note,
    } : null,
    units: { ...prov.units },
    container: prov.container,
    meshHash,
    reproducibility: {
      platform: 'TPMS Explorer v1.5.0',
      url: shareUrl ?? window.location.href,
      ...(prov.container ? {
        requiresContainerFile: true,
        note: '外部 STL 容器原文件不在本文件内：分享链接只恢复设计参数，复现几何须重新上传同一容器文件（container.fingerprint 为原文件字节内容指纹）',
      } : {}),
    },
  }, null, 2);
}
