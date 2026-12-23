/**
 * analysis-cards-controller.ts — 分析工具卡（P5 受控抽出）
 * 原 main.ts 的 CAE 仿真工作台 / 试验拟合 / 制造几何检查 / Pareto 前沿探索器 / 26 族画廊 / 声子能带 / 组织长入
 * 行块搬运。函数体与原位逐字符一致，仅把对 main.ts 局部依赖的引用改写为 host.xxx（经 bindAnalysisCardHost 注入）；
 * 原顶层事件绑定语句包成 bind 函数，由 main.ts 在原位置调用。本模块顶层无副作用，加载期执行顺序不变。
 */
import type { AppState, BuildParams, MaterialPreset } from '../types';
import { BASE_YIELD_STRENGTH, plateauStress } from '../physics/gibson-ashby';
import { LABEL, updateBadges } from '../ui-helpers';
import type { PhononicResult } from '../physics/phononic-bandgap';
import { isSolidAt, type SectionAnalysisParams } from '../physics/percolation-analysis';
import { T4_DEMO_CURVES, T4_SPECIMEN } from '../core/t4-demo-curves';
import * as THREE from 'three';
import { getDefaultWeights, TPMS_FUNCTIONS } from '../core/tpms-functions';
import type { TissueResult } from '../physics/tissue-growth';
import { baseGeo } from '../core/app-context';
import { buildSurface } from '../geometry/surface-nets';
import { downloadText } from '../export/download';
import { effMm, geometryStateKey } from '../core/state-helpers';
import { flashToast } from '../ui/toast';
import { forwardModel, forwardModelHybrid } from '../physics/inverse-design';
import { getState, setState } from '../state';
import { morphoFromVoxels } from './scaffold-sim-controller';
import { nearestFrontCandidates, paretoFront } from '../physics/ml-surrogate';
import { refreshTaskFlow } from './sidebar-controller';
import { sampleCoolWarmInto } from '../geometry/vertex-coloring';
import { voxelUnsupportedReasons } from './export-controller';

/** main.ts 持有的依赖（惰性：卡片函数只在事件回调 / 原位置调用时读取；对象 / 函数引用共享，写回与原位一致） */
export interface AnalysisCardHost {
  taskFlow: { mfgSig: string | null; exportSig: string | null; paretoDone: boolean; expfitDone: boolean };
  loadExport(): Promise<typeof import('../export')>;
  loadExperimentalFit(): Promise<typeof import('../physics/experimental-fit')>;
  loadPhononic(): Promise<typeof import('../physics/phononic-bandgap')>;
  loadTissue(): Promise<typeof import('../physics/tissue-growth')>;
  loadPlasticityColor(): Promise<typeof import('../physics/gpu-plasticity-webgpu')>;
  /** main.ts 的可变状态：经 getter 读取当前值 */
  readonly lastIsoUsed: number;
  scheduleRebuild(preview: boolean, skipHistory?: boolean): void;
  syncUI(s: AppState): void;
  getMaterial(preset: MaterialPreset, model: string): THREE.MeshPhysicalMaterial;
  requestRender(): void;
}
let host: AnalysisCardHost;

/** main.ts 在任何卡片函数被调用前注入一次（先于首个原位置调用） */
export function bindAnalysisCardHost(h: AnalysisCardHost): void { host = h; }

function drawExpFitCanvas(cv: HTMLCanvasElement, xs: Float64Array, ys: Float64Array, plateau: number, ed: number | null, rp: number, emod: number): void {
  cv.style.display = 'block';
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  const W = cv.width, H = cv.height, pad = 24;
  ctx.clearRect(0, 0, W, H);
  const emax = xs[xs.length - 1] || 1;
  let smax = 0;
  for (let i = 0; i < ys.length; i++) if (ys[i] > smax) smax = ys[i];
  smax *= 1.08;
  const X = (e: number) => pad + (e / emax) * (W - pad - 6);
  const Y = (s: number) => H - pad - (s / smax) * (H - pad - 8);
  ctx.strokeStyle = 'rgba(128,128,128,.25)';
  ctx.beginPath(); ctx.moveTo(pad, 6); ctx.lineTo(pad, H - pad); ctx.lineTo(W - 6, H - pad); ctx.stroke();
  // 平台线（绿虚）+ εd 竖线
  ctx.strokeStyle = 'rgba(46,204,113,.8)'; ctx.setLineDash([4, 3]);
  ctx.beginPath(); ctx.moveTo(X(0), Y(plateau)); ctx.lineTo(X(emax), Y(plateau)); ctx.stroke();
  // εd 竖线：未观察到密实化（η 极值落在记录末点）时不画——停机点不是密实化（2026-10-24 审查 #5）
  if (ed != null && Number.isFinite(ed)) {
    ctx.beginPath(); ctx.moveTo(X(ed), Y(0)); ctx.lineTo(X(ed), Y(smax * 0.95)); ctx.stroke();
  }
  ctx.setLineDash([]);
  // Rp0.2 交点
  ctx.fillStyle = '#e74c3c';
  ctx.beginPath(); ctx.arc(X(0.002 + rp / emod), Y(rp), 3, 0, Math.PI * 2); ctx.fill();
  // 反演曲线
  ctx.strokeStyle = '#5b9bd5'; ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (let i = 0; i < xs.length; i++) {
    const px = X(xs[i]), py = Y(ys[i]);
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.stroke(); ctx.lineWidth = 1;
  ctx.fillStyle = 'rgba(128,128,128,.9)'; ctx.font = '9px sans-serif';
  ctx.fillText('ε', W - 10, H - pad + 10);
  ctx.fillText('σ', pad - 14, 10);
  ctx.fillText(plateau.toFixed(1), pad + 2, Y(plateau) - 3);
}

export function refreshSimBench(): void {
  const paramEl = document.getElementById('simbench-param');
  const meshEl = document.getElementById('sb-cmd-mesh');
  const solveEl = document.getElementById('sb-cmd-solve');
  const extractEl = document.getElementById('sb-cmd-extract');
  if (!paramEl || !meshEl || !solveEl || !extractEl) return;

  const s = getState();
  const k = Math.max(1, Math.round(s.cellSize ?? 3));            // 平台 periods=cellSize（单元密度滑块，1~5）
  const R = 24;                                                    // sim R=每周期格数，钉 Phase 1 验证档（k2R24 全绿）
  const por = (s.porosity ?? 60) / 100;
  const P = Math.round(s.porosity ?? 60);
  const stem = `sim_gyroid_k${k}_p${P}`;
  const boxMM = 2 * Math.PI * k;                                   // 几何单位 1:1 视为 mm（一期口径）

  if (s.type !== 'gyroid') {
    paramEl.innerHTML = `当前曲面族 <b>${s.type}</b> 暂未接入 sim 管线（一期仅 gyroid）——以下命令按 gyroid 参数示例显示，供参照。`;
  } else {
    paramEl.innerHTML =
      `当前设计 → 命令参数（显式映射，不黑盒）：<br>` +
      `&nbsp;&nbsp;porosity ${P}% → <b>--por ${por.toFixed(2)}</b>（体积分数小数）<br>` +
      `&nbsp;&nbsp;单元密度 ${k}（=periods）→ <b>--k ${k}</b>（1:1）<br>` +
      `&nbsp;&nbsp;<b>--R ${R}</b> = 每周期格数（Phase 1 验证档；sim 与平台分辨率语义不同，勿直接换算）`;
  }

  meshEl.textContent =
    `python sim/p0_generate.py --k ${k} --R ${R} --por ${por.toFixed(2)} --out sim/out/${stem}.stl\n` +
    `python sim/p1_mesh.py sim/out/${stem}.stl --lmax 0.5`;
  solveEl.textContent =
    `python sim/p2_static_setup.py sim/out/${stem}.inp\n` +
    `abaqus job=${stem}_static input=sim/out/${stem}_static.inp cpus=4 interactive`;
  extractEl.textContent =
    `abaqus python sim/p2_extract_csv.py --odb ${stem}_static.odb --h ${boxMM.toFixed(2)} --w ${boxMM.toFixed(2)} --out sim/out/${stem}.csv`;
}

export function bindSimBenchCard(): void {
  const card = document.getElementById('sect-simbench');
  if (!card) return;
  refreshSimBench();
  card.addEventListener('toggle', () => { if ((card as HTMLDetailsElement).open) refreshSimBench(); });
  card.querySelectorAll<HTMLButtonElement>('.sb-copy').forEach((btn) => {
    const pre = btn.parentElement?.querySelector('pre');
    if (!pre) return;
    const label = btn.textContent ?? '';
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pre.textContent ?? '');
        btn.textContent = '✅ 已复制到剪贴板';
        setTimeout(() => { btn.textContent = label; }, 1500);
      } catch { btn.textContent = '⚠️ 复制失败（手动选择命令文本）'; }
    });
  });
  const jump = (id: string): void => {
    const sect = document.getElementById(id);
    const rail = document.querySelector<HTMLElement>('.panel.controls');
    if (id === 'sect-simbench') refreshSimBench();   // 程序赋值 open 不触发 toggle，显式刷新
    if (sect instanceof HTMLDetailsElement) sect.open = true;
    if (sect && rail) rail.scrollTo({ top: sect.offsetTop - 6, behavior: 'smooth' });
  };
  document.getElementById('sb-jump-expfit')?.addEventListener('click', (e) => { e.preventDefault(); jump('sect-expfit'); });
  document.getElementById('sb-link-from-expfit')?.addEventListener('click', (e) => { e.preventDefault(); jump('sect-simbench'); });
}

