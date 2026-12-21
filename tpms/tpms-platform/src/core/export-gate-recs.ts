import { RES_CAP_HD } from './units';
import matrixJson from './export-gate-matrix.json';

export interface ExportGateFamilySummary {
  passAllK: boolean;
  maxSafeK: number;
  passByK: Record<string, boolean>;
}

export interface ExportGateMatrix {
  generatedAt: string;
  structureMode: string;
  porosities: number[];
  periods: number[];
  resCapHd: number;
  escalatePerPeriod: number;
  fullPassTypes: string[];
  families: Record<string, ExportGateFamilySummary>;
}

const MATRIX: ExportGateMatrix = matrixJson;

export const EXPORT_ESCALATE_PER_PERIOD = MATRIX.escalatePerPeriod;
export const MAX_EXPORT_PERIODS = Math.floor(RES_CAP_HD / EXPORT_ESCALATE_PER_PERIOD);

const PREFERRED_ORDER = [
  'gyroid', 'schwarz', 'neovius', 'iwp', 'diamond',
  'karcher', 'slotp', 'fs', 'ws', 'strutbcc', 'strutoctet',
];

function sortByPreference(types: readonly string[]): string[] {
  const rank = new Map(PREFERRED_ORDER.map((t, i) => [t, i]));
  return [...types].sort((a, b) => {
    const ra = rank.get(a) ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(b) ?? Number.MAX_SAFE_INTEGER;
    return ra !== rb ? ra - rb : a.localeCompare(b);
  });
}

/** 返回与导出拦截推荐同源的实测导出门矩阵（仅读视图）。 */
export function getExportGateMatrix(): ExportGateMatrix {
  return MATRIX;
}

/**
 * 基于实测导出门矩阵（export-gate-matrix.json）与 RES_CAP_HD
 * 程序化生成导出拦截卡片的恢复建议，替代静态硬编码家族与周期上限。
 *
 * 适用范围（2026-12-20）：导出门矩阵只按立方体容器实测。圆柱容器的非流形边来自容器壁与骨架面的折痕
 * （掐捏边：每条边 4 个入射三角，集中在侧壁附近），是否出现取决于等值面与网格的对齐，随分辨率不单调、
 * 不收敛——只有个别参数能通过水密门且无法按矩阵预判，故圆柱不套用矩阵的换族 / 降周期建议。
 */
export function buildExportBlockRecommendations(opts: {
  type: string;
  cellSize: number;
  labelOf?: (type: string) => string;
  /** 容器形状；缺省 = 立方体（矩阵口径）。'cylinder' 返回圆柱容器的专项说明 */
  containerShape?: string;
}): string[] {
  const { type, cellSize, labelOf = (t) => t, containerShape = 'cube' } = opts;
  const { families, fullPassTypes, generatedAt, periods } = MATRIX;

  if (containerShape === 'cylinder') {
    const cyl = families[type];
    const cylPassK = cyl ? periods.filter((k) => cyl.passByK[String(k)] === true) : [];
    const cubeStatus = !cyl ? '无实测记录'
      : cyl.passAllK ? '全周期可产'
        : cylPassK.length ? `k=${cylPassK.join(',')} 可产` : '全部周期未通过';
    return [
      '圆柱容器：非流形边来自容器壁与骨架面的折痕（掐捏边），是否出现取决于等值面与网格的对齐，随分辨率不单调、不收敛——换族、降周期、提高分辨率都不保证通过',
      `导出门矩阵（${generatedAt}）只按立方体容器实测，不适用于圆柱容器；${labelOf(type)} 在立方体容器下${cubeStatus}`,
      '圆柱容器只有个别参数能通过水密门（实测 Gyroid 仅 k=2 的个别孔隙率可导出）；需要稳定可交付的网格时请把容器改为立方体后导出（口径随之改变：包络为 L³，而非圆柱的 πL³/4）',
    ];
  }

  const kKey = String(cellSize);
  const sameKCandidates = sortByPreference(
    Object.keys(families).filter((t) => t !== type && families[t]?.passByK[kKey] === true),
  );
  const fullPassCandidates = sortByPreference(fullPassTypes.filter((t) => t !== type));
  const pool = sameKCandidates.length > 0 ? sameKCandidates : fullPassCandidates;
  const previewNames = pool.slice(0, 3).map(labelOf).join(' / ');
  const scopeTag = sameKCandidates.length > 0
    ? `k=${cellSize} 可产共 ${pool.length} 族；全 k 可产共 ${fullPassTypes.length} 族`
    : `全 k(1..5) 可产共 ${fullPassTypes.length} 族`;
  const recFamily = previewNames
    ? `换族：${previewNames}${pool.length > 3 ? ' 等' : ''}（${generatedAt} 导出门矩阵实测，${scopeTag}）`
    : `换用全 k(1..5) 可产族（${generatedAt} 导出门矩阵实测共 ${fullPassTypes.length} 族）`;

  const entry = families[type];
  const passingBelow = entry
    ? periods.filter((k) => k < cellSize && entry.passByK[String(k)] === true)
    : [];
  const capFormula = `${RES_CAP_HD} 导出帽 ÷ ${EXPORT_ESCALATE_PER_PERIOD} 格/周期升档常数`;
  let recPeriod: string;
  if (entry && passingBelow.length > 0) {
    const highestSafe = passingBelow[passingBelow.length - 1];
    recPeriod = `降周期至 ${highestSafe}（${labelOf(type)} 实测 k=${passingBelow.join(',')} 可产；导出升档门限 ≤${MAX_EXPORT_PERIODS} = ${capFormula}）后重试`;
  } else if (entry && cellSize > 1) {
    recPeriod = `${labelOf(type)} 在实测较低周期均未全孔隙通过（导出升档门限 ≤${MAX_EXPORT_PERIODS} = ${capFormula}），建议优先换族或改走 CLI`;
  } else {
    recPeriod = `降周期至 ≤${MAX_EXPORT_PERIODS}（=${capFormula}）后重试`;
  }

  return [
    recFamily,
    recPeriod,
    '经 CLI mesh --resolution 96+ 导出（绕开浏览器内存档上限）',
    ...(type === 'custom' ? ['自定义公式可降低频率'] : []),
  ];
}
