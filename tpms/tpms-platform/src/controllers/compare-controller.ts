import { getState } from '../state';
import { DEFAULT_STATE, type AppState, type TpmType } from '../types';
import { getDefaultWeights } from '../core/tpms-functions';
import { matchExplNeighborhood } from '../core/calibrated-benchmarks';
import { computePhysicsMetrics } from '../physics/gibson-ashby';
import { forwardModel } from '../physics/inverse-design';
import { downloadBlob, downloadText } from '../export/download';
import { flashToast } from '../ui/toast';
import { LABEL, MATERIAL_LABEL } from '../ui-helpers';
import {
  buildComparisonRows,
  comparisonToCSV,
  comparisonToMarkdown,
  MAX_COMPARE_SLOTS,
  normalizeRadarValues,
  physicalDimensions,
  RADAR_AXES,
  radarPoints,
  type ComparisonMetrics,
  type ComparisonSlot,
} from './compare-core';
import './compare-controller.css';

export interface CompareLabDeps {
  /** 回填完整快照并等待主视口几何重建完成。 */
  applyState(state: AppState): Promise<boolean>;
  /** 异步抓取主视口缩略图，返回缩放后的 PNG data URL。 */
  captureThumbnail(): Promise<string> | string;
}

const SLOT_COLORS = ['#2563eb', '#d97706', '#059669', '#dc2626'] as const;
const SVG_NS = 'http://www.w3.org/2000/svg';
let slots: ComparisonSlot[] = [];
let deps: CompareLabDeps | null = null;
let overlay: HTMLElement | null = null;
let idCounter = 0;
let restoring = false;
let capturing = false;
let previousFocus: HTMLElement | null = null;

function html<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS(SVG_NS, tag);
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function familyName(type: TpmType): string {
  return LABEL[type] ?? type;
}

function snapshot(state: Readonly<AppState>): AppState {
  return structuredClone(state) as AppState;
}

function createMetrics(state: AppState): {
  metrics: ComparisonMetrics;
  calibrationLabel: string;
  benchmarkLabel: string | null;
} {
  const { cellSizeMm } = physicalDimensions(state);
  const forward = forwardModel(state.type, state.porosity / 100, cellSizeMm, 1);
  // surfaceArea=envelopeVolume 比值构造出与 forwardModel 相同的 bulk Sv；
  // E*/Rp0.2 仍由现有 Gibson–Ashby 主口径计算，不改写核心数学。
  const physics = computePhysicsMetrics(
    state.type,
    state.porosity,
    forward.svRatio,
    1,
    state.material,
    state.structureMode,
  );
  const neighborhood = matchExplNeighborhood(state.type, state.porosity / 100, state.cellSize);
  const inBand = neighborhood?.inBand === true;
  const calibrationLabel = inBand
    ? `T4 EXPL 标定邻域 · p${Math.round(neighborhood.nearest.porosity * 100)}`
    : state.type === 'gyroid'
      ? 'T4 标定带外 · 解析外推'
      : '解析代理 · 无 T4 实测锚';
  const benchmarkLabel = inBand
    ? `${familyName(state.type)}：T4 p${Math.round(neighborhood.nearest.porosity * 100)} 对照 E*=${neighborhood.nearest.E_MPa.toFixed(1)} MPa，Rp0.2=${neighborhood.nearest.rp02_MPa.toFixed(3)} MPa（EXPL 基体口径；仅作标定参照，不替代本表预测）。`
    : null;
  return {
    metrics: {
      youngsModulusGPa: physics.youngsModulusGPa,
      yieldStrengthMPa: physics.yieldStrengthMPa,
      permeabilityM2: forward.kappaM2,
      svRatio: forward.svRatio,
      porosity: forward.porosity * 100,
    },
    calibrationLabel,
    benchmarkLabel,
  };
}

