/**
 * scaffold-sim-controller.ts — 仿生骨支架科研闭环（v1.4-P2）
 * 形态学分布出图 · 桌面 FEA/CFD 算例包 · Gmsh 质检 · 多组压缩曲线对比。
 * 不新增 .sect；桌面专属 UI 挂 panel-scaffold-sim（非 .sect）。
 */
import type { AppState } from '../types';
import { getState } from '../state';
import { flashToast } from '../ui/toast';
import { computeMorphometryWithHistograms, type DistHistogram, type MorphoWithHists } from '../physics/bone-morphometry';
import { fitExperimentalCurve, type Iso13314Metrics } from '../physics/experimental-fit';
import {
  isDesktop, exportFile, showItemInFolder,
} from '../platform/runtime-adapter';
import { serializeCliAdvancedFlags, scaffoldNameSuffix } from '../core/cli-flags';
import { T4_MULTI_CURVE_FILES } from '../core/t4-demo-curves';

// ── 纯函数（可单测）────────────────────────────────────

export interface CurveCompareRow {
  name: string;
  n: number;
  eStar: number;
  rp02: number;
  plateau: number;
  energyW: number;
  densStrain: number | null;
  metrics: Iso13314Metrics;
  strain: Float64Array;
  stress: Float64Array;
}

export interface CurveParseResult {
  ok: CurveCompareRow[];
  errors: Array<{ name: string; error: string }>;
}