export function bindExperimentalFit(): void {
  const fileInput = document.getElementById('expfit-file') as HTMLInputElement | null;
  const canvas = document.getElementById('expfit-curve') as HTMLCanvasElement | null;
  const out = document.getElementById('expfit-result') as HTMLElement | null;
  if (!fileInput || !canvas || !out) return;

  const run = async (text: string): Promise<void> => {
    try {
      const st = getState();
      const isDf = (document.getElementById('expfit-df') as HTMLInputElement | null)?.checked ?? false;
      // CSV # 元数据贯通（批十，与 fit-batch 同契约 ^\s*#\s*(\w+)\s*=\s*([\d.]+)）：
      // df 模式且三尺寸齐时预填 L₀=lengthMm（含端板总高）、A₀=widthMm×thicknessMm——
      // 口径随数据走，"填错"结构性消失（批九越档 ⚠ 降为最后防线）；无元数据行为不变。
      let metaFilled = false;
      if (isDf) {
        const meta: Record<string, number> = {};
        for (const line of text.split(/\r?\n/)) {
          const m = line.match(/^\s*#\s*(\w+)\s*=\s*([\d.]+)/);
          if (m) meta[m[1]] = Number(m[2]);
        }
        if (Number.isFinite(meta.lengthMm) && Number.isFinite(meta.widthMm) && Number.isFinite(meta.thicknessMm)) {
          const l0El = document.getElementById('expfit-l0') as HTMLInputElement | null;
          const a0El = document.getElementById('expfit-area') as HTMLInputElement | null;
          if (l0El) l0El.value = String(meta.lengthMm);
          if (a0El) a0El.value = String(meta.widthMm * meta.thicknessMm);
          metaFilled = true;
        }
      }
      const l0 = Number((document.getElementById('expfit-l0') as HTMLInputElement | null)?.value ?? 12);
      const a0 = Number((document.getElementById('expfit-area') as HTMLInputElement | null)?.value ?? 100);
      const { fitExperimentalCurve } = await host.loadExperimentalFit();
      const r = fitExperimentalCurve({
        text,
        inputType: isDf ? 'displacement-force' : 'strain-stress',
        specimenDimensions: isDf ? { lengthMm: l0, widthMm: Math.sqrt(a0), thicknessMm: Math.sqrt(a0) } : undefined,
      });
      const m = r.metrics;
      const pf = Math.max(0.05, Math.min(0.98, st.porosity / 100));
      const mat = st.material === 'auto' ? 'tc4' : st.material;
      const syield = BASE_YIELD_STRENGTH[mat] ?? 880;
      // 平台参照分族（2026-10-31 与 estimate 替换同构）：gyroid=FEA 标定幂律，其他族=GA 开孔式
      const rhoBar = 1 - pf;
      const feaPlDimless = plateauStress(rhoBar, st.type);
      const plateauRef = (feaPlDimless ?? 0.3 * Math.pow(rhoBar, 1.5)) * syield;
      const ratio = plateauRef / m.plateauStress;
      const ratioTag = feaPlDimless != null ? 'FEA/实测' : 'GA/实测';
      out.style.display = 'block';
      // εd/W 有效性口径（2026-10-24 审查 #5）：截断曲线 η 极值落末点=未观察到密实化，
      // εd 不给伪确定值；W 标注实际积分终点（记录末点），不冒称"至密实化吸能"
      const edTxt = m.densificationStrain != null
        ? 'εd=' + (m.densificationStrain * 100).toFixed(1) + '%'
        : 'εd=未观察到密实化（曲线截断）';
      const wTxt = 'W=' + m.energyAbsorptionW.toFixed(3) + ' MJ/m³'
        + (m.densificationStatus === 'not-observed' ? `（截至记录末点 ε=${(m.energyAbsorptionEndStrain * 100).toFixed(1)}%）` : '');
      // H₀ 档位防呆（批九，对齐 fit-batch 口径）：位移-载荷模式下 L₀ 是应变换算唯一
      // 基准，越协议档 {12,24,34}±1 时结果头部告警（S1_G60 ×2.5 档=24 非 30）——
      // 此前 UI 静默接受任意 L₀，忘改默认 12 会把 E* 错一个数量级。
      const hWarn = isDf && ![12, 24, 34].some((v) => Math.abs(v - l0) <= 1);
      const hWarnTxt = hWarn
        ? '⚠ H₀=' + l0 + 'mm 越协议档 {12,24,34}±1（×2.5 档=24 非 30——端板固定 2mm 不随缩放）；E* 应变基准以所填 L₀ 为准，请核对试样实测总高\n'
        : '';
      const dimTxt = isDf ? `（位移-载荷口径：L₀=${l0}mm · A₀=${a0}mm²${metaFilled ? ' · 已从 CSV 元数据预填' : ''}）` : '';
      out.textContent = hWarnTxt + 'E*=' + m.elasticModulusE.toFixed(1) + ' MPa · Rp0.2=' + m.proofStressRp02.toFixed(2)
        + ' MPa · σpl=' + m.plateauStress.toFixed(2) + ' MPa · ' + edTxt
        + ' · ' + wTxt + ' · ' + ratioTag + '=' + ratio.toFixed(2) + '×（' + st.type + '@' + st.porosity + '%） ' + dimTxt;
      drawExpFitCanvas(canvas, r.cleanedCurve.strain, r.cleanedCurve.stress, m.plateauStress, m.densificationStrain, m.proofStressRp02, m.elasticModulusE);
      host.taskFlow.expfitDone = true;
      refreshTaskFlow();
    } catch (err) {
      out.style.display = 'block';
      out.textContent = '✗ 反演失败：' + (err instanceof Error ? err.message : String(err));
    }
  };

  const readFile = (f: File): void => {
    const rd = new FileReader();
    rd.onload = () => run(String(rd.result ?? ''));
    rd.readAsText(f);
  };
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) readFile(f);
  });
  fileInput.addEventListener('dragover', (ev) => ev.preventDefault());
  fileInput.addEventListener('drop', (ev) => {
    ev.preventDefault();
    const f = ev.dataTransfer?.files?.[0];
    if (f) readFile(f);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-t4-demo]').forEach((button) => {
    button.addEventListener('click', () => {
      const curve = T4_DEMO_CURVES.find((item) => item.id === button.dataset.t4Demo);
      if (!curve) return;
      const df = document.getElementById('expfit-df') as HTMLInputElement | null;
      const l0 = document.getElementById('expfit-l0') as HTMLInputElement | null;
      const a0 = document.getElementById('expfit-area') as HTMLInputElement | null;
      if (df) df.checked = true;
      if (l0) l0.value = String(T4_SPECIMEN.lengthMm);
      if (a0) a0.value = String(T4_SPECIMEN.areaMm2);
      fileInput.value = '';
      document.querySelectorAll('[data-t4-demo]').forEach((item) => item.classList.remove('active'));
      button.classList.add('active');
      button.disabled = true;
      void run(curve.displacementForceCsv).finally(() => { button.disabled = false; });
    });
  });
}