function createSlot(state: AppState, thumbnail: string | null): ComparisonSlot {
  const evaluated = createMetrics(state);
  const family = familyName(state.type);
  return {
    id: `compare-${Date.now().toString(36)}-${++idCounter}`,
    name: `${family} · P${Number(state.porosity.toFixed(2))}`,
    state,
    materialLabel: MATERIAL_LABEL[state.material] ?? state.material,
    thumbnail,
    ...evaluated,
  };
}

function classicState(type: TpmType): AppState {
  const state = snapshot(DEFAULT_STATE);
  state.type = type;
  state.weights = getDefaultWeights(type);
  state.porosity = 60;
  state.material = 'tc4';
  return state;
}

function renderCards(): void {
  const container = byId('compare-lab-cards');
  const empty = byId('compare-lab-empty');
  if (!container || !empty) return;
  container.replaceChildren();
  empty.hidden = slots.length > 0;
  container.hidden = slots.length === 0;

  slots.forEach((slot, index) => {
    const card = html('article', 'compare-lab-config-card');
    card.style.setProperty('--compare-slot-color', SLOT_COLORS[index]);
    const colorBar = html('span', 'compare-lab-card-color');
    colorBar.setAttribute('aria-hidden', 'true');
    card.appendChild(colorBar);

    const preview = html('div', 'compare-lab-preview');
    if (slot.thumbnail) {
      const image = html('img', 'compare-lab-thumb');
      image.src = slot.thumbnail;
      image.alt = `${slot.name} 的 3D 视口缩略图`;
      image.draggable = false;
      preview.appendChild(image);
    } else {
      const placeholder = html('div', 'compare-lab-thumb-placeholder');
      placeholder.append(
        html('strong', '', familyName(slot.state.type)),
        html('span', '', '参数预置 · 尚未抓图'),
        html('small', '', '点击“回填到 3D 视口”后自动更新'),
      );
      preview.appendChild(placeholder);
    }
    card.appendChild(preview);

    const titleRow = html('div', 'compare-lab-card-title');
    titleRow.append(
      html('span', 'compare-lab-slot-index', `0${index + 1}`),
      html('h3', '', slot.name),
    );
    const dimensions = physicalDimensions(slot.state);
    const detail = `${slot.metrics.porosity.toFixed(1)}% 孔隙 · k=${slot.state.cellSize} · ${dimensions.totalWidthMm.toFixed(2)} mm`;
    card.append(
      titleRow,
      html('p', 'compare-lab-card-detail', detail),
      html('p', 'compare-lab-card-material', slot.materialLabel),
      html('span', `compare-lab-cal-badge${slot.benchmarkLabel ? ' in-band' : ''}`, slot.calibrationLabel),
    );

    const actions = html('div', 'compare-lab-card-actions');
    const restore = html('button', 'compare-lab-btn primary', '回填到 3D 视口');
    restore.type = 'button';
    restore.disabled = restoring || capturing;
    restore.addEventListener('click', () => { void restoreSlot(slot.id); });
    const remove = html('button', 'compare-lab-btn danger', '删除');
    remove.type = 'button';
    remove.setAttribute('aria-label', `删除 ${slot.name}`);
    remove.addEventListener('click', () => {
      slots = slots.filter((item) => item.id !== slot.id);
      renderAll();
      flashToast(`已删除 ${slot.name}`);
    });
    actions.append(restore, remove);
    card.appendChild(actions);
    container.appendChild(card);
  });
}

function polygonPoints(points: readonly { x: number; y: number }[]): string {
  return points.map((point) => `${point.x.toFixed(3)},${point.y.toFixed(3)}`).join(' ');
}