/** 解析多份压缩 CSV（strain-stress）并汇总 ISO 13314 指标；非法文件如实进 errors */
export function parseMultiCurves(files: Array<{ name: string; text: string }>): CurveParseResult {
  const ok: CurveCompareRow[] = [];
  const errors: Array<{ name: string; error: string }> = [];
  for (const f of files) {
    try {
      const res = fitExperimentalCurve({
        text: f.text,
        inputType: 'strain-stress',
      });
      const m = res.metrics;
      ok.push({
        name: f.name,
        n: res.cleanedCurve.strain.length,
        eStar: m.elasticModulusE,
        rp02: m.proofStressRp02,
        plateau: m.plateauStress,
        energyW: m.energyAbsorptionW,
        densStrain: m.densificationStrain,
        metrics: m,
        strain: res.cleanedCurve.strain,
        stress: res.cleanedCurve.stress,
      });
    } catch (e) {
      errors.push({ name: f.name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { ok, errors };
}

/** 多曲线对比 SVG（论文级：轴标签/图例/网格） */
export function renderCompareSvg(rows: CurveCompareRow[], w = 640, h = 360): string {
  if (!rows.length) return '';
  const padL = 52, padR = 130, padT = 18, padB = 40;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  let xMax = 0, yMax = 0;
  for (const r of rows) {
    for (let i = 0; i < r.strain.length; i++) {
      if (r.strain[i] > xMax) xMax = r.strain[i];
      if (r.stress[i] > yMax) yMax = r.stress[i];
    }
  }
  if (!(xMax > 0)) xMax = 1;
  if (!(yMax > 0)) yMax = 1;
  const sx = (x: number) => padL + (x / xMax) * plotW;
  const sy = (y: number) => padT + plotH - (y / yMax) * plotH;
  const palette = ['#e11d48', '#0891b2', '#16a34a', '#d97706', '#7c3aed', '#0f766e'];
  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`);
  parts.push(`<rect width="${w}" height="${h}" fill="#fff"/>`);
  // 网格
  for (let i = 0; i <= 5; i++) {
    const x = padL + (plotW * i) / 5;
    const y = padT + (plotH * i) / 5;
    parts.push(`<line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}" stroke="#e5e7eb" stroke-width="1"/>`);
    parts.push(`<line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="#e5e7eb" stroke-width="1"/>`);
  }
  parts.push(`<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" stroke="#334155" stroke-width="1.2"/>`);
  // 轴标签
  parts.push(`<text x="${padL + plotW / 2}" y="${h - 8}" text-anchor="middle" font-size="12" fill="#334155">ε（工程应变）</text>`);
  parts.push(`<text x="14" y="${padT + plotH / 2}" text-anchor="middle" font-size="12" fill="#334155" transform="rotate(-90 14 ${padT + plotH / 2})">σ（MPa）</text>`);
  // 曲线
  rows.forEach((r, i) => {
    const color = palette[i % palette.length];
    const pts: string[] = [];
    for (let k = 0; k < r.strain.length; k += Math.max(1, Math.floor(r.strain.length / 240))) {
      pts.push(`${sx(r.strain[k]).toFixed(1)},${sy(r.stress[k]).toFixed(1)}`);
    }
    parts.push(`<polyline fill="none" stroke="${color}" stroke-width="1.8" points="${pts.join(' ')}"/>`);
  });
  // 图例
  rows.forEach((r, i) => {
    const color = palette[i % palette.length];
    const y = padT + 12 + i * 18;
    const label = r.name.replace(/\.csv$/i, '').slice(0, 18);
    parts.push(`<rect x="${w - padR + 8}" y="${y - 8}" width="12" height="3" fill="${color}"/>`);
    parts.push(`<text x="${w - padR + 24}" y="${y}" font-size="11" fill="#334155">${escapeXml(label)}</text>`);
  });
  parts.push('</svg>');
  return parts.join('\n');
}

export function renderCompareMarkdown(rows: CurveCompareRow[]): string {
  const lines = [
    '# 压缩曲线 ISO 13314 对比',
    '',
    '| 曲线 | E* (MPa) | Rp0.2 (MPa) | σ_pl (MPa) | W (MJ/m³) | εd | 点数 |',
    '|---|---:|---:|---:|---:|---:|---:|',
  ];
  for (const r of rows) {
    const ed = r.densStrain == null ? '未观察到' : (r.densStrain * 100).toFixed(1) + '%';
    lines.push(
      `| ${r.name.replace(/\|/g, ' ')} | ${fmt(r.eStar)} | ${fmt(r.rp02)} | ${fmt(r.plateau)} | ${fmt(r.energyW)} | ${ed} | ${r.n} |`,
    );
  }
  lines.push('');
  lines.push('口径：`experimental-fit.ts`（Toe 补偿 + ISO 13314 特征）；位移-载荷请先转 strain-stress。');
  return lines.join('\n');
}

function fmt(v: number): string {
  return Number.isFinite(v) ? v.toPrecision(4) : '—';
}
function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 孔径/壁厚直方图 SVG（含 P50 与 300–800 μm 适宜带参考线） */
export function renderDistSvg(dist: DistHistogram, title: string, unitScale = 1000): string {
  const w = 320, h = 160;
  const padL = 36, padR = 10, padT = 22, padB = 32;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const nBin = dist.bins.length;
  if (!nBin) return `<svg width="${w}" height="${h}"><text x="8" y="20" font-size="12">${escapeXml(title)}：无数据</text></svg>`;
  const maxC = Math.max(...dist.fractions, 1e-6);
  const lo = dist.bins[0] * unitScale;
  const hi = (dist.bins[nBin - 1] + (dist.bins[1] - dist.bins[0] || 1)) * unitScale;
  const sx = (v: number) => padL + ((v - lo) / (hi - lo || 1)) * plotW;
  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`);
  parts.push(`<rect width="${w}" height="${h}" fill="#fff"/>`);
  parts.push(`<text x="${padL}" y="12" font-size="11" font-weight="700" fill="#334155">${escapeXml(title)}</text>`);
  // 适宜孔径带 300–800 μm（仅孔径图）
  if (title.includes('孔径') && hi > 300 && lo < 800) {
    const x0 = sx(Math.max(lo, 300));
    const x1 = sx(Math.min(hi, 800));
    parts.push(`<rect x="${x0}" y="${padT}" width="${Math.max(2, x1 - x0)}" height="${plotH}" fill="rgba(16,185,129,0.12)"/>`);
    parts.push(`<text x="${(x0 + x1) / 2}" y="${padT + 12}" text-anchor="middle" font-size="9" fill="#047857">300–800 μm</text>`);
  }
  for (let b = 0; b < nBin; b++) {
    const x0 = sx(dist.bins[b] * unitScale);
    const bw = plotW / nBin - 1;
    const bh = (dist.fractions[b] / maxC) * plotH;
    parts.push(`<rect x="${x0}" y="${padT + plotH - bh}" width="${Math.max(1, bw)}" height="${bh}" fill="#0891b2" opacity="0.75"/>`);
  }
  // P50
  const p50x = sx(dist.p50Mm * unitScale);
  parts.push(`<line x1="${p50x}" y1="${padT}" x2="${p50x}" y2="${padT + plotH}" stroke="#e11d48" stroke-width="1.5" stroke-dasharray="4 3"/>`);
  parts.push(`<text x="${p50x + 3}" y="${padT + 14}" font-size="9" fill="#e11d48">P50</text>`);
  parts.push(`<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" stroke="#334155" stroke-width="1"/>`);
  parts.push(`<text x="${padL + plotW / 2}" y="${h - 6}" text-anchor="middle" font-size="10" fill="#64748b">μm</text>`);
  parts.push('</svg>');
  return parts.join('\n');
}

// ── 桌面 IPC 声明（runtime-adapter 白名单扩展）────────
export interface ScaffoldCaseResult {
  ok: boolean;
  dir?: string;
  files?: string[];
  watertight?: boolean;
  error?: string;
}
export interface GeomCheckResult {
  ok: boolean;
  stdout?: string;
  stderr?: string;
  error?: string;
}

// ── 形态学卡片（制造检查结果区内）──────────────────────

let lastMorpho: MorphoWithHists | null = null;

export function getLastMorpho(): MorphoWithHists | null {
  return lastMorpho;
}

export function renderMorphoFromVoxels(
  binary: Uint8Array,
  R: number,
  voxelMm: number,
): MorphoWithHists {
  const m = computeMorphometryWithHistograms({ binary, R, voxelMm }, 16);
  lastMorpho = m;
  const card = document.getElementById('morpho-card');
  const sum = document.getElementById('morpho-summary');
  const hists = document.getElementById('morpho-hists');
  if (!card || !sum || !hists) return m;
  card.style.display = '';
  const f3 = (v: number) => (Number.isFinite(v) ? (v * 1000).toFixed(0) : '—');
  sum.textContent =
    `形态学分布（EDT 近似，与 Tb.Th/Tb.Sp 同口径）：` +
    `孔径 P10/P50/P90 = ${f3(m.poreDist.p10Mm)}/${f3(m.poreDist.p50Mm)}/${f3(m.poreDist.p90Mm)} μm · ` +
    `壁厚 P10/P50/P90 = ${f3(m.wallDist.p10Mm)}/${f3(m.wallDist.p50Mm)}/${f3(m.wallDist.p90Mm)} μm`;
  hists.innerHTML =
    renderDistSvg(m.poreDist, '孔径分布（Tb.Sp 口径）') +
    renderDistSvg(m.wallDist, '壁厚分布（Tb.Th 口径）');
  bindMorphoExport(m);
  return m;
}

function bindMorphoExport(_m: MorphoWithHists): void {
  const csvBtn = document.getElementById('btn-morpho-csv');
  const pngBtn = document.getElementById('btn-morpho-png');
  if (csvBtn && !csvBtn.dataset.bound) {
    csvBtn.dataset.bound = '1';
    csvBtn.addEventListener('click', () => {
      if (!lastMorpho) { flashToast('请先运行制造检查'); return; }
      const h = lastMorpho;
      let csv = 'type,bin_lo_mm,count,fraction\n';
      for (let i = 0; i < h.poreDist.bins.length; i++) {
        csv += `pore,${h.poreDist.bins[i].toFixed(6)},${h.poreDist.counts[i]},${h.poreDist.fractions[i].toFixed(6)}\n`;
      }
      for (let i = 0; i < h.wallDist.bins.length; i++) {
        csv += `wall,${h.wallDist.bins[i].toFixed(6)},${h.wallDist.counts[i]},${h.wallDist.fractions[i].toFixed(6)}\n`;
      }
      csv += `\nsummary,bvTv,${h.bvTv.toFixed(6)}\nsummary,tbTh_mm,${h.tbThMm.toFixed(6)}\nsummary,tbSp_mm,${h.tbSpMm.toFixed(6)}\n`;
      void exportFile(csv, 'morphometry-dist.csv', 'exports');
    });
  }
  if (pngBtn && !pngBtn.dataset.bound) {
    pngBtn.dataset.bound = '1';
    pngBtn.addEventListener('click', () => {
      const wrap = document.getElementById('morpho-hists');
      if (!wrap) return;
      const svgs = wrap.querySelectorAll('svg');
      if (!svgs.length) { flashToast('无分布图可导出'); return; }
      // 每幅 SVG 320×160，2× 高清并排：canvas = n×640 × 320（避免越界裁切）
      const wEach = 640;
      const hEach = 320;
      const canvas = document.createElement('canvas');
      canvas.width = svgs.length * wEach;
      canvas.height = hEach;
      const ctx2d = canvas.getContext('2d');
      if (!ctx2d) return;
      ctx2d.fillStyle = '#fff';
      ctx2d.fillRect(0, 0, canvas.width, canvas.height);
      let done = 0;
      svgs.forEach((svg, i) => {
        const blob = new Blob([svg.outerHTML], { type: 'image/svg+xml' });
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          ctx2d.drawImage(img, i * wEach, 0, wEach, hEach);
          URL.revokeObjectURL(url);
          done++;
          if (done === svgs.length) {
            canvas.toBlob((b) => {
              if (b) void exportFile(b, 'morphometry-dist.png', 'exports');
            }, 'image/png');
          }
        };
        img.onerror = () => { URL.revokeObjectURL(url); done++; };
        img.src = url;
      });
    });
  }
}

// ── 骨支架仿真工作台 ───────────────────────────────────

/** Web 在线版的桌面专属能力说明（入口不隐藏，避免"点开才发现死胡同"） */
const WEB_DESKTOP_ONLY_HINT =
  '仅桌面版可用：需调用本机 Python / Gmsh / ABAQUS 并向工程目录写盘，浏览器沙箱无本地进程权限。'
  + '网页端完全可用的能力：多曲线对比、形态学直方图出图、科研报告卡、水密 STL / 3MF / CAE 脚本导出。';

export interface ScaffoldDeps {
  getSpecimenMm(s: AppState): number;
}

let scaffoldLog = '';
function logScaffold(msg: string): void {
  scaffoldLog += msg + '\n';
  const el = document.getElementById('scaffold-sim-log');
  if (el) {
    el.style.display = 'block';
    el.textContent = scaffoldLog.slice(-4000);
  }
  console.log('[scaffold]', msg);
}

async function generateScaffoldCase(s: AppState): Promise<void> {
  const d = (window as unknown as { tpmsDesktop?: {
    exportScaffoldCase(p: Record<string, unknown>): Promise<ScaffoldCaseResult>;
    showItemInFolder(p: string): Promise<void>;
  } }).tpmsDesktop;
  if (!isDesktop() || !d?.exportScaffoldCase) {
    logScaffold('ℹ 生成 FEA/CFD 算例包：' + WEB_DESKTOP_ONLY_HINT);
    flashToast('「生成 FEA/CFD 算例包」' + WEB_DESKTOP_ONLY_HINT);
    return;
  }
  // R1：梯度/混合透传；不支持组合 fail-closed（绝不静默均匀化）
  const adv = serializeCliAdvancedFlags(s);
  if (!adv.ok) {
    logScaffold('✗ 算例包已拦截：' + adv.reason);
    flashToast('算例包已拦截：' + adv.reason);
    return;
  }
  const name = `scaffold-${s.type}-p${s.porosity}-k${s.cellSize}${scaffoldNameSuffix(s)}`;
  logScaffold(`生成算例包 ${name} …`);
  try {
    const r = await d.exportScaffoldCase({
      type: s.type,
      porosity: s.porosity,
      periods: s.cellSize,
      mode: s.structureMode,
      container: s.containerShape,
      specimenSizeMm: s.specimenSizeMm ?? undefined,
      scaffoldName: name,
      isoGrad: adv.isoGrad,
      hybrid: adv.hybrid,
    });
    if (r.ok) {
      logScaffold(`✓ 落盘 ${r.dir}（水密=${r.watertight ? '是' : '否'}）`);
      logScaffold('  文件: ' + (r.files || []).join(', '));
      flashToast('算例包已生成');
      if (r.dir) void showItemInFolder(r.dir);
    } else {
      logScaffold('✗ ' + (r.error || '失败'));
      flashToast('算例包失败：' + (r.error || ''));
    }
  } catch (e) {
    logScaffold('✗ ' + (e instanceof Error ? e.message : String(e)));
    flashToast('算例包失败');
  }
}

async function runGeomCheck(): Promise<void> {
  const d = (window as unknown as {
    tpmsDesktop?: {
      runGeomCheck(p: { path: string }): Promise<GeomCheckResult>;
    };
  }).tpmsDesktop;
  if (!isDesktop() || !d?.runGeomCheck) {
    logScaffold('ℹ Gmsh 网格质检：' + WEB_DESKTOP_ONLY_HINT);
    flashToast('「Gmsh 网格质检」' + WEB_DESKTOP_ONLY_HINT);
    return;
  }
  // 仅允许刚生成的 / 安全根内的 stl：用默认名定位
  const s = getState();
  const name = `scaffold-${s.type}-p${s.porosity}-k${s.cellSize}${scaffoldNameSuffix(s)}/scaffold.stl`;
  logScaffold(`Gmsh 质检 ${name} …`);
  try {
    const r = await d.runGeomCheck({ path: name });
    logScaffold('质检回执: ' + JSON.stringify(r).slice(0, 500));
    if (r.stdout?.trim()) logScaffold(r.stdout.trim());
    if (r.stderr?.trim()) logScaffold('stderr: ' + r.stderr.trim().slice(0, 400));
    if (r.ok) {
      logScaffold('✓ Gmsh 质检完成');
    } else if (!r.stdout && !r.stderr) {
      logScaffold('✗ ' + (r.error || '质检失败'));
    }
  } catch (e) {
    logScaffold('✗ ' + (e instanceof Error ? e.message : String(e)));
  }
}

function bindMultiCurveCompare(): void {
  const input = document.getElementById('scaffold-csv-input') as HTMLInputElement | null;
  const chart = document.getElementById('scaffold-cmp-chart');
  const table = document.getElementById('scaffold-cmp-table');
  let lastRows: CurveCompareRow[] = [];

  const renderCurveFiles = (list: Array<{ name: string; text: string }>): void => {
    const res = parseMultiCurves(list);
    for (const e of res.errors) logScaffold(`CSV 拒收 ${e.name}: ${e.error}`);
    lastRows = res.ok;
    if (chart) {
      chart.innerHTML = res.ok.length ? renderCompareSvg(res.ok) : '<div class="field-note">无有效曲线</div>';
      const svg = chart.querySelector('svg');
      if (svg) { svg.style.width = '100%'; svg.style.height = 'auto'; }
    }
    if (table) {
      if (!res.ok.length) { table.innerHTML = ''; return; }
      const rows = res.ok.map((r) => {
        const ed = r.densStrain == null ? '—' : (r.densStrain * 100).toFixed(1) + '%';
        return `<tr><td>${escapeXml(r.name)}</td><td>${fmt(r.eStar)}</td><td>${fmt(r.rp02)}</td><td>${fmt(r.plateau)}</td><td>${fmt(r.energyW)}</td><td>${ed}</td></tr>`;
      }).join('');
      table.innerHTML =
        `<table style="width:100%;font-size:.7rem;border-collapse:collapse">` +
        `<tr><th>曲线</th><th>E* MPa</th><th>Rp0.2</th><th>σpl</th><th>W</th><th>εd</th></tr>${rows}</table>`;
    }
    logScaffold(`已加载 ${res.ok.length} 条曲线（拒收 ${res.errors.length}）`);
  };

  const handleFiles = async (files: FileList | null): Promise<void> => {
    if (!files || !files.length) return;
    const list: Array<{ name: string; text: string }> = [];
    for (const f of Array.from(files).slice(0, 6)) {
      list.push({ name: f.name, text: await f.text() });
    }
    renderCurveFiles(list);
  };

  input?.addEventListener('change', () => { void handleFiles(input.files); });
  document.getElementById('btn-scaffold-t4-demo')?.addEventListener('click', () => {
    renderCurveFiles(T4_MULTI_CURVE_FILES);
    logScaffold('内置样本来源：sim/csv_archive/gyroid_k2_R20_p50/p60/p70_EXPL45_curve.csv；完整归档曲线 163–201 点（p70 163 / p60 201 / p50 194），ε=u/8mm，σ=F/64mm²。');
  });
  document.getElementById('btn-scaffold-cmp-png')?.addEventListener('click', () => {
    const svg = chart?.querySelector('svg');
    if (!svg) { flashToast('请先加载曲线'); return; }
    const wAttr = Number(svg.getAttribute('width')) || 640;
    const hAttr = Number(svg.getAttribute('height')) || 360;
    const blob = new Blob([svg.outerHTML], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = wAttr * 2;
      canvas.height = hAttr * 2;
      const c = canvas.getContext('2d');
      if (!c) return;
      c.fillStyle = '#fff';
      c.fillRect(0, 0, canvas.width, canvas.height);
      c.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((b) => {
        if (b) void exportFile(b, 'scaffold-compare.png', 'exports');
      }, 'image/png');
    };
    img.src = url;
  });
  document.getElementById('btn-scaffold-cmp-md')?.addEventListener('click', () => {
    if (!lastRows.length) { flashToast('请先加载曲线'); return; }
    void exportFile(renderCompareMarkdown(lastRows), 'scaffold-compare.md', 'exports');
  });
}

export function bindScaffoldSim(): void {
  const panel = document.getElementById('panel-scaffold-sim');
  if (panel) panel.style.display = '';
  const desktopActions = document.getElementById('scaffold-desktop-actions');
  if (desktopActions) {
    // Web 在线版也保留入口：点击给出清晰降级说明（不隐藏、不制造"看起来坏了"的静默失败）
    desktopActions.style.display = '';
    if (!isDesktop() && !document.getElementById('scaffold-desktop-note')) {
      const note = document.createElement('div');
      note.className = 'field-note';
      note.id = 'scaffold-desktop-note';
      note.style.marginTop = '5px';
      note.textContent = '↑ 两项为桌面版专属：' + WEB_DESKTOP_ONLY_HINT;
      desktopActions.insertAdjacentElement('afterend', note);
      for (const id of ['btn-scaffold-case', 'btn-scaffold-geom']) {
        const btn = document.getElementById(id);
        if (btn) btn.setAttribute('title', '桌面版专属：' + WEB_DESKTOP_ONLY_HINT);
      }
    }
  }
  document.getElementById('btn-scaffold-case')?.addEventListener('click', () => {
    void generateScaffoldCase(getState());
  });
  document.getElementById('btn-scaffold-geom')?.addEventListener('click', () => {
    void runGeomCheck();
  });
  bindMultiCurveCompare();
}

/** 供制造检查调用：由体素场出形态学直方图（保持 computeMorphometry 兼容口径） */
export function morphoFromVoxels(binary: Uint8Array, R: number, voxelMm: number): MorphoWithHists {
  return renderMorphoFromVoxels(binary, R, voxelMm);
}
