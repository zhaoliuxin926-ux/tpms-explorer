import type { AppState } from '../types';

export const MAX_COMPARE_SLOTS = 4;

export interface ComparisonMetrics {
  youngsModulusGPa: number;
  yieldStrengthMPa: number;
  permeabilityM2: number;
  svRatio: number;
  porosity: number;
}

export interface ComparisonSlot {
  id: string;
  name: string;
  state: AppState;
  materialLabel: string;
  thumbnail: string | null;
  metrics: ComparisonMetrics;
  calibrationLabel: string;
  benchmarkLabel: string | null;
}

export interface ComparisonRow {
  key: string;
  label: string;
  unit?: string;
  values: string[];
  raw: (number | null)[];
  best: number[];
}

export const RADAR_AXES = [
  { key: 'youngsModulusGPa', label: 'E* 模量', unit: 'GPa' },
  { key: 'yieldStrengthMPa', label: 'Rp0.2 屈服', unit: 'MPa' },
  { key: 'permeabilityM2', label: 'κ 渗透率', unit: 'm²' },
  { key: 'svRatio', label: 'Sv 比表面积', unit: 'mm⁻¹' },
  { key: 'porosity', label: '孔隙率', unit: '%' },
] as const satisfies readonly { key: keyof ComparisonMetrics; label: string; unit: string }[];

export function physicalDimensions(
  state: Pick<AppState, 'cellSize' | 'specimenSizeMm'>,
): { totalWidthMm: number; cellSizeMm: number } {
  const totalWidthMm = state.specimenSizeMm ?? state.cellSize;
  return { totalWidthMm, cellSizeMm: totalWidthMm / state.cellSize };
}

export function normalizeRadarValues(slots: readonly ComparisonSlot[]): number[][] {
  const maxima = RADAR_AXES.map((axis) => Math.max(0, ...slots.map((slot) => slot.metrics[axis.key])));
  return slots.map((slot) => RADAR_AXES.map((axis, index) => {
    const max = maxima[index];
    return max > 0 ? Math.min(1, Math.max(0, slot.metrics[axis.key]) / max) : 0;
  }));
}

export function radarPoints(
  values: readonly number[],
  cx: number,
  cy: number,
  radius: number,
): { x: number; y: number }[] {
  return RADAR_AXES.map((_, index) => {
    const angle = -Math.PI / 2 + index * Math.PI * 2 / RADAR_AXES.length;
    const r = radius * Math.max(0, Math.min(1, values[index] ?? 0));
    return { x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) };
  });
}

function decimal(value: number, digits: number): string {
  return value.toFixed(digits).replace(/\.?0+$/, '');
}

function bestIndices(raw: readonly (number | null)[], comparable: boolean): number[] {
  if (!comparable) return [];
  const values = raw.filter((value): value is number => value !== null && Number.isFinite(value));
  if (!values.length) return [];
  const best = Math.max(...values);
  const tolerance = 1e-12 * Math.max(1, Math.abs(best));
  return raw.flatMap((value, index) => value !== null && Math.abs(value - best) <= tolerance ? [index] : []);
}

function row(
  key: string,
  label: string,
  values: string[],
  raw: (number | null)[],
  comparable = false,
  unit?: string,
): ComparisonRow {
  return { key, label, unit, values, raw, best: bestIndices(raw, comparable) };
}

export function buildComparisonRows(slots: readonly ComparisonSlot[]): ComparisonRow[] {
  const dimensions = slots.map((slot) => physicalDimensions(slot.state));
  return [
    row('family', '曲面族', slots.map((slot) => slot.state.type), slots.map(() => null)),
    row(
      'porosity',
      '孔隙率',
      slots.map((slot) => decimal(slot.metrics.porosity, 2)),
      slots.map((slot) => slot.metrics.porosity),
      true,
      '%',
    ),
    row('periods', '周期数 k', slots.map((slot) => decimal(slot.state.cellSize, 2)), slots.map((slot) => slot.state.cellSize)),
    row(
      'totalWidth',
      '试样总宽',
      dimensions.map((value) => decimal(value.totalWidthMm, 2)),
      dimensions.map((value) => value.totalWidthMm),
      false,
      'mm',
    ),
    row(
      'cellSize',
      '物理单胞尺寸',
      dimensions.map((value) => decimal(value.cellSizeMm, 3)),
      dimensions.map((value) => value.cellSizeMm),
      false,
      'mm',
    ),
    row('material', '材料', slots.map((slot) => slot.materialLabel), slots.map(() => null)),
    row(
      'youngsModulusGPa',
      'E* 等效模量',
      slots.map((slot) => decimal(slot.metrics.youngsModulusGPa, 5)),
      slots.map((slot) => slot.metrics.youngsModulusGPa),
      true,
      'GPa',
    ),
    row(
      'yieldStrengthMPa',
      'Rp0.2 屈服强度',
      slots.map((slot) => decimal(slot.metrics.yieldStrengthMPa, 5)),
      slots.map((slot) => slot.metrics.yieldStrengthMPa),
      true,
      'MPa',
    ),
    row(
      'permeabilityM2',
      'κ 渗透率',
      slots.map((slot) => decimal(slot.metrics.permeabilityM2 * 1e9, 5)),
      slots.map((slot) => slot.metrics.permeabilityM2 * 1e9),
      true,
      '×10⁻⁹ m²',
    ),
    row(
      'svRatio',
      'Sv 比表面积',
      slots.map((slot) => decimal(slot.metrics.svRatio, 5)),
      slots.map((slot) => slot.metrics.svRatio),
      true,
      'mm⁻¹',
    ),
    row('calibration', '标定口径', slots.map((slot) => slot.calibrationLabel), slots.map(() => null)),
  ];
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export function comparisonToCSV(slots: readonly ComparisonSlot[]): string {
  const lines = [
    ['参数 / 指标', ...slots.map((slot) => slot.name)],
    ...buildComparisonRows(slots).map((item) => [
      item.unit ? `${item.label} (${item.unit})` : item.label,
      ...item.values,
    ]),
  ];
  return lines.map((line) => line.map(csvCell).join(',')).join('\r\n');
}

function markdownCell(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r?\n/g, '<br>');
}

export function comparisonToMarkdown(slots: readonly ComparisonSlot[]): string {
  const lines = [
    ['参数 / 指标', ...slots.map((slot) => slot.name)],
    ['---', ...slots.map(() => '---')],
    ...buildComparisonRows(slots).map((item) => [
      item.unit ? `${item.label} (${item.unit})` : item.label,
      ...item.values,
    ]),
  ];
  return lines.map((line) => `| ${line.map(markdownCell).join(' | ')} |`).join('\n');
}