function renderRadar(): void {
  const container = byId('compare-lab-radar');
  if (!container) return;
  const chart = svg('svg');
  chart.setAttribute('viewBox', '0 0 620 420');
  chart.setAttribute('role', 'img');
  chart.setAttribute('aria-label', 'E 模量、屈服强度、渗透率、比表面积与孔隙率的五维归一化雷达图');
  const cx = 310;
  const cy = 180;
  const radius = 120;

  for (const level of [0.25, 0.5, 0.75, 1]) {
    const ring = svg('polygon');
    ring.setAttribute('points', polygonPoints(radarPoints([level, level, level, level, level], cx, cy, radius)));
    ring.setAttribute('class', 'compare-lab-radar-ring');
    chart.appendChild(ring);
  }
  const outer = radarPoints([1, 1, 1, 1, 1], cx, cy, radius);
  outer.forEach((point, index) => {
    const axis = svg('line');
    axis.setAttribute('x1', String(cx));
    axis.setAttribute('y1', String(cy));
    axis.setAttribute('x2', String(point.x));
    axis.setAttribute('y2', String(point.y));
    axis.setAttribute('class', 'compare-lab-radar-axis');
    chart.appendChild(axis);

    const labelPoint = radarPoints([1, 1, 1, 1, 1], cx, cy, radius + 43)[index];
    const label = svg('text');
    label.setAttribute('x', String(labelPoint.x));
    label.setAttribute('y', String(labelPoint.y));
    label.setAttribute('text-anchor', Math.abs(labelPoint.x - cx) < 1 ? 'middle' : labelPoint.x > cx ? 'start' : 'end');
    label.setAttribute('dominant-baseline', 'middle');
    label.setAttribute('class', 'compare-lab-radar-label');
    label.textContent = `${RADAR_AXES[index].label} · ${RADAR_AXES[index].unit}`;
    chart.appendChild(label);
  });

  const normalized = normalizeRadarValues(slots);
  normalized.forEach((values, index) => {
    const polygon = svg('polygon');
    polygon.setAttribute('points', polygonPoints(radarPoints(values, cx, cy, radius)));
    polygon.setAttribute('fill', SLOT_COLORS[index]);
    polygon.setAttribute('fill-opacity', '0.13');
    polygon.setAttribute('stroke', SLOT_COLORS[index]);
    polygon.setAttribute('stroke-width', '2.5');
    polygon.setAttribute('stroke-linejoin', 'round');
    chart.appendChild(polygon);
    for (const point of radarPoints(values, cx, cy, radius)) {
      const dot = svg('circle');
      dot.setAttribute('cx', String(point.x));
      dot.setAttribute('cy', String(point.y));
      dot.setAttribute('r', '3.2');
      dot.setAttribute('fill', SLOT_COLORS[index]);
      dot.setAttribute('stroke', 'var(--panel-solid)');
      dot.setAttribute('stroke-width', '1.5');
      chart.appendChild(dot);
    }
  });

  slots.forEach((slot, index) => {
    const x = index % 2 === 0 ? 90 : 355;
    const y = index < 2 ? 374 : 402;
    const line = svg('line');
    line.setAttribute('x1', String(x));
    line.setAttribute('y1', String(y));
    line.setAttribute('x2', String(x + 25));
    line.setAttribute('y2', String(y));
    line.setAttribute('stroke', SLOT_COLORS[index]);
    line.setAttribute('stroke-width', '4');
    chart.appendChild(line);
    const text = svg('text');
    text.setAttribute('x', String(x + 34));
    text.setAttribute('y', String(y + 1));
    text.setAttribute('dominant-baseline', 'middle');
    text.setAttribute('class', 'compare-lab-radar-legend');
    text.textContent = slot.name;
    chart.appendChild(text);
  });

  container.replaceChildren(chart);
  if (!slots.length) container.appendChild(html('p', 'compare-lab-chart-empty', '加入构型后，将在此叠加显示归一化性能轮廓。'));
}