export async function runManufacturing(minWallOverride?: number) {
  const s = getState(), sig = geometryStateKey(s);
  if (s.model === 'strut') throw new Error('线框模式无壁厚语义，请先切换到曲面模式');
  const unsupported = voxelUnsupportedReasons(s);
  if (unsupported.length) throw new Error('暂不支持：' + unsupported.join('、') + '（体素与交付几何不一致）');
  const num = (id: string, def: number, lo: number, hi: number) => {
    const v = Number((document.getElementById(id) as HTMLInputElement | null)?.value ?? def);
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;
  };
  const Rmfg = Math.round(num('mfg-res', 48, 24, 96));
  const minWall = minWallOverride ?? num('mfg-minwall', 0.4, 0.05, 5);
  if (!Number.isFinite(minWall) || minWall <= 0) throw new Error('请输入有效的最小打印壁厚');
  await new Promise((resolve) => setTimeout(resolve, 40));
  const exp = await host.loadExport();
  // 体素化走 targetPorosity 二分（scenario/INP 已验证路径——voxel-model 的 iso 槽位是
  // bias 语义非等值面值，直传解析 isoStar 会全固相；体素二分与 exact 的 iso 口径差在
  // 制造检查的 h 级量化误差内，note 已披露）
  const vox = exp.buildVoxelModel({
    type: s.type, periods: s.cellSize, weights: s.weights,
    structureMode: s.structureMode, containerShape: s.containerShape,
    thickness: s.thickness, targetPorosity: s.porosity / 100, iso: 0,
    customFormula: s.customFormula, stress: s.stress,
  }, Rmfg);
  const hMm = vox.hWc * effMm(s);
  const { auditManufacturing } = await import('../physics/manufacturing-audit');
  const rep = auditManufacturing(vox, hMm, { minWallMm: minWall });
  const f2 = (v: number | undefined) => (v != null && Number.isFinite(v) ? v.toFixed(3) : '—');
  const warnTxt = rep.warnings.length
    ? '\n⚠ ' + rep.warnings.join('\n⚠ ')
    : '\n✓ 未触发阈值告警（阈值仅几何比对，工艺结论以实际设备/材料为准）';
  if (sig !== geometryStateKey(getState())) throw new Error('设计已变化，请重新检查');
  const text =
  '最小壁厚（medial 旋转不变）：' + f2(rep.minWallMm.medial) + ' mm（轴向 x/y/z：'
    + rep.minWallMm.axial.map((v) => f2(v)).join(' / ') + '，上界口径）\n'
  + '主域孔喉：medial ' + f2(rep.minThroatMm.medial) + ' mm · 轴向 ' + f2(rep.minThroatMm.axialMin) + ' mm\n'
  + '封闭孔腔：' + rep.closedDomains + ' 个域 · 占孔隙 ' + (rep.closedPoreFraction * 100).toFixed(2) + '%\n'
  + '孔隙连通：主域占 ' + (rep.mainPoreFraction * 100).toFixed(1) + '%\n'
  + '体素 R=' + rep.R + '（h=' + rep.voxelSizeMm.toFixed(4) + ' mm，量化误差量级=h）'
  + warnTxt;
  return { text, report: rep, vox, hMm, sig };
}

export function bindManufacturingCard(): void {
  const btn = document.getElementById('btn-mfg') as HTMLButtonElement | null;
  const outEl = document.getElementById('mfg-result');
  if (!btn || !outEl) return;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = '体素化中…';
    outEl.textContent = '';
    outEl.style.display = 'none';
    host.taskFlow.mfgSig = null;
    refreshTaskFlow();
    try {
      const { text, report, vox, hMm, sig } = await runManufacturing();
      outEl.style.display = 'block';
      outEl.textContent = text;
      try { morphoFromVoxels(vox.solid, report.R, hMm); } catch { /* 分布图失败不阻断检查 */ }
      host.taskFlow.mfgSig = sig;
      refreshTaskFlow();
    } catch (err) {
      flashToast('制造检查失败：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      btn.disabled = false;
      btn.textContent = '运行制造检查';
    }
  });
}

