import type { AppState, PhysicsMetrics } from '../types';
import {
  EXPL_THREE_POINT,
  formatExplBand,
  formatExtrapolation,
  formatFluidBand,
  matchExplNeighborhood,
} from '../core/calibrated-benchmarks';
import { downloadBlob, downloadText } from '../export/download';
import { flashToast } from '../ui/toast';
import { LABEL, MATERIAL_LABEL } from '../ui-helpers';

export interface ReportMorphology {
  poreP10Um: number;
  poreP50Um: number;
  poreP90Um: number;
  wallP10Um: number;
  wallP50Um: number;
  wallP90Um: number;
}

export interface ResearchReportSnapshot {
  state: AppState;
  generatedAt: string;
  shareUrl: string;
  screenshotDataUrl: string;
  /** 网格实测孔隙率，单位 %。 */
  measuredPorosity: number | null;
  metrics: PhysicsMetrics | null;
  morphology: ReportMorphology | null;
}

export interface ReportExportDeps {
  getState(): Readonly<AppState>;
  getMetrics(): PhysicsMetrics | null;
  getMeasuredPorosity(): number | null;
  getMorphology(): ReportMorphology | null;
  captureScreenshot(): string;
  buildShareURL(): string;
}

interface ReportRow {
  label: string;
  value: string;
  unit?: string;
}