function renderTable(): void {
  const head = byId<HTMLTableSectionElement>('compare-lab-table-head');
  const body = byId<HTMLTableSectionElement>('compare-lab-table-body');
  if (!head || !body) return;
  const headerRow = html('tr');
  const corner = html('th', 'compare-lab-row-label', '参数 / 指标');
  corner.scope = 'col';
  headerRow.appendChild(corner);
  slots.forEach((slot, index) => {
    const th = html('th');
    th.scope = 'col';
    const marker = html('span', 'compare-lab-table-marker');
    marker.style.backgroundColor = SLOT_COLORS[index];
    th.append(marker, html('span', '', slot.name));
    headerRow.appendChild(th);
  });
  head.replaceChildren(headerRow);
  body.replaceChildren();

  if (!slots.length) {
    const tr = html('tr');
    const td = html('td', 'compare-lab-table-empty', '暂无数据。请加入当前构型或加载经典 3 族对照。');
    td.colSpan = 1;
    tr.appendChild(td);
    body.appendChild(tr);
    return;
  }

  for (const item of buildComparisonRows(slots)) {
    const tr = html('tr');
    const th = html('th', 'compare-lab-row-label');
    th.scope = 'row';
    th.appendChild(html('span', '', item.label));
    if (item.unit) th.appendChild(html('small', '', item.unit));
    tr.appendChild(th);
    item.values.forEach((value, index) => {
      const best = item.best.includes(index);
      const td = html('td', best ? 'compare-lab-best' : '');
      td.appendChild(html('span', 'compare-lab-cell-value', value));
      if (best) td.appendChild(html('small', 'compare-lab-best-label', '本行最优'));
      tr.appendChild(td);
    });
    body.appendChild(tr);
  }
}

function renderNotes(): void {
  const notes = byId('compare-lab-notes');
  if (!notes) return;
  notes.replaceChildren(
    html('p', '', '模型口径：E* / Rp0.2 来自 computePhysicsMetrics（Gibson–Ashby）；κ / Sv 来自 forwardModel（Kozeny–Carman 与物理单胞尺寸）。复杂混合、梯度场在此按等效均匀代理解读。'),
    html('p', '', '归一化：每个雷达轴除以本组最大值，外环代表本组该指标最大值。表格“本行最优”指数值最大；实际选材仍需结合工况与 FEA / CFD 验证。'),
  );
  for (const slot of slots) {
    if (slot.benchmarkLabel) notes.appendChild(html('p', 'compare-lab-benchmark-note', slot.benchmarkLabel));
  }
}

function renderAll(): void {
  const count = byId('compare-lab-count');
  if (count) count.textContent = `${slots.length} / ${MAX_COMPARE_SLOTS} 槽`;
  const add = byId<HTMLButtonElement>('compare-lab-add');
  if (add) add.disabled = slots.length >= MAX_COMPARE_SLOTS || restoring || capturing;
  const classic = byId<HTMLButtonElement>('compare-lab-classic');
  if (classic) classic.disabled = slots.length > 0 || restoring || capturing;
  for (const id of ['compare-lab-export-png', 'compare-lab-export-csv', 'compare-lab-copy-md', 'compare-lab-clear']) {
    const button = byId<HTMLButtonElement>(id);
    if (button) button.disabled = slots.length === 0 || restoring || capturing;
  }
  renderCards();
  renderRadar();
  renderTable();
  renderNotes();
}

export async function resolveThumbnailDataUrl(
  capture: () => Promise<string> | string,
): Promise<string | null> {
  try {
    const dataUrl = await capture();
    return typeof dataUrl === 'string' && dataUrl.length > 0 ? dataUrl : null;
  } catch {
    return null;
  }
}

async function captureCurrent(): Promise<string | null> {
  if (!deps) return null;
  const capture = deps.captureThumbnail;
  return resolveThumbnailDataUrl(() => capture());
}