export function bindParetoCard(): void {
  const btnGen = document.getElementById('btn-pareto-gen') as HTMLButtonElement | null;
  const btnClear = document.getElementById('btn-pareto-clear') as HTMLButtonElement | null;
  const canvas = document.getElementById('pareto-canvas') as HTMLCanvasElement | null;
  const note = document.getElementById('pareto-note');
  if (!btnGen || !btnClear || !canvas || !note) return;
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) return;
  type P = { E: number; kappa: number; sea: number; type: import('../types').TpmType; porosity: number; cellSize: number };
  let points: P[] = [];
  let front: P[] = [];
  let hoverIdx = -1;
  // 逆设计状态：目标愿望点 ★ + log 空间最近 top-3 候选（front 重算处一并失效）
  let targetStar: { E: number; kappa: number } | null = null;
  let targetTop: { point: P; dist: number }[] = [];
  const M = { l: 56, r: 14, t: 14, b: 34 };
  const sx = (E: number) => M.l + (Math.log10(E) - xDom[0]) / (xDom[1] - xDom[0]) * (canvas.width - M.l - M.r);
  const sy = (k: number) => canvas.height - M.b - (Math.log10(k) - yDom[0]) / (yDom[1] - yDom[0]) * (canvas.height - M.t - M.b);
  let xDom = [0, 1]; let yDom = [0, 1];
  const svColor = (sv: number, lo: number, hi: number) => {
    const t = Math.max(0, Math.min(1, (sv - lo) / Math.max(1e-9, hi - lo)));
    // 蓝(低) → 黄(高)：HSL 220→50
    const h = 220 - t * 170;
    return `hsl(${h.toFixed(0)},75%,55%)`;
  };
  const draw = () => {
    ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    ctx2d.fillStyle = '#0d1220'; ctx2d.fillRect(0, 0, canvas.width, canvas.height);
    // 网格与轴
    ctx2d.strokeStyle = '#232c48'; ctx2d.fillStyle = '#8892b0'; ctx2d.font = '10px system-ui';
    for (let d = Math.ceil(xDom[0]); d <= Math.floor(xDom[1]); d++) {
      const x = sx(Math.pow(10, d));
      ctx2d.beginPath(); ctx2d.moveTo(x, M.t); ctx2d.lineTo(x, canvas.height - M.b); ctx2d.stroke();
      ctx2d.fillText('1e' + d, x - 8, canvas.height - M.b + 14);
    }
    for (let d = Math.ceil(yDom[0]); d <= Math.floor(yDom[1]); d++) {
      const y = sy(Math.pow(10, d));
      ctx2d.beginPath(); ctx2d.moveTo(M.l, y); ctx2d.lineTo(canvas.width - M.r, y); ctx2d.stroke();
      ctx2d.fillText('1e' + d, 8, y + 3);
    }
    ctx2d.fillText('E (GPa, log)', canvas.width - 90, canvas.height - 6);
    ctx2d.save(); ctx2d.translate(11, 108); ctx2d.rotate(-Math.PI / 2); ctx2d.fillText('κ (m², log)', 0, 0); ctx2d.restore();
    if (!points.length) return;
    const svs = points.map((p) => p.sea);
    const [svLo, svHi] = [Math.min(...svs), Math.max(...svs)];
    // 被支配点（小灰点）
    ctx2d.fillStyle = 'rgba(120,130,160,0.35)';
    for (const p of points) {
      const f = front.find((q) => q === p);
      if (f) continue;
      ctx2d.fillRect(sx(p.E) - 1.5, sy(p.kappa) - 1.5, 3, 3);
    }
    // 前沿点（彩色空心圆）
    for (let i = 0; i < front.length; i++) {
      const p = front[i];
      ctx2d.beginPath();
      ctx2d.arc(sx(p.E), sy(p.kappa), i === hoverIdx ? 7 : 5, 0, Math.PI * 2);
      ctx2d.strokeStyle = svColor(p.sea, svLo, svHi);
      ctx2d.lineWidth = i === hoverIdx ? 3 : 1.6;
      ctx2d.stroke();
      if (i === hoverIdx) {
        ctx2d.fillStyle = '#dde6ff'; ctx2d.font = '11px system-ui';
        const label = `${p.type} p=${(p.porosity * 100).toFixed(0)}% 单胞=${p.cellSize}mm · E=${p.E.toFixed(2)}GPa κ=${p.kappa.toExponential(1)} Sv=${p.sea.toFixed(1)}/mm`;
        const w = ctx2d.measureText(label).width;
        const lx = Math.min(sx(p.E) + 10, canvas.width - w - 12);
        ctx2d.fillText(label, lx, Math.max(M.t + 10, sy(p.kappa) - 10));
      }
    }
    ctx2d.fillStyle = '#8892b0'; ctx2d.font = '10px system-ui';
    ctx2d.fillText(`前沿 ${front.length} / ${points.length} 点`, M.l + 6, M.t + 10);
    // 逆设计：目标愿望点 ★（金色）+ 最近 top-3 候选（金色实圈+序号）
    if (targetStar) {
      const tx = sx(targetStar.E), ty = sy(targetStar.kappa);
      ctx2d.strokeStyle = '#ffd166'; ctx2d.lineWidth = 1.4;
      ctx2d.beginPath();
      for (let a = 0; a < 10; a++) {
        const r = a % 2 === 0 ? 9 : 4;
        const th = -Math.PI / 2 + (a * Math.PI) / 5;
        const px = tx + r * Math.cos(th), py = ty + r * Math.sin(th);
        if (a === 0) ctx2d.moveTo(px, py); else ctx2d.lineTo(px, py);
      }
      ctx2d.closePath(); ctx2d.stroke();
      ctx2d.fillStyle = '#ffd166'; ctx2d.font = '10px system-ui';
      ctx2d.fillText('目标', tx + 12, ty + 3);
    }
    for (let ti = 0; ti < targetTop.length; ti++) {
      const fi = front.indexOf(targetTop[ti].point);
      if (fi < 0) continue;
      const p = front[fi];
      ctx2d.beginPath();
      ctx2d.arc(sx(p.E), sy(p.kappa), 4.5, 0, Math.PI * 2);
      ctx2d.strokeStyle = '#ffd166'; ctx2d.lineWidth = 2; ctx2d.stroke();
      ctx2d.fillStyle = '#ffd166'; ctx2d.font = 'bold 10px system-ui';
      ctx2d.fillText(String(ti + 1), sx(p.E) + 8, sy(p.kappa) - 8);
    }
    // hover 通俗解读同步（2026-11-21 打磨批：画布标签是技术读数，这里补"这个点意味着什么"——
    // 取舍语义化只在本前沿内比较分位，不跨扫描域宣称）
    const hoverNote = document.getElementById('pareto-hover');
    if (hoverNote) {
      if (hoverIdx < 0 || !front[hoverIdx]) { hoverNote.style.display = 'none'; }
      else {
        const p = front[hoverIdx];
        const pct = (arr: number[], v: number) => (arr.length < 2 ? 50 : Math.round(100 * arr.filter((x) => x < v).length / (arr.length - 1)));
        const Es = front.map((q) => q.E), Ks = front.map((q) => q.kappa), Ss = front.map((q) => q.sea);
        hoverNote.style.display = '';
        hoverNote.textContent = `取舍解读：承重刚性（E）强于前沿 ${pct(Es, p.E)}% · 养分通透（κ）强于 ${pct(Ks, p.kappa)}% · 细胞贴附面积（Sv）强于 ${pct(Ss, p.sea)}% —— 相对当前前沿的定位，点击写回主界面`;
      }
    }
  };
  btnGen.addEventListener('click', () => {
    const types = Object.keys(TPMS_FUNCTIONS) as never[];
    const grid: P[] = [];
    for (const ty of types) {
      for (let po = 0.55; po <= 0.905; po += 0.05) {
        for (const cs of [2, 3, 4, 5]) {
          const f = forwardModel(ty as never, po, cs, 1);
          if (f.EGPa > 0 && f.kappaM2 > 0) grid.push({ E: f.EGPa, kappa: f.kappaM2, sea: f.svRatio, type: ty, porosity: po, cellSize: cs });
        }
      }
    }
      points = grid;
      front = paretoFront(grid);
      targetStar = null; targetTop = [];
      host.taskFlow.paretoDone = true;
      refreshTaskFlow();
    // 域适配（log）
    const es = points.map((p) => Math.log10(p.E));
    const ks = points.map((p) => Math.log10(p.kappa));
    xDom = [Math.floor(Math.min(...es)) - 0.1, Math.ceil(Math.max(...es)) + 0.1];
    yDom = [Math.floor(Math.min(...ks)) - 0.1, Math.ceil(Math.max(...ks)) + 0.1];
    draw();
    note!.textContent = `扫描完成：${points.length} 设计点 → 非支配前沿 ${front.length} 点（三目标：E↑ 力学 · κ↑ 传质 · Sv↑ 生物活性；解析代理与逆向求解器同源）。点击前沿点写回参数；hover 显示读数。`;
  });
  btnClear.addEventListener('click', () => { points = []; front = []; hoverIdx = -1; targetStar = null; targetTop = []; draw(); host.taskFlow.paretoDone = false; refreshTaskFlow(); });
  // 约束过滤：在可行子集上重算非支配前沿（被支配点在支配者被约束剔除后可能浮出——
  // 不能简单筛原前沿）。κ 输入单位 ×10⁻⁹ m²（骨支架典型量级 1e-10~1e-8）
  const eMinEl = document.getElementById('pareto-emin') as HTMLInputElement | null;
  const kMinEl = document.getElementById('pareto-kmin') as HTMLInputElement | null;
  document.getElementById('btn-pareto-filter')?.addEventListener('click', () => {
    if (!points.length) { flashToast('先扫描生成设计点'); return; }
    const eMin = eMinEl ? parseFloat(eMinEl.value) : NaN;
    const kMin = kMinEl ? parseFloat(kMinEl.value) * 1e-9 : NaN;
    const hasE = Number.isFinite(eMin) && eMin > 0;
    const hasK = Number.isFinite(kMin) && kMin > 0;
    if (!hasE && !hasK) { flashToast('请至少填写一个约束（E ≥ GPa 或 κ ≥ ×10⁻⁹ m²）'); return; }
    const feasible = points.filter((p) => (!hasE || p.E >= eMin) && (!hasK || p.kappa >= kMin));
    if (!feasible.length) { flashToast('约束过强：无可行设计点，请放宽'); return; }
    front = paretoFront(feasible);
    hoverIdx = -1; targetStar = null; targetTop = [];
    draw();
    note!.textContent = `约束过滤（${hasE ? `E≥${eMin}GPa ` : ''}${hasK ? `κ≥${kMin.toExponential(1)}m² ` : ''}）：可行 ${feasible.length}/${points.length} 点 → 可行前沿 ${front.length} 点（在可行子集上重算非支配——新浮出点=原支配者被约束剔除）。点击前沿点写回参数。`;
  });
  // CSV 导出（当前视图的 front；复现/论文用）
  document.getElementById('btn-pareto-csv')?.addEventListener('click', () => {
    if (!front.length) { flashToast('先扫描生成前沿'); return; }
    const rows = ['type,porosity,cellSize,E_GPa,kappa_m2,Sv_per_mm'];
    for (const p of front) rows.push([p.type, p.porosity.toFixed(3), p.cellSize, p.E.toFixed(4), p.kappa.toExponential(6), p.sea.toFixed(3)].join(','));
    downloadText(rows.join('\n') + '\n', 'tpms-pareto-front.csv', 'text/csv');
    flashToast(`已导出前沿 CSV（${front.length} 点）`);
  });
  // hybrid 双族连续参数化扫描（对齐 hybrid TPMS 逆设计的连续形态）：混合律代理
  // forwardModelHybrid（E/Sv 凸组合+κ 以混合 Sv 经 KC 重算——b=0/1 严格退化单族，
  // ml_pareto_audit 退化锚守护）；三档 blend × 8 孔隙率 × 4 密度=96 点并入点集
  const hyA = document.getElementById('pareto-hy-a') as HTMLSelectElement | null;
  const hyB = document.getElementById('pareto-hy-b') as HTMLSelectElement | null;
  if (hyA && hyB) {
    const keys = Object.keys(TPMS_FUNCTIONS);
    for (const sel of [hyA, hyB]) {
      for (const k of keys) {
        const o = document.createElement('option');
        o.value = k; o.textContent = k;
        sel.appendChild(o);
      }
    }
    hyA.value = 'gyroid'; hyB.value = 'diamond';
    document.getElementById('btn-pareto-hy')?.addEventListener('click', () => {
      const ta = hyA.value as never, tb = hyB.value as never;
      if (ta === tb) { flashToast('请选择两个不同曲面族'); return; }
      const added: typeof points = [];
      for (let b = 0.25; b <= 0.76; b += 0.25) {
        for (let po = 0.55; po <= 0.905; po += 0.05) {
          for (const cs of [2, 3, 4, 5]) {
            const f = forwardModelHybrid(ta, tb, b, po, cs);
            if (f.EGPa > 0 && f.kappaM2 > 0) added.push({ E: f.EGPa, kappa: f.kappaM2, sea: f.svRatio, type: `${ta}×${tb}@${b.toFixed(2)}` as never, porosity: po, cellSize: cs });
          }
        }
      }
      points = points.concat(added);
      front = paretoFront(points);
      hoverIdx = -1; targetStar = null; targetTop = [];
      const es = points.map((q) => Math.log10(q.E));
      const ks = points.map((q) => Math.log10(q.kappa));
      xDom = [Math.floor(Math.min(...es)) - 0.1, Math.ceil(Math.max(...es)) + 0.1];
      yDom = [Math.floor(Math.min(...ks)) - 0.1, Math.ceil(Math.max(...ks)) + 0.1];
      draw();
      note!.textContent = `hybrid 扫描并入：${ta}×${tb} 三档 blend 新增 ${added.length} 点 → 总 ${points.length} 点、前沿 ${front.length} 点。混合律代理：E/Sv 凸组合（一阶近似）+κ 以混合 Sv 经 Kozeny-Carman 重算——代理假设非 FE 精确；hybrid 点点击写回将设置 type=${ta}（blend/第二族需在主界面 hybrid 面板手动对齐）。`;
    });
  }
  canvas.addEventListener('mousemove', (ev) => {
    if (!front.length) return;
    const r = canvas.getBoundingClientRect();
    const mx = (ev.clientX - r.left) * (canvas.width / r.width);
    const my = (ev.clientY - r.top) * (canvas.height / r.height);
    let best = -1; let bd = 1e9;
    for (let i = 0; i < front.length; i++) {
      const d = (sx(front[i].E) - mx) ** 2 + (sy(front[i].kappa) - my) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (bd < 400) { if (hoverIdx !== best) { hoverIdx = best; draw(); } }
    else if (hoverIdx !== -1) { hoverIdx = -1; draw(); }
  });
  canvas.addEventListener('mouseleave', () => { if (hoverIdx !== -1) { hoverIdx = -1; draw(); } });
  canvas.addEventListener('click', () => {
    if (hoverIdx < 0 || !front[hoverIdx]) return;
    const p = front[hoverIdx];
    // 尺寸契约（2026-10-24 审查 #2 UI 链；批六解锁）：Pareto 候选 cellSize=单胞 mm。
    // 采用绑定与 CLI 推荐一致：periods=3（k6 非标定域）+ 总宽=3×单胞——单胞 mm 精确
    // 还原，κ∝单胞² 的预测在最终尺度成立（导出/指标按生效因子换算）。
    const isHybrid = p.type.includes('×');
    const baseType = (isHybrid ? p.type.split('×')[0] : p.type) as never;
    const adoptWidth = +(3 * p.cellSize).toFixed(2);
    setState({ type: baseType, porosity: Math.round(p.porosity * 100), cellSize: 3, specimenSizeMm: adoptWidth, customFormula: '' });
    host.syncUI(getState());
    // 徽标/title 与族按钮路径对齐（第十九批 NL 同型教训：漏 updateBadges → title 滞留旧族名）
    { const sb = getState(); updateBadges(sb.type, sb.model, sb.material, sb.structureMode); }
    host.scheduleRebuild(false);
    flashToast(isHybrid
      ? `已采用 hybrid 前沿设计（${p.type} · p=${(p.porosity * 100).toFixed(0)}% · 总宽 ${adoptWidth} mm = 3 周期 × 单胞 ${p.cellSize}mm）：主界面已写入族 A 与参数；混合比 b 与第二族请在「异族拼接」面板手动对齐（b=体平均混合比代理，UI 空间混合需按 blendCenter/Width 近似）`
      : `已采用前沿设计：${p.type} · 孔隙率 ${(p.porosity * 100).toFixed(0)}% · 总宽 ${adoptWidth} mm（3 周期 × 单胞 ${p.cellSize} mm）· E=${p.E.toFixed(2)}GPa κ=${p.kappa.toExponential(1)} Sv=${p.sea.toFixed(1)}/mm`);
  });
  // 逆设计入口：性能愿望点（E/κ）→ 前沿上 log10 空间最近的 top-3 候选。
  // 愿望通常严格优于全前沿（不可达）——最近候选即可行最优妥协；目标可达时
  // 返回最接近目标的达标点。κ 输入单位与约束过滤一致（×10⁻⁹ m²）。
  const tgtEEl = document.getElementById('pareto-target-e') as HTMLInputElement | null;
  const tgtKEl = document.getElementById('pareto-target-k') as HTMLInputElement | null;
  document.getElementById('btn-pareto-target')?.addEventListener('click', () => {
    if (!front.length) { flashToast('先扫描生成设计点'); return; }
    const eV = tgtEEl ? parseFloat(tgtEEl.value) : NaN;
    const kV = tgtKEl ? parseFloat(tgtKEl.value) : NaN;
    if (!Number.isFinite(eV) || eV <= 0 || !Number.isFinite(kV) || kV <= 0) {
      flashToast('目标 E 与 κ 需为正数（κ 单位 ×10⁻⁹ m²）'); return;
    }
    const kappaM2 = kV * 1e-9;
    targetStar = { E: eV, kappa: kappaM2 };
    // 目标可达 → 在达标子集（E/κ 双维 ≥ 目标）上找最近（=最小超标的达标点）；
    // 不可达 → 全前沿最近妥协。避免"声称可满足却推荐不达标点"的语义矛盾。
    const feasible = front.filter((q) => q.E >= eV && q.kappa >= kappaM2);
    const reachable = feasible.length > 0;
    targetTop = nearestFrontCandidates(reachable ? feasible : front, eV, kappaM2, 3);
    const lines = targetTop.map((t, i) =>
      `${i + 1}. ${String(t.point.type)} p=${(t.point.porosity * 100).toFixed(0)}% 单胞=${t.point.cellSize}mm · E=${t.point.E.toFixed(2)}GPa κ=${t.point.kappa.toExponential(1)} · 距目标 ${t.dist.toFixed(2)} log10`);
    note!.textContent = reachable
      ? `目标可满足（存在达标前沿点）——最接近目标的 top-3 已金色标注（★=愿望点，序号=推荐顺位）：\n${lines.join('　')}\n点击前沿圆点写回该设计参数。`
      : `目标在当前设计空间不可达——最近的可行妥协 top-3 已金色标注（★=愿望点，序号=推荐顺位，log10 距离越小越接近）：\n${lines.join('　')}\n逆设计=愿望与可行前沿的协商；解析代理非 FE 精确，采用后可在主界面网格级复核。`;
    draw();
  });
}