export function escapeReportHtml(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function num(value: number | null | undefined, digits = 3): string {
  return value != null && Number.isFinite(value) ? value.toFixed(digits) : '—';
}

function familyName(state: AppState): string {
  return LABEL[state.type] ?? state.type;
}

function materialName(state: AppState): string {
  return state.material === 'auto'
    ? 'TC4 钛合金（auto 默认基体）'
    : MATERIAL_LABEL[state.material] ?? state.material;
}

function safeScreenshot(source: string): string {
  return /^data:image\/png;base64,[a-z0-9+/=]+$/i.test(source) ? escapeReportHtml(source) : '';
}

function parameterRows(snapshot: ResearchReportSnapshot): ReportRow[] {
  const { state } = snapshot;
  const totalWidth = state.specimenSizeMm ?? state.cellSize;
  const additions = [
    state.hybrid.enabled ? `混合 ${state.hybrid.typeB}` : '',
    state.isoGrad.enabled ? '等值场渐变' : '',
    state.endplateMm > 0 ? `端板 ${num(state.endplateMm, 2)} mm` : '',
  ].filter(Boolean).join(' · ') || '无（均匀单构型）';
  const rows: ReportRow[] = [
    { label: '拓扑 / 结构', value: `${familyName(state)} · ${state.structureMode}` },
    { label: '材料 / 模型', value: `${materialName(state)} · ${state.model}` },
    { label: '名义 / 网格孔隙率', value: `${num(state.porosity, 1)}% / ${num(snapshot.measuredPorosity, 1)}%` },
    { label: '周期数 k / 容器', value: `${num(state.cellSize, 2)} · ${state.containerShape}` },
    { label: '试样总宽 / 单胞', value: `${num(totalWidth, 3)} mm / ${num(totalWidth / state.cellSize, 3)} mm` },
    { label: '附加设计场', value: additions },
  ];
  if (state.customFormula) rows.push({ label: '自定义隐函数', value: state.customFormula });
  return rows;
}

function metricRows(snapshot: ResearchReportSnapshot): ReportRow[] {
  const m = snapshot.metrics;
  return [
    { label: 'E* 等效模量', value: num(m?.youngsModulusGPa, 3), unit: 'GPa' },
    { label: 'Rp0.2 / 代理屈服', value: num(m?.yieldStrengthMPa, 3), unit: 'MPa' },
    { label: '平台应力 σpl', value: num(m?.plateauStressMPa, 3), unit: 'MPa' },
    { label: 'κ 渗透率代理', value: num(m == null ? null : m.permeability * 1e6, 3), unit: 'μm²' },
    { label: 'Sv 比表面积', value: num(m?.svRatio, 3), unit: 'mm⁻¹' },
    { label: '平均孔径 / 迂曲度', value: `${num(m?.poreStats.meanDiameter, 3)} mm / ${num(m?.poreStats.tortuosity, 3)}` },
    { label: '各向异性系数', value: num(m?.anisotropy, 3) },
  ];
}

function rowsHtml(rows: ReportRow[], className: string): string {
  return `<table class="${className}"><tbody>${rows.map((row) =>
    `<tr><th>${escapeReportHtml(row.label)}</th><td>${escapeReportHtml(row.value)}${row.unit ? ` <small>${escapeReportHtml(row.unit)}</small>` : ''}</td></tr>`,
  ).join('')}</tbody></table>`;
}

function morphologyHtml(morphology: ReportMorphology | null): string {
  if (!morphology) {
    return '<p class="report-muted">尚未运行制造检查，暂无 EDT 孔径/壁厚分布；本报告不以代理孔径冒充实测分布。</p>';
  }
  return `<p>孔径 P10/P50/P90：<strong>${num(morphology.poreP10Um, 0)} / ${num(morphology.poreP50Um, 0)} / ${num(morphology.poreP90Um, 0)} μm</strong></p>`
    + `<p>壁厚 P10/P50/P90：<strong>${num(morphology.wallP10Um, 0)} / ${num(morphology.wallP50Um, 0)} / ${num(morphology.wallP90Um, 0)} μm</strong></p>`;
}

export function buildReportCardHtml(snapshot: ResearchReportSnapshot): string {
  const { state } = snapshot;
  const neighborhood = matchExplNeighborhood(state.type, state.porosity / 100, state.cellSize);
  const solidReference = neighborhood?.inBand
    ? formatExplBand(neighborhood)
    : formatExtrapolation(state.type, state.porosity / 100, state.cellSize);
  const nearestPorosity = neighborhood?.nearest.porosity;
  const screenshot = safeScreenshot(snapshot.screenshotDataUrl);
  const benchmarkRows = EXPL_THREE_POINT.map((point) => {
    const current = nearestPorosity === point.porosity ? ' class="is-nearest"' : '';
    return `<tr${current}><td>p${Math.round(point.porosity * 100)}</td><td>${num(point.E_MPa, 1)}</td><td>${num(point.rp02_MPa, 3)}</td><td>${num(point.plateau_MPa, 3)}</td></tr>`;
  }).join('');
  const poreP50 = snapshot.morphology?.poreP50Um;
  const poreBand = poreP50 != null && poreP50 >= 300 && poreP50 <= 800
    ? '当前 EDT 孔径 P50 位于该参考带内。'
    : snapshot.morphology
      ? '当前 EDT 孔径 P50 位于该参考带外，需结合孔径全分布、连通性与工况判读。'
      : '运行制造检查后可对照当前 EDT 孔径 P50。';

  return `<article class="research-report-card">
  <header class="report-heading">
    <div><p class="report-kicker">TPMS DESIGN DOSSIER · RESEARCH SNAPSHOT</p><h1>科研设计报告卡</h1><p>${escapeReportHtml(familyName(state))} · p${num(state.porosity, 1)} · k=${num(state.cellSize, 2)}</p></div>
    <div class="report-stamp"><strong>ISO 13314</strong><span>T4 标定参考</span><time>${escapeReportHtml(snapshot.generatedAt.replace('T', ' ').slice(0, 19))} UTC</time></div>
  </header>
  <section class="report-hero">
    <figure class="report-figure">${screenshot ? `<img src="${screenshot}" alt="当前 TPMS 设计的三维视角截图">` : '<div class="report-no-image">当前 3D 截图不可用</div>'}<figcaption>当前设计 · 当前相机视角；截图仅记录几何外观，不代表网格质量或求解完成。</figcaption></figure>
    <div class="report-panel"><h2>核心参数</h2>${rowsHtml(parameterRows(snapshot), 'report-param-table')}</div>
  </section>
  <section class="report-section"><h2>力学 / 传质代理读数</h2>${rowsHtml(metricRows(snapshot), 'report-metric-table')}<p class="report-muted">E* / Rp0.2 / σpl 为 Gibson–Ashby 与既有标定幂律代理；κ / Sv / 孔径为当前网格及经验代理读数，并非本次 ABAQUS 或 CFD 求解结果。</p></section>
  <section class="report-section"><div class="report-section-title"><div><p class="report-kicker">CALIBRATED REFERENCE BAND</p><h2>T4 ABAQUS/Explicit 实测标定参考带</h2></div><span>gyroid · k2 · R20</span></div>
    <table class="report-benchmark-table"><thead><tr><th>归档点</th><th>E* (MPa)</th><th>Rp0.2 (MPa)</th><th>σpl (MPa)</th></tr></thead><tbody>${benchmarkRows}</tbody></table>
    <p class="report-calibration">${escapeReportHtml(solidReference)}</p><p class="report-muted">高亮行为当前最近邻标定点；参考带仅用于校核量级，不表示当前设计已经通过实验验证。样本换算口径 H0=8 mm、A0=64 mm²。</p>
  </section>
  <div class="report-two-col">
    <section class="report-section"><h2>形态学与骨长入参考带</h2>${morphologyHtml(snapshot.morphology)}<p>工作台采用 <strong>300–800 μm</strong> 孔径作为骨长入适宜参考带；${escapeReportHtml(poreBand)} 此带是设计筛查参考，不是通用生物学合格判据。</p></section>
    <section class="report-section"><h2>传质标定参照</h2><p>${escapeReportHtml(formatFluidBand())}</p><p class="report-muted">流体锚点与当前设计代理读数分列展示，避免将双解标定值误认为当前构型计算结果。</p></section>
  </div>
  <section class="report-section report-limits"><h2>诚实边界注记</h2><ul><li>本卡片是可复现设计快照与代理估算汇总，不替代 FEA、CFD、万能试验机实测或临床评价。</li><li>T4 曲线适用于 gyroid k2 的 p50/p60/p70 标定邻域；其他拓扑、k&lt;2 或带外孔隙率均按解析外推披露。</li><li>混合、梯度、端板等附加场可能超出均匀代理假设；制造与水密性须另行检查。</li><li>复现 URL 恢复设计参数；异步微物理、制造检查与外部 CSV 结果需按工作流重新运行。</li></ul></section>
  <footer class="report-footer"><div><strong>复现 URL</strong><code>${escapeReportHtml(snapshot.shareUrl)}</code></div><p>TPMS Explorer 工程版 · 单源状态快照 · 可打印科研记录</p></footer>
</article>`;
}

export function buildPrintableReportHtml(snapshot: ResearchReportSnapshot): string {
  const title = `TPMS 科研设计报告 · ${familyName(snapshot.state)} p${num(snapshot.state.porosity, 1)}`;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeReportHtml(title)}</title>
<style>
:root{color:#17282e;background:#edf2f1;font-family:"Microsoft YaHei","PingFang SC",sans-serif}*{box-sizing:border-box}body{margin:0;padding:28px;line-height:1.55}.print-toolbar{max-width:1120px;margin:0 auto 16px;display:flex;align-items:center;gap:14px}.print-toolbar button{border:0;border-radius:8px;background:#0f766e;color:#fff;padding:10px 18px;font-weight:700;cursor:pointer}.print-toolbar span{color:#5d6f72;font-size:13px}.research-report-card{max-width:1120px;margin:auto;background:#fff;padding:36px;border-radius:16px;box-shadow:0 12px 40px #173b4114;color:#17282e}.report-heading{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid #153f46;padding-bottom:20px}.report-kicker{font-size:11px;letter-spacing:1.8px;color:#0f766e;font-weight:800;margin:0 0 6px}.report-heading h1{font-size:30px;margin:0 0 4px}.report-heading p{margin:0;color:#607276}.report-stamp{text-align:right;display:flex;flex-direction:column;gap:3px}.report-stamp strong{font-size:20px;color:#0f766e}.report-stamp span,.report-stamp time{font-size:12px;color:#607276}.report-hero{display:grid;grid-template-columns:1.35fr 1fr;gap:22px;margin-top:24px}.report-figure{margin:0}.report-figure img,.report-no-image{width:100%;aspect-ratio:16/10;object-fit:contain;background:#e9efee;border-radius:10px;display:block}.report-no-image{display:grid;place-items:center;color:#607276}.report-figure figcaption{font-size:11px;color:#687a7d;margin-top:7px}.report-panel{border:1px solid #d8e2e0;border-radius:10px;padding:18px}.research-report-card h2{font-size:17px;margin:0 0 12px;color:#153f46}.research-report-card table{width:100%;border-collapse:collapse;font-size:12px}.report-param-table th,.report-metric-table th{text-align:left;color:#607276;font-weight:500;padding:7px 8px;border-bottom:1px solid #e7edec;width:48%}.report-param-table td,.report-metric-table td{text-align:right;padding:7px 8px;border-bottom:1px solid #e7edec;overflow-wrap:anywhere}.report-section{margin-top:22px;padding-top:20px;border-top:1px solid #d8e2e0}.report-metric-table{display:grid;grid-template-columns:1fr 1fr;column-gap:24px}.report-metric-table tbody{display:contents}.report-muted{color:#687a7d;font-size:11px}.report-section-title{display:flex;justify-content:space-between;align-items:start;gap:16px}.report-section-title>span{font-size:12px;color:#0f766e}.report-benchmark-table th,.report-benchmark-table td{padding:9px 12px;text-align:right;border-bottom:1px solid #dfe7e5}.report-benchmark-table th:first-child,.report-benchmark-table td:first-child{text-align:left}.report-benchmark-table thead{background:#153f46;color:#fff}.report-benchmark-table .is-nearest{background:#e3f3ef;color:#0f665f;font-weight:800}.report-calibration{padding:12px 14px;background:#eef7f5;border-left:3px solid #0f766e;font-size:12px}.report-two-col{display:grid;grid-template-columns:1fr 1fr;gap:24px}.report-two-col p{font-size:12px}.report-limits ul{margin:0;padding-left:20px;color:#4d6064;font-size:12px}.report-footer{margin-top:24px;padding-top:18px;border-top:2px solid #153f46;font-size:11px;color:#607276}.report-footer div{display:flex;gap:14px;align-items:start}.report-footer strong{flex:none;color:#153f46}.report-footer code{white-space:normal;overflow-wrap:anywhere;user-select:all}.report-footer p{text-align:right;margin-bottom:0}@page{size:A4 landscape;margin:10mm}@media print{body{padding:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}.print-toolbar{display:none}.research-report-card{max-width:none;padding:0;box-shadow:none;border-radius:0}.report-heading h1{font-size:24px}.report-hero{grid-template-columns:1.2fr 1fr}.report-section{break-inside:avoid}.report-two-col{break-inside:avoid}.report-footer{break-inside:avoid}}@media(max-width:760px){body{padding:10px}.research-report-card{padding:18px}.report-hero,.report-two-col{grid-template-columns:1fr}.report-heading{display:block}.report-stamp{text-align:left;margin-top:12px}.report-metric-table{display:table}}
</style></head><body><div class="print-toolbar"><button type="button" onclick="window.print()">打印 / 存为 PDF</button><span>浏览器打开后选择“打印”，目标设为“另存为 PDF”。</span></div>${buildReportCardHtml(snapshot)}</body></html>`;
}

function roundedPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function panel(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill = '#ffffff'): void {
  roundedPath(ctx, x, y, w, h, 18);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = '#d8e3e1';
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawContainedImage(ctx: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, w: number, h: number): void {
  const scale = Math.min(w / image.naturalWidth, h / image.naturalHeight);
  const dw = image.naturalWidth * scale;
  const dh = image.naturalHeight * scale;
  ctx.drawImage(image, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const safe = safeScreenshot(source);
    if (!safe) { reject(new Error('3D 截图数据无效')); return; }
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('3D 截图解码失败'));
    image.src = source;
  });
}

async function createSummaryPng(snapshot: ResearchReportSnapshot): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = 1600;
  canvas.height = 900;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D 不可用');
  const background = ctx.createLinearGradient(0, 0, 1600, 900);
  background.addColorStop(0, '#f8fbfa');
  background.addColorStop(1, '#edf4f2');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, 1600, 900);
  ctx.fillStyle = '#0f766e';
  ctx.fillRect(64, 42, 44, 5);
  ctx.font = '700 16px "Microsoft YaHei", sans-serif';
  ctx.fillText('TPMS DESIGN DOSSIER  /  RESEARCH SNAPSHOT', 124, 51);
  ctx.fillStyle = '#153f46';
  ctx.font = '700 40px "Microsoft YaHei", sans-serif';
  ctx.fillText(`${familyName(snapshot.state)} 科研设计摘要`, 64, 108);
  ctx.fillStyle = '#64777a';
  ctx.font = '18px "Microsoft YaHei", sans-serif';
  ctx.fillText(`p${num(snapshot.state.porosity, 1)} · k=${num(snapshot.state.cellSize, 2)} · ${materialName(snapshot.state)}`, 64, 140);
  ctx.textAlign = 'right';
  ctx.font = '15px Consolas, monospace';
  ctx.fillText(snapshot.generatedAt.slice(0, 19).replace('T', ' ') + ' UTC', 1536, 52);
  ctx.textAlign = 'left';

  panel(ctx, 64, 170, 850, 450);
  ctx.save();
  roundedPath(ctx, 76, 182, 826, 390, 12);
  ctx.clip();
  ctx.fillStyle = '#e6eeec';
  ctx.fillRect(76, 182, 826, 390);
  if (safeScreenshot(snapshot.screenshotDataUrl)) {
    const image = await loadImage(snapshot.screenshotDataUrl);
    drawContainedImage(ctx, image, 76, 182, 826, 390);
  } else {
    ctx.fillStyle = '#6a7c7e';
    ctx.font = '20px "Microsoft YaHei", sans-serif';
    ctx.fillText('当前 3D 截图不可用', 340, 380);
  }
  ctx.restore();
  ctx.fillStyle = '#64777a';
  ctx.font = '13px "Microsoft YaHei", sans-serif';
  ctx.fillText('当前相机视角 · 几何快照不代表求解或制造验证完成', 82, 600);

  panel(ctx, 940, 170, 596, 450);
  ctx.fillStyle = '#153f46';
  ctx.font = '700 20px "Microsoft YaHei", sans-serif';
  ctx.fillText('核心参数 / 代理读数', 972, 210);
  const leftRows = parameterRows(snapshot).slice(0, 5);
  ctx.font = '15px "Microsoft YaHei", sans-serif';
  leftRows.forEach((row, index) => {
    const y = 250 + index * 35;
    ctx.fillStyle = '#708184';
    ctx.fillText(row.label, 972, y);
    ctx.fillStyle = '#20363b';
    ctx.textAlign = 'right';
    const value = row.value.length > 38 ? row.value.slice(0, 37) + '…' : row.value;
    ctx.fillText(value, 1504, y, 350);
    ctx.textAlign = 'left';
  });
  ctx.strokeStyle = '#dbe5e3';
  ctx.beginPath(); ctx.moveTo(972, 424); ctx.lineTo(1504, 424); ctx.stroke();
  const metrics = snapshot.metrics;
  const metricText = [
    `E*  ${num(metrics?.youngsModulusGPa, 3)} GPa`,
    `Rp0.2  ${num(metrics?.yieldStrengthMPa, 3)} MPa`,
    `κ  ${num(metrics == null ? null : metrics.permeability * 1e6, 3)} μm²`,
    `Sv  ${num(metrics?.svRatio, 3)} mm⁻¹`,
  ];
  ctx.font = '700 18px "Microsoft YaHei", sans-serif';
  metricText.forEach((text, index) => {
    ctx.fillStyle = index < 2 ? '#0f766e' : '#153f46';
    ctx.fillText(text, 972 + (index % 2) * 274, 464 + Math.floor(index / 2) * 48);
  });
  ctx.fillStyle = '#64777a';
  ctx.font = '13px "Microsoft YaHei", sans-serif';
  const morph = snapshot.morphology;
  ctx.fillText(morph ? `EDT 孔径 P50 ${num(morph.poreP50Um, 0)} μm · 壁厚 P50 ${num(morph.wallP50Um, 0)} μm` : 'EDT 形态学：尚未运行制造检查', 972, 574);
  ctx.fillText('骨长入孔径筛查参考带：300–800 μm（非临床判据）', 972, 598);

  ctx.fillStyle = '#153f46';
  ctx.font = '700 17px "Microsoft YaHei", sans-serif';
  ctx.fillText('T4 ABAQUS/Explicit 标定锚点 · gyroid k2 R20', 64, 658);
  const nearest = matchExplNeighborhood(snapshot.state.type, snapshot.state.porosity / 100, snapshot.state.cellSize)?.nearest.porosity;
  EXPL_THREE_POINT.forEach((point, index) => {
    const x = 64 + index * 498;
    panel(ctx, x, 680, 476, 128, nearest === point.porosity ? '#e3f3ef' : '#ffffff');
    ctx.fillStyle = '#0f766e';
    ctx.font = '700 22px "Microsoft YaHei", sans-serif';
    ctx.fillText(`p${Math.round(point.porosity * 100)}${nearest === point.porosity ? '  ·  当前最近邻' : ''}`, x + 24, 716);
    ctx.fillStyle = '#233c42';
    ctx.font = '16px "Microsoft YaHei", sans-serif';
    ctx.fillText(`E* ${num(point.E_MPa, 1)} MPa`, x + 24, 752);
    ctx.fillText(`Rp0.2 ${num(point.rp02_MPa, 3)} MPa`, x + 184, 752);
    ctx.fillText(`σpl ${num(point.plateau_MPa, 3)} MPa`, x + 24, 782);
  });
  ctx.fillStyle = '#53696d';
  ctx.font = '14px "Microsoft YaHei", sans-serif';
  ctx.fillText('诚实边界：E*/κ/形态学读数为代理或既有检查结果；T4 锚点仅作标定参照，不替代当前设计 FEA / CFD / 实测。', 64, 846);
  ctx.fillStyle = '#0f766e';
  ctx.font = '700 13px "Microsoft YaHei", sans-serif';
  ctx.fillText('完整参数、标定说明与复现 URL 请见可打印 HTML 报告', 64, 874);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('PNG 编码失败')), 'image/png');
  });
}

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export function bindReportExport(deps: ReportExportDeps): void {
  const trigger = byId<HTMLButtonElement>('btn-report');
  const modal = byId('report-modal');
  const content = byId('report-preview');
  const closeButton = byId<HTMLButtonElement>('btn-report-close');
  const htmlButton = byId<HTMLButtonElement>('btn-report-html');
  const pngButton = byId<HTMLButtonElement>('btn-report-png');
  if (!trigger || !modal || !content || !closeButton || !htmlButton || !pngButton) return;
  let snapshot: ResearchReportSnapshot | null = null;
  let lastFocus: HTMLElement | null = null;
  let previousOverflow = '';

  const close = (): void => {
    modal.hidden = true;
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = previousOverflow;
    lastFocus?.focus();
  };
  const open = (): void => {
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : trigger;
    const state = structuredClone(deps.getState()) as AppState;
    let screenshot = '';
    try { screenshot = deps.captureScreenshot(); } catch { flashToast('3D 截图不可用，将导出参数与指标报告'); }
    snapshot = {
      state,
      generatedAt: new Date().toISOString(),
      shareUrl: deps.buildShareURL(),
      screenshotDataUrl: screenshot,
      measuredPorosity: deps.getMeasuredPorosity(),
      metrics: deps.getMetrics(),
      morphology: deps.getMorphology(),
    };
    content.innerHTML = buildReportCardHtml(snapshot);
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    modal.hidden = false;
    modal.setAttribute('aria-hidden', 'false');
    closeButton.focus();
  };

  trigger.addEventListener('click', open);
  closeButton.addEventListener('click', close);
  modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !modal.hidden) close();
  });
  htmlButton.addEventListener('click', () => {
    if (!snapshot) return;
    downloadText(buildPrintableReportHtml(snapshot), `tpms-research-report-${snapshot.generatedAt.slice(0, 10)}.html`, 'text/html;charset=utf-8');
    flashToast('可打印科研 HTML 报告已导出；浏览器打开后可存为 PDF');
  });
  pngButton.addEventListener('click', async () => {
    if (!snapshot) return;
    const current = snapshot;
    pngButton.disabled = true;
    const label = pngButton.textContent;
    pngButton.textContent = '正在绘制 1600×900…';
    try {
      const blob = await createSummaryPng(current);
      downloadBlob(blob, `tpms-research-summary-${current.generatedAt.slice(0, 10)}.png`);
      flashToast('1600×900 科研摘要图 PNG 已导出');
    } catch (error) {
      flashToast('摘要图导出失败：' + (error instanceof Error ? error.message : String(error)));
    } finally {
      pngButton.disabled = false;
      pngButton.textContent = label;
    }
  });
}