async function addCurrent(): Promise<void> {
  if (!deps || restoring || capturing) return;
  if (slots.length >= MAX_COMPARE_SLOTS) {
    flashToast('对比台最多容纳 4 个构型');
    return;
  }
  capturing = true;
  renderAll();
  try {
    const stateSnapshot = snapshot(getState());
    const thumbnail = await captureCurrent();
    if (slots.length >= MAX_COMPARE_SLOTS) {
      flashToast('对比台最多容纳 4 个构型');
      return;
    }
    slots.push(createSlot(stateSnapshot, thumbnail));
    flashToast(thumbnail ? '已抓取当前视口并加入对比' : '已加入参数；当前视口缩略图不可用');
  } finally {
    capturing = false;
    renderAll();
  }
}

function loadClassic(): void {
  if (slots.length) {
    flashToast('经典对照仅填入空工作台；请先清空现有构型');
    return;
  }
  slots = (['gyroid', 'diamond', 'strutoctet'] as TpmType[]).map((type) => createSlot(classicState(type), null));
  renderAll();
  flashToast('已载入 Gyroid / Diamond / Octet · P60；点击卡片回填后自动抓图');
}

function closeLab(): void {
  if (!overlay) return;
  overlay.classList.remove('show');
  overlay.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('compare-lab-open');
  previousFocus?.focus();
}