export function bindGalleryCard(): void {
  const btn = document.getElementById('btn-gallery-gen') as HTMLButtonElement | null;
  const grid = document.getElementById('gallery-grid');
  const note = document.getElementById('gallery-note');
  if (!btn || !grid || !note) return;
  let busy = false;
  btn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    grid.textContent = '';
    const types = Object.keys(TPMS_FUNCTIONS) as import('../types').TpmType[];
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      renderer.setSize(128, 128, false);
    } catch {
      note.textContent = '缩略渲染不可用（WebGL 上下文创建失败）——画廊需 WebGL 支持。';
      busy = false; btn.disabled = false; return;
    }
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0d1220');
    const cam = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
    cam.position.set(2.6, 1.9, 2.6); cam.lookAt(0, 0, 0);
    scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(3, 5, 2); scene.add(key);
    const mat = new THREE.MeshLambertMaterial({ color: 0x7ec8e3 });
    const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
    let okCount = 0;
    for (let i = 0; i < types.length; i++) {
      const ty = types[i];
      note.textContent = `画廊生成中 ${i + 1}/${types.length}（${LABEL[ty] ?? ty}）…`;
      await raf();
      // 权重用每族自己的默认（教科书形态），与当前 state 解耦——切族会把 state.weights
      // 重置为该族形态（如 strut 的 [0.25,0,0,0]），抄 s.weights 会让权重多维族
      // （lidinoid/octo/gprime 等 w[1..]=0）场函数项消失 → 空网格（实测 21/26 退化）。
      // iso 统一 0：TPMS=零等值面天然形态；strut 杆径由 getDefaultWeights 的 w[0]=0.25 承载。
      const params: BuildParams = {
        type: ty,
        iso: 0,
        periods: 2,
        resolution: 24,
        targetPorosity: undefined as unknown as number,
        weights: getDefaultWeights(ty),
        structureMode: 'solid_network',
        containerShape: 'cube',
        thickness: 0.3,
        gradientDir: 'z',
        // hybrid 与 state 解耦（红队 A2 实测：主界面开 hybrid 后抄 s.hybrid 会把全部
        // 26 族缩略污染成混合场——gyroid 顶点 6104→6792 实证；画廊=教科书形态，
        // thickness/gradientDir 同理固定，不随当前 state 波动）
        hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 0.4, axis: 'z' },
        customFormula: '',
        preview: false,
      };
      const cell = document.createElement('div');
      cell.style.cssText = 'text-align:center;font-size:9px;color:#8892b0;line-height:1.25';
      const cap = document.createElement('div');
      cap.textContent = LABEL[ty] ?? ty;
      cap.style.marginTop = '2px';
      cell.appendChild(cap);
      try {
        const res = buildSurface(params);
        if (res.type === 'result' && res.positions && res.normals && res.indices && res.vertCount > 0) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(res.positions), 3));
          geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(res.normals), 3));
          geo.setIndex(new THREE.BufferAttribute(new Uint32Array(res.indices), 1));
          const mesh = new THREE.Mesh(geo, mat);
          scene.add(mesh);
          renderer.render(scene, cam);
          const url = renderer.domElement.toDataURL();
          scene.remove(mesh);
          geo.dispose();
          const img = document.createElement('img');
          img.src = url;
          img.alt = LABEL[ty] ?? ty;
          img.style.cssText = 'width:100%;border:1px solid #2a3350;border-radius:4px;display:block';
          cell.insertBefore(img, cap);
          cell.addEventListener('click', () => {
            setState({ type: ty, customFormula: '' });
            host.syncUI(getState());
            // 徽标/title 与族按钮路径对齐（漏 updateBadges → title 滞留旧族名，同 Pareto 写回同型缺）
            const sb = getState();
            updateBadges(sb.type, sb.model, sb.material, sb.structureMode);
            host.scheduleRebuild(false);
            flashToast(`已切换到 ${LABEL[ty] ?? ty}（画廊写回）`);
          });
          okCount++;
        } else {
          const na = document.createElement('div');
          na.textContent = '（R24 无网格·如实）';
          na.style.color = '#5a6480';
          cell.appendChild(na);
        }
      } catch {
        const bad = document.createElement('div');
        bad.textContent = '（构建失败）';
        bad.style.color = '#5a6480';
        cell.appendChild(bad);
      }
      grid.appendChild(cell);
    }
    renderer.dispose();
    note.textContent = `画廊完成：${okCount}/${types.length} 族渲染成功（各族=零等值面 iso=0 + 默认权重（桁架杆径 w₀=0.25）· k=2 · R24 缩略）。点击缩略图切换主视图到该族；生成与当前族选择无关（每族固定教科书形态），再点「生成」可刷新。`;
    busy = false;
    btn.disabled = false;
  });
}

/** 原 main.ts 顶层事件绑定语句：包成函数，由 main.ts 在原位置调用（保持加载期执行顺序）。 */
export function bindPhononicCard(): void {
  document.getElementById('btn-phonon')?.addEventListener('click', async () => {
    const { solvePhononicBands } = await host.loadPhononic();
    const out = document.getElementById('phonon-result');
    const canvas = document.getElementById('phonon-canvas') as HTMLCanvasElement | null;
    const s = getState();
    const unsupported = s.type === 'custom' || s.type === 'lidinoid' || s.type === 'splitp' || s.type === 'octo' || s.type === 'karcher' || s.type === 'fks' || s.type === 'fky' || s.type === 'gprime' || s.type === 'fcks' || s.type === 'dprime' || s.type === 'dp' || s.type === 'dd' || s.type === 'dg' || s.type === 'fcky' || s.type === 'cdd' || s.type === 'slotp' || s.type === 'fs' || s.type === 'qstar' || s.type === 'ws' || s.type === 'strutbcc' || s.type === 'strutoctet' || s.hybrid.enabled || s.isoGrad.enabled;
    if (unsupported) {
      if (out) { out.style.display = 'block'; out.textContent = '声子能带暂不支持 custom/lidinoid/splitp/C2扩展族/混合场（固相判定语义源限制）'; }
      return;
    }
    try {
      // 体素化固相掩码（与平台最终场同语义：percolation isSolidAt 单一语义源）
      // N 必须取奇数：N=6 与奇数周期 k=3 精确三角简并（全部格点 mx=(2i-5)kπ/6 落 cos 零点
      // → 场恒 0 → 固相 0 点，默认 cellSize=3 必报「固相质点过少」）；
      // 奇数 N 下 cos=0 条件 2k(2i+1-N)=N(2m+1) 左恒偶右恒奇无解，任意 k 免简并
      const N = 7;
      const params: SectionAnalysisParams = {
        type: s.type, customFormula: s.customFormula, weights: s.weights,
        periods: s.cellSize, mode: s.structureMode, gradientDir: s.gradientDir,
        container: 'cube', isoUsed: host.lastIsoUsed, endplateMm: 0,
      };
      const solid = new Uint8Array(N * N * N);
      for (let iz = 0; iz < N; iz++) for (let iy = 0; iy < N; iy++) for (let ix = 0; ix < N; ix++) {
        const x = ((ix + 0.5) / N) * 2 - 1, y = ((iy + 0.5) / N) * 2 - 1, z = ((iz + 0.5) / N) * 2 - 1;
        solid[ix + iy * N + iz * N * N] = isSolidAt(params, x, y, z) ? 1 : 0;
      }
      const matKey = s.material === 'auto' ? 'tc4' : s.material;
      const rhoS = matKey === 'polymer' ? 1200 : matKey === 'thermal' ? 3000 : 4430;
      const E0 = (matKey === 'polymer' ? 3.5 : matKey === 'thermal' ? 70 : 110) * 1e9;
      const res = solvePhononicBands({ N, solid, rhoS, matrixEPa: E0, cellSizeM: (s.cellSize) * 1e-3, numBands: 10, kPointsPerSeg: 4, maxIter: 120 });

      // 绘制能带图
      if (canvas) {
        canvas.style.display = 'block';
        const ctx2 = canvas.getContext('2d');
        if (ctx2) {
          const W = canvas.width, H = canvas.height;
          ctx2.clearRect(0, 0, W, H);
          const mL = 34, mR = 8, mT = 10, mB = 20;
          const pw = W - mL - mR, ph = H - mT - mB;
          let fMax = 0;
          for (const b of res.bands) for (const w of b) fMax = Math.max(fMax, w);
          fMax = fMax || 1;
          const yOf = (w: number) => mT + ph * (1 - w / fMax);
          // 禁带底纹
          for (const g of res.bandgaps) {
            ctx2.fillStyle = 'rgba(250,204,21,0.25)';
            ctx2.fillRect(mL, yOf(g.upper), pw, yOf(g.lower) - yOf(g.upper));
          }
          // 网格与高对称点
          ctx2.strokeStyle = 'rgba(148,163,184,0.3)';
          ctx2.beginPath();
          for (let i = 0; i < pathTicks(res).length; i++) {
            const x = mL + pathTicks(res)[i].x * pw;
            ctx2.moveTo(x, mT); ctx2.lineTo(x, mT + ph);
          }
          ctx2.stroke();
          // 能带线
          const colors = ['#38bdf8', '#38bdf8', '#f59e0b', '#a78bfa', '#a78bfa', '#a78bfa', '#34d399', '#34d399', '#f87171', '#f87171'];
          for (let b = 0; b < res.bands.length; b++) {
            ctx2.strokeStyle = colors[b % colors.length];
            ctx2.lineWidth = b < 3 ? 1.6 : 1;
            ctx2.beginPath();
            for (let kk = 0; kk < res.bands[b].length; kk++) {
              const x = mL + (res.pathX[kk] / (res.pathX[res.pathX.length - 1] || 1)) * pw;
              const y = yOf(res.bands[b][kk]);
              if (kk === 0) ctx2.moveTo(x, y); else ctx2.lineTo(x, y);
            }
            ctx2.stroke();
          }
          // 轴标签
          ctx2.fillStyle = 'rgba(148,163,184,0.9)';
          ctx2.font = '10px sans-serif';
          for (const t of pathTicks(res)) ctx2.fillText(t.label, mL + t.x * pw - 4, H - 6);
          ctx2.fillText(`${(fMax / 2 / Math.PI / 1e6).toFixed(1)} MHz`, 2, mT + 8);
        }
      }
      if (out) {
        out.style.display = 'block';
        const bg = res.bandgaps.length
          ? `禁带 ${res.bandgaps.map((g) => `${(g.lower / 2 / Math.PI / 1e3).toFixed(0)}~${(g.upper / 2 / Math.PI / 1e3).toFixed(0)}kHz(BG ${g.bgPct.toFixed(1)}%)`).join(' · ')}`
          : '路径禁带：无';
        out.textContent = `零模态 ${res.zeroModesAtGamma}（平动声学）· 声速比 ${(res.cMeasuredMs / res.cTargetMs).toFixed(3)} · ρ̄=${res.relativeDensity.toFixed(2)} · ${bg} · ${res.elapsedMs}ms`;
      }
    } catch (err) {
      if (out) { out.style.display = 'block'; out.textContent = `能带计算失败：${err instanceof Error ? err.message : String(err)}`; }
    }
  });
}