async function restoreSlot(id: string): Promise<void> {
  const slot = slots.find((item) => item.id === id);
  if (!slot || !deps || restoring || capturing) return;
  restoring = true;
  renderAll();
  closeLab();
  flashToast(`正在回填 ${slot.name} 并重建主视口…`);
  try {
    const completed = await deps.applyState(snapshot(slot.state));
    if (!completed) {
      flashToast('参数已回填，但重建等待超时；请稍后重新加入当前构型抓图');
      return;
    }
    const thumbnail = await captureCurrent();
    if (thumbnail) slot.thumbnail = thumbnail;
    flashToast(thumbnail ? `${slot.name} 已回填，缩略图已更新` : `${slot.name} 已回填，缩略图抓取不可用`);
  } catch (error) {
    flashToast(`回填失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    restoring = false;
    renderAll();
  }
}

function tracePolygon(context: CanvasRenderingContext2D, points: readonly { x: number; y: number }[]): void {
  context.beginPath();
  points.forEach((point, index) => {
    if (index === 0) context.moveTo(point.x, point.y);
    else context.lineTo(point.x, point.y);
  });
  context.closePath();
}

function drawCanvasRadar(context: CanvasRenderingContext2D): void {
  const cx = 385;
  const cy = 475;
  const radius = 245;
  context.lineWidth = 1.2;
  for (const level of [0.25, 0.5, 0.75, 1]) {
    tracePolygon(context, radarPoints([level, level, level, level, level], cx, cy, radius));
    context.strokeStyle = level === 1 ? '#94a3b8' : '#d5dce6';
    context.stroke();
  }
  const outer = radarPoints([1, 1, 1, 1, 1], cx, cy, radius);
  context.strokeStyle = '#cbd5e1';
  outer.forEach((point) => {
    context.beginPath();
    context.moveTo(cx, cy);
    context.lineTo(point.x, point.y);
    context.stroke();
  });

  context.font = '600 19px "Microsoft YaHei", "PingFang SC", sans-serif';
  context.fillStyle = '#334155';
  const labelPoints = radarPoints([1, 1, 1, 1, 1], cx, cy, radius + 58);
  RADAR_AXES.forEach((axis, index) => {
    const point = labelPoints[index];
    context.textAlign = Math.abs(point.x - cx) < 1 ? 'center' : point.x > cx ? 'left' : 'right';
    context.textBaseline = 'middle';
    context.fillText(`${axis.label} (${axis.unit})`, point.x, point.y);
  });

  normalizeRadarValues(slots).forEach((values, index) => {
    const points = radarPoints(values, cx, cy, radius);
    tracePolygon(context, points);
    context.fillStyle = `${SLOT_COLORS[index]}20`;
    context.strokeStyle = SLOT_COLORS[index];
    context.lineWidth = 3;
    context.fill();
    context.stroke();
    context.fillStyle = SLOT_COLORS[index];
    for (const point of points) {
      context.beginPath();
      context.arc(point.x, point.y, 4, 0, Math.PI * 2);
      context.fill();
    }
  });

  context.font = '500 18px "Microsoft YaHei", "PingFang SC", sans-serif';
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  slots.forEach((slot, index) => {
    const x = index % 2 === 0 ? 120 : 400;
    const y = index < 2 ? 855 : 890;
    context.strokeStyle = SLOT_COLORS[index];
    context.lineWidth = 5;
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + 35, y);
    context.stroke();
    context.fillStyle = '#334155';
    context.fillText(slot.name, x + 48, y, 220);
  });
}

function drawCanvasTable(context: CanvasRenderingContext2D): void {
  const rows = buildComparisonRows(slots);
  const x = 800;
  const y = 165;
  const width = 940;
  const labelWidth = 245;
  const valueWidth = (width - labelWidth) / slots.length;
  const headerHeight = 64;
  const rowHeight = 60;
  context.textBaseline = 'middle';

  context.fillStyle = '#eaf0f7';
  context.fillRect(x, y, width, headerHeight);
  context.fillStyle = '#334155';
  context.font = '700 18px "Microsoft YaHei", "PingFang SC", sans-serif';
  context.textAlign = 'left';
  context.fillText('参数 / 指标', x + 14, y + headerHeight / 2);
  slots.forEach((slot, index) => {
    const cellX = x + labelWidth + index * valueWidth;
    context.fillStyle = SLOT_COLORS[index];
    context.fillRect(cellX, y, valueWidth, 5);
    context.fillStyle = '#1e293b';
    context.font = '700 17px "Microsoft YaHei", "PingFang SC", sans-serif';
    context.fillText(slot.name, cellX + 10, y + 36, valueWidth - 20);
  });

  rows.forEach((item, rowIndex) => {
    const rowY = y + headerHeight + rowIndex * rowHeight;
    context.fillStyle = rowIndex % 2 === 0 ? '#ffffff' : '#f8fafc';
    context.fillRect(x, rowY, width, rowHeight);
    context.fillStyle = '#334155';
    context.font = '600 16px "Microsoft YaHei", "PingFang SC", sans-serif';
    context.fillText(item.label, x + 14, rowY + 22, labelWidth - 24);
    if (item.unit) {
      context.fillStyle = '#64748b';
      context.font = '13px "Microsoft YaHei", "PingFang SC", sans-serif';
      context.fillText(item.unit, x + 14, rowY + 43, labelWidth - 24);
    }
    item.values.forEach((value, index) => {
      const cellX = x + labelWidth + index * valueWidth;
      const best = item.best.includes(index);
      if (best) {
        context.fillStyle = '#eaf8f0';
        context.fillRect(cellX, rowY, valueWidth, rowHeight);
      }
      context.fillStyle = best ? '#047857' : '#1e293b';
      context.font = `${best ? '700' : '500'} 16px "Microsoft YaHei", "PingFang SC", sans-serif`;
      context.fillText(value, cellX + 10, rowY + (best ? 21 : 30), valueWidth - 20);
      if (best) {
        context.fillStyle = '#059669';
        context.font = '11px "Microsoft YaHei", "PingFang SC", sans-serif';
        context.fillText('本行最优', cellX + 10, rowY + 43);
      }
    });
  });

  const totalHeight = headerHeight + rows.length * rowHeight;
  context.strokeStyle = '#dbe3ec';
  context.lineWidth = 1;
  for (let rowIndex = 0; rowIndex <= rows.length + 1; rowIndex++) {
    const lineY = y + (rowIndex === 0 ? 0 : headerHeight + (rowIndex - 1) * rowHeight);
    context.beginPath();
    context.moveTo(x, lineY);
    context.lineTo(x + width, lineY);
    context.stroke();
  }
  const columns = 1 + slots.length;
  for (let column = 0; column <= columns; column++) {
    const lineX = column === 0 ? x : column === 1 ? x + labelWidth : x + labelWidth + (column - 1) * valueWidth;
    context.beginPath();
    context.moveTo(lineX, y);
    context.lineTo(lineX, y + totalHeight);
    context.stroke();
  }
}

async function exportPNG(): Promise<void> {
  if (!slots.length) return;
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = 1800 * scale;
  canvas.height = 1080 * scale;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D 不可用');
  context.scale(scale, scale);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 1800, 1080);
  context.fillStyle = '#0f172a';
  context.font = '700 34px "Microsoft YaHei", "PingFang SC", sans-serif';
  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  context.fillText('TPMS 多构型性能对比', 60, 62);
  context.fillStyle = '#64748b';
  context.font = '16px "Microsoft YaHei", "PingFang SC", sans-serif';
  context.fillText(`Comparison Lab · ${new Date().toLocaleDateString('zh-CN')} · 解析代理与标定参照统一汇总`, 60, 94);
  context.strokeStyle = '#0e7490';
  context.lineWidth = 3;
  context.beginPath();
  context.moveTo(60, 116);
  context.lineTo(1740, 116);
  context.stroke();
  context.fillStyle = '#1e293b';
  context.font = '700 22px "Microsoft YaHei", "PingFang SC", sans-serif';
  context.fillText('五维归一化雷达图', 70, 155);
  context.fillText('结构化参数与性能表', 800, 145);
  drawCanvasRadar(context);
  drawCanvasTable(context);
  context.fillStyle = '#64748b';
  context.font = '14px "Microsoft YaHei", "PingFang SC", sans-serif';
  context.textAlign = 'left';
  context.fillText('注：雷达各轴按本组最大值归一化；绿色底纹为本行数值最大。E*/Rp0.2=Gibson–Ashby，κ/Sv=forwardModel；结果不替代 FEA/CFD。', 60, 1022, 1680);
  const calibrated = slots.filter((slot) => slot.benchmarkLabel).map((slot) => slot.benchmarkLabel).join(' ');
  if (calibrated) context.fillText(calibrated, 60, 1050, 1680);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => value ? resolve(value) : reject(new Error('PNG 编码失败')), 'image/png');
  });
  downloadBlob(blob, `tpms-comparison-${new Date().toISOString().slice(0, 10)}.png`);
  flashToast('论文级白底对比 PNG 已导出');
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch { /* 权限受限时走浏览器兼容复制路径 */ }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) throw new Error('浏览器未允许剪贴板写入');
}

function ensureOverlay(): HTMLElement {
  if (overlay) return overlay;
  const root = html('div', 'compare-lab-overlay');
  root.id = 'compare-lab-overlay';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'compare-lab-title');
  root.setAttribute('aria-hidden', 'true');
  // 仅静态模板使用 innerHTML；所有构型、材料、标定与导出数据均经 textContent/DOM 属性写入。
  root.innerHTML = `
    <section class="compare-lab-drawer">
      <header class="compare-lab-header">
        <div>
          <p class="compare-lab-eyebrow">COMPARISON LAB · MULTI-CONFIGURATION</p>
          <h2 id="compare-lab-title">多构型同屏对比工作台</h2>
          <p>将曲面族、物理尺寸、材料与五维性能放在同一研究视图中。</p>
        </div>
        <button type="button" id="compare-lab-close" class="compare-lab-close" aria-label="关闭多构型对比工作台">×</button>
      </header>
      <div class="compare-lab-toolbar" role="toolbar" aria-label="对比工作台操作">
        <button type="button" id="compare-lab-add" class="compare-lab-btn primary">＋ 将当前构型加入对比</button>
        <button type="button" id="compare-lab-classic" class="compare-lab-btn">一键加载经典 3 族对照</button>
        <span class="compare-lab-toolbar-spacer"></span>
        <button type="button" id="compare-lab-export-png" class="compare-lab-btn">导出白底 PNG</button>
        <button type="button" id="compare-lab-export-csv" class="compare-lab-btn">导出 CSV</button>
        <button type="button" id="compare-lab-copy-md" class="compare-lab-btn">复制 Markdown</button>
        <button type="button" id="compare-lab-clear" class="compare-lab-btn danger">清空全部</button>
      </div>
      <div class="compare-lab-status">
        <strong id="compare-lab-count">0 / 4 槽</strong>
        <span>同屏上限 4 组 · 点击卡片回填会关闭抽屉，待重建完成后自动抓取对应视口。</span>
      </div>
      <div class="compare-lab-content">
        <section class="compare-lab-section">
          <div class="compare-lab-section-heading"><span>01</span><h3>构型快照</h3></div>
          <div id="compare-lab-cards" class="compare-lab-cards"></div>
          <div id="compare-lab-empty" class="compare-lab-empty">
            <strong>从第一组对照开始</strong>
            <p>抓取当前 3D 构型，或一键填入 Gyroid / Diamond / Octet（P60 同孔隙率）。</p>
          </div>
        </section>
        <section class="compare-lab-section compare-lab-viz-section">
          <div class="compare-lab-section-heading"><span>02</span><h3>五维性能轮廓</h3><small>各轴按本组最大值归一化</small></div>
          <div id="compare-lab-radar" class="compare-lab-radar"></div>
        </section>
        <section class="compare-lab-section">
          <div class="compare-lab-section-heading"><span>03</span><h3>参数与性能矩阵</h3><small>自动标记每行数值最大项</small></div>
          <div class="compare-lab-table-scroll">
            <table class="compare-lab-table">
              <thead id="compare-lab-table-head"></thead>
              <tbody id="compare-lab-table-body"></tbody>
            </table>
          </div>
        </section>
        <aside id="compare-lab-notes" class="compare-lab-notes" aria-label="模型口径与标定说明"></aside>
      </div>
    </section>`;
  document.body.appendChild(root);
  overlay = root;

  byId('compare-lab-close')?.addEventListener('click', closeLab);
  byId('compare-lab-add')?.addEventListener('click', () => { void addCurrent(); });
  byId('compare-lab-classic')?.addEventListener('click', loadClassic);
  byId('compare-lab-clear')?.addEventListener('click', () => {
    slots = [];
    renderAll();
    flashToast('已清空全部对比槽');
  });
  byId('compare-lab-export-csv')?.addEventListener('click', () => {
    if (!slots.length) return;
    downloadText(`\ufeff${comparisonToCSV(slots)}`, `tpms-comparison-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8');
    flashToast('对比 CSV 已导出');
  });
  byId('compare-lab-copy-md')?.addEventListener('click', () => {
    if (!slots.length) return;
    void copyText(comparisonToMarkdown(slots))
      .then(() => flashToast('Markdown 对比表已复制'))
      .catch((error) => flashToast(`复制失败：${error instanceof Error ? error.message : String(error)}`));
  });
  byId('compare-lab-export-png')?.addEventListener('click', () => {
    void exportPNG().catch((error) => flashToast(`PNG 导出失败：${error instanceof Error ? error.message : String(error)}`));
  });
  root.addEventListener('click', (event) => {
    if (event.target === root) closeLab();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && root.classList.contains('show')) closeLab();
  });
  renderAll();
  return root;
}

export function bindCompareLab(dependencies: CompareLabDeps): void {
  deps = dependencies;
  const openButton = byId<HTMLButtonElement>('btn-compare');
  if (!openButton) return;
  const root = ensureOverlay();
  openButton.addEventListener('click', () => {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : openButton;
    renderAll();
    root.classList.add('show');
    root.setAttribute('aria-hidden', 'false');
    document.body.classList.add('compare-lab-open');
    byId('compare-lab-close')?.focus();
  });
}