/** 能带图高对称点刻度（Γ-X-M-R-Γ，坐标 = 实际累计路径比） */
function pathTicks(res: PhononicResult): { label: string; x: number }[] {
  const xMax = res.pathX[res.pathX.length - 1] || 1;
  return res.ticks.map((t) => ({ label: t.label, x: t.x / xMax }));
}

let tissueResult: TissueResult | null = null;
let tissueDayIdx = 0;

let plasticityColorMod: typeof import('../physics/gpu-plasticity-webgpu') | null = null;
function tissueApplyFrame(): void {
  if (!tissueResult || !baseGeo || !plasticityColorMod) return;
  const fr = Math.min(tissueDayIdx, tissueResult.o2Frames.length - 1);
  const field = tissueResult.o2Frames[fr];
  const pos = baseGeo.attributes.position.array as Float32Array;
  const colored = plasticityColorMod.mapElementFieldToVertexColors(pos, tissueResult.R, field, 0, 1, sampleCoolWarmInto);
  baseGeo.setAttribute('color', new THREE.BufferAttribute(colored, 3));
  const mat = host.getMaterial(getState().material, getState().model);
  mat.vertexColors = true;
  mat.needsUpdate = true;
  host.requestRender();
}

function tissueShowStat(): void {
  if (!tissueResult) return;
  const dayOf = tissueResult.frameDays[Math.min(tissueDayIdx, tissueResult.frameDays.length - 1)];
  const st = tissueResult.stats[Math.min(dayOf, tissueResult.stats.length - 1)];
  const out = document.getElementById('tissue-result');
  if (out) {
    out.style.display = 'block';
    out.textContent = `第 ${st.day} 天：平均氧 ${st.meanO2.toFixed(3)} · 存活率 ${(st.viability * 100).toFixed(1)}% · 低氧区 ${st.necrosisPct.toFixed(1)}% · 矿化 ${st.mineralPct.toFixed(1)}%`;
  }
}

/** 原 main.ts 顶层事件绑定语句：包成函数，由 main.ts 在原位置调用（保持加载期执行顺序）。 */
export function bindTissueCard(): void {
  document.getElementById('btn-tissue')?.addEventListener('click', async () => {
    const { simulateTissueGrowth } = await host.loadTissue();
    plasticityColorMod = await host.loadPlasticityColor();
    const out = document.getElementById('tissue-result');
    const s = getState();
    const unsupported = s.type === 'custom' || s.type === 'lidinoid' || s.type === 'splitp' || s.type === 'octo' || s.type === 'karcher' || s.type === 'fks' || s.type === 'fky' || s.type === 'gprime' || s.type === 'fcks' || s.type === 'dprime' || s.type === 'dp' || s.type === 'dd' || s.type === 'dg' || s.type === 'fcky' || s.type === 'cdd' || s.type === 'slotp' || s.type === 'fs' || s.type === 'qstar' || s.type === 'ws' || s.type === 'strutbcc' || s.type === 'strutoctet' || s.hybrid.enabled || s.isoGrad.enabled;
    if (unsupported) {
      if (out) { out.style.display = 'block'; out.textContent = '组织长入暂不支持 custom/lidinoid/splitp/C2扩展族/混合场（固相判定语义源限制）'; }
      return;
    }
    try {
      const R = 24;
      const params: SectionAnalysisParams = {
        type: s.type, customFormula: s.customFormula, weights: s.weights,
        periods: s.cellSize, mode: s.structureMode, gradientDir: s.gradientDir,
        container: 'cube', isoUsed: host.lastIsoUsed, endplateMm: 0,
      };
      const solid = new Uint8Array(R * R * R);
      for (let iz = 0; iz < R; iz++) for (let iy = 0; iy < R; iy++) for (let ix = 0; ix < R; ix++) {
        const x = ((ix + 0.5) / R) * 2 - 1, y = ((iy + 0.5) / R) * 2 - 1, z = ((iz + 0.5) / R) * 2 - 1;
        solid[ix + iy * R + iz * R * R] = isSolidAt(params, x, y, z) ? 1 : 0;
      }
      const res = simulateTissueGrowth({ R, solid, days: 28 });
      tissueResult = res;
      tissueDayIdx = res.o2Frames.length - 1;
      // 时间轴
      const slider = document.getElementById('tissue-day') as HTMLInputElement | null;
      const row = document.getElementById('tissue-day-row');
      if (slider) {
        slider.max = String(res.o2Frames.length - 1);
        slider.value = String(tissueDayIdx);
        slider.style.display = 'block';
      }
      if (row) row.style.display = 'flex';
      tissueApplyFrame();
      // 统计曲线（平均氧 + 存活率 vs 天）
      const canvas = document.getElementById('tissue-canvas') as HTMLCanvasElement | null;
      if (canvas) {
        canvas.style.display = 'block';
        const g = canvas.getContext('2d');
        if (g) {
          const W = canvas.width, H = canvas.height;
          g.clearRect(0, 0, W, H);
          g.strokeStyle = '#38bdf8';
          g.beginPath();
          res.stats.forEach((st, i) => {
            const x = 8 + (i / (res.stats.length - 1)) * (W - 16);
            const y = H - 8 - st.meanO2 * (H - 16);
            i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
          });
          g.stroke();
          g.strokeStyle = '#f59e0b';
          g.beginPath();
          res.stats.forEach((st, i) => {
            const x = 8 + (i / (res.stats.length - 1)) * (W - 16);
            const y = H - 8 - st.viability * (H - 16);
            i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
          });
          g.stroke();
          g.fillStyle = 'rgba(148,163,184,0.9)';
          g.font = '9px sans-serif';
          g.fillText('蓝=平均氧 · 橙=存活率', 8, 10);
        }
      }
      const last = res.stats[res.stats.length - 1];
      if (out) {
        out.style.display = 'block';
        out.textContent = `28 天终态：平均氧 ${last.meanO2.toFixed(3)} · 存活率 ${(last.viability * 100).toFixed(1)}% · 低氧区 ${last.necrosisPct.toFixed(1)}% · 矿化 ${last.mineralPct.toFixed(1)}% · 质量守恒残差 ${(res.massBalance * 100).toFixed(2)}% · 核心/表层氧比 ${(res.meanO2Core / Math.max(res.meanO2Shell, 1e-9)).toFixed(2)} · ${res.elapsedMs}ms`;
      }
      tissueShowStat();
    } catch (err) {
      if (out) { out.style.display = 'block'; out.textContent = `组织长入模拟失败：${err instanceof Error ? err.message : String(err)}`; }
    }
  });

  document.getElementById('tissue-day')?.addEventListener('input', (e) => {
    tissueDayIdx = Number((e.target as HTMLInputElement).value);
    const v = document.getElementById('tissue-day-value');
    if (v && tissueResult) {
      const day = tissueResult.frameDays[Math.min(tissueDayIdx, tissueResult.frameDays.length - 1)];
      v.textContent = `${day} 天`;
    }
    tissueApplyFrame();
    tissueShowStat();
  });
}
