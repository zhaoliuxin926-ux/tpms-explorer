/**
 * sim-controller.ts — WebGPU 弹塑性压溃仿真 + 体素化 + 进度条（M2 解耦）
 * 原 main.ts 行块搬运；main.ts 内部依赖经 SimDeps 注入，其余直接 import。
 */
import * as THREE from 'three';
import { getState } from '../state';
import { flashToast } from '../ui/toast';
import {
  runCompressionDigitalTwinAsync,
  cancelCompressionDigitalTwin,
  HeavySimCancelledError,
  isHeavySimCancelledError,
} from '../worker/heavy-sim-bridge';
import { BASE_MODULUS, BASE_YIELD_STRENGTH } from '../physics/gibson-ashby';
import { sampleCoolWarmInto } from '../geometry/vertex-coloring';
import { analyticFieldValue } from '../physics/percolation-analysis';
import { getTpmsFunction } from '../core/tpms-functions';
import { effMm } from '../core/state-helpers';
import { baseGeo } from '../core/app-context';

export interface SimDeps {
  requestRender(): void;
  loadPlasticityColor(): Promise<typeof import('../physics/gpu-plasticity-webgpu')>;
  loadDigitalTwin(): Promise<typeof import('../physics/digital-twin-compression')>;
}

let deps: SimDeps | null = null;
export function registerSimController(d: SimDeps): void { deps = d; }
function D(): SimDeps { if (!deps) throw new Error('sim-controller not registered'); return deps; }

// ── WebGPU 弹塑性压溃仿真（v6.0 阶段 I）──────────────────────
// 体素化当前 TPMS（与 surface-nets 同约定：场排序二分到目标固相率），
// 位移加载压至 4%，von Mises 逐帧映射顶点色（Cool-Warm 同源 LUT）。
let plasRunning = false;

export function voxelizeCurrentTPMS(
  R: number,
  prune: (s: Uint8Array, r: number) => { islands: number; dangling: number },
  overridePeriods?: number,
): { solid: Uint8Array; pruned: number; prunedDetail: string } {
  const st = getState();
  const fn = getTpmsFunction(st.type, st.customFormula);
  const kk = overridePeriods ?? st.cellSize;
  const V = new Float64Array(R * R * R);
  for (let iz = 0; iz < R; iz++) {
    const wz = kk * (-Math.PI + (2 * Math.PI * (iz + 0.5)) / R);
    for (let iy = 0; iy < R; iy++) {
      const wy = kk * (-Math.PI + (2 * Math.PI * (iy + 0.5)) / R);
      for (let ix = 0; ix < R; ix++) {
        const wx = kk * (-Math.PI + (2 * Math.PI * (ix + 0.5)) / R);
        const av = analyticFieldValue(st.type, wx, wy, wz, st.weights);
        V[ix + iy * R + iz * R * R] = av !== null ? av : fn(wx, wy, wz, st.weights);
      }
    }
  }
  const sorted = Float64Array.from(V).sort();
  const targetSolid = Math.max(0.02, Math.min(0.98, 1 - st.porosity / 100));
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round(targetSolid * sorted.length)));
  const iso = sorted[idx];
  const epWc = overridePeriods == null && st.endplateMm > 0 ? st.endplateMm / effMm(st) : 0;
  const solid = new Uint8Array(R * R * R);
  for (let iz = 0; iz < R; iz++) {
    const pz = -1 + (2 * (iz + 0.5)) / R;
    for (let iy = 0; iy < R; iy++) {
      const py = -1 + (2 * (iy + 0.5)) / R;
      for (let ix = 0; ix < R; ix++) {
        const px = -1 + (2 * (ix + 0.5)) / R;
        const i = ix + iy * R + iz * R * R;
        const inside = st.containerShape === 'cylinder'
          ? (px * px + py * py < 1 && Math.abs(pz) < 1)
          : (Math.abs(px) < 1 && Math.abs(py) < 1 && Math.abs(pz) < 1);
        const ep = epWc > 0 && (pz >= 1 - epWc || pz <= -1 + epWc);
        solid[i] = inside && (V[i] < iso || ep) ? 1 : 0;
      }
    }
  }
  const { islands, dangling } = prune(solid, R);
  return { solid, pruned: islands + dangling, prunedDetail: `孤岛 ${islands} + 悬臂 ${dangling}` };
}

export function drawPlasticityCurve(res: { curve: { strain: number; reaction: number }[] }): void {
  const cv = document.getElementById('plas-curve') as HTMLCanvasElement | null;
  if (!cv) return;
  cv.style.display = 'block';
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(148,163,184,0.4)';
  ctx.strokeRect(0.5, 0.5, W - 1, H - 1);
  const fMax = Math.max(...res.curve.map((c) => c.reaction)) || 1;
  ctx.strokeStyle = '#e11d48';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  res.curve.forEach((c, i) => {
    const px = 14 + ((W - 28) * c.strain) / (res.curve[res.curve.length - 1].strain || 1);
    const py = H - 12 - ((H - 26) * c.reaction) / fMax;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  });
  ctx.stroke();
  ctx.fillStyle = 'rgba(100,116,139,0.9)';
  ctx.font = '10px sans-serif';
  ctx.fillText('工程应变 ε →', W - 76, H - 3);
  ctx.save();
  ctx.translate(9, 58);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText('反力 F（压缩）', 0, 0);
  ctx.restore();
}

export function setSimProgress(
  prefix: 'plas' | 'ls',
  visible: boolean,
  fraction = 0,
  text = '',
): void {
  const wrap = document.getElementById(`${prefix}-progress-wrap`);
  const bar = document.getElementById(`${prefix}-progress-bar`);
  const lbl = document.getElementById(`${prefix}-progress-text`);
  if (wrap) wrap.classList.toggle('show', visible);
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, Math.round(fraction * 100)))}%`;
  if (lbl && text) lbl.textContent = text;
}

let plasAbort: AbortController | null = null;
let plasTimer: ReturnType<typeof setTimeout> | null = null;

export function runPlasticityDemo(): boolean {
  if (plasRunning) return false;
  const btn = document.getElementById('btn-plasticity') as HTMLButtonElement | null;
  const out = document.getElementById('plas-result');
  const st0 = getState();
  if (st0.structureMode !== 'solid_network') {
    flashToast('弹塑性压溃目前仅支持实体网络模式（当前为 ' + st0.structureMode + '），已跳过');
    return false;
  }
  plasRunning = true;
  const ac = new AbortController();
  plasAbort = ac;
  if (btn) btn.disabled = true;
  if (out) { out.style.display = 'block'; out.textContent = '体素化 + 后台 Worker 组装中…（R=8 · 8 载荷步 · 视口可交互）'; }
  setSimProgress('plas', true, 0.05, '体素化与网格准备中…');
  flashToast('弹塑性压溃：后台 Worker 求解中（R=8·8 步），视口保持可交互');
  plasTimer = setTimeout(async () => {
    plasTimer = null;
    try {
      if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消弹塑性压溃仿真');
      const { pruneUnloadedVoxels } = await D().loadDigitalTwin();
      if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消弹塑性压溃仿真');
      const { mapElementFieldToVertexColors } = await D().loadPlasticityColor();
      if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消弹塑性压溃仿真');
      const st0b = getState();
      const R = 8;
      const { solid, pruned, prunedDetail } = voxelizeCurrentTPMS(R, pruneUnloadedVoxels);
      if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消弹塑性压溃仿真');
      const mat = st0b.material === 'auto' ? 'tc4' : st0b.material;
      const syRel = (BASE_YIELD_STRENGTH[mat] ?? 880) / ((BASE_MODULUS[mat] ?? 110) * 1000);
      const t0 = performance.now();
      const res = await runCompressionDigitalTwinAsync(
        {
          R, solid, porosity: st0b.porosity / 100, sigmaYRatio: syRel, failureStrain: 0.02,
          hardening: 0.05, steps: 8, maxStrain: 0.04, tol: 1e-5, type: st0b.type,
        },
        {
          signal: ac.signal,
          onProgress: (p) => {
            if (ac.signal.aborted) return;
            const pct = Math.round(p.fraction * 100);
            setSimProgress('plas', true, Math.max(0.06, p.fraction), `${p.message}（${pct}%）`);
            if (out) out.textContent = `${p.message}（${pct}%）`;
          },
        },
      );
      if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消弹塑性压溃仿真');
      const dt = ((performance.now() - t0) / 1000).toFixed(1);
      const last = { maxPEEQ: res.peeq.length ? res.peeq.reduce((a: number, b: number) => Math.max(a, b), 0) : 0 };
      const geo = baseGeo;
      const pos = geo?.getAttribute('position')?.array as Float32Array | undefined;
      if (geo && pos) {
        let vmMaxAll = 0;
        for (let i = 0; i < res.vonMises.length; i++) vmMaxAll = Math.max(vmMaxAll, res.vonMises[i]);
        if (!geo.getAttribute('color')) {
          geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pos.length), 3));
        }
        const colors = mapElementFieldToVertexColors(pos, R, res.vonMises, 0, vmMaxAll || 1, sampleCoolWarmInto);
        (geo.getAttribute('color').array as Float32Array).set(colors);
        geo.getAttribute('color').needsUpdate = true;
        D().requestRender();
      }
      drawPlasticityCurve(res);
      setSimProgress('plas', false);
      if (out) {
        out.style.display = 'block';
        // 文本契约（card_smoke G 压溃）：必须含 `数字孪生压溃 R=8` 与 `σy/E=0.0080`，禁 undefined
        const plateauStr = Number.isFinite(res.plateauStress) ? res.plateauStress.toExponential(2) : '—';
        const peeqStr = last.maxPEEQ.toExponential(2);
        out.textContent = `数字孪生压溃 R=8 · ${dt}s · σ_pl/E=${plateauStr} · 解析参照比 ${res.gaPrediction.toFixed(3)} · PEEQ ${peeqStr}（材料：σy/E=${syRel.toFixed(4)}）`
          + (pruned > 0 ? ` · 已剔除 ${pruned} 个不承载体素（${prunedDetail}，粗网格碎片）` : '');
      }
      if (btn) btn.disabled = false;
    } catch (err) {
      setSimProgress('plas', false);
      if (isHeavySimCancelledError(err) || ac.signal.aborted) {
        flashToast('已取消弹塑性压溃仿真');
      } else {
        flashToast('压溃仿真失败：' + (err instanceof Error ? err.message : String(err)));
      }
      if (btn) btn.disabled = false;
    } finally {
      plasRunning = false;
      if (plasAbort === ac) plasAbort = null;
    }
  }, 40);
  return true;
}

export function cancelPlasticityDemo(): void {
  if (plasTimer) { clearTimeout(plasTimer); plasTimer = null; }
  if (plasAbort) {
    plasAbort.abort('用户已取消');
    cancelCompressionDigitalTwin('用户已取消');
  }
}

/** DOM 接线（main.ts 初始化末尾调用；模块顶层 DOM 查询在 script type=module 下可能早于节点就绪） */
export function bindPlasticityButtons(): void {
  document.getElementById('btn-plasticity')?.addEventListener('click', () => { runPlasticityDemo(); });
  document.getElementById('btn-plas-cancel')?.addEventListener('click', () => {
    cancelPlasticityDemo();
    const btn = document.getElementById('btn-plasticity') as HTMLButtonElement | null;
    const out = document.getElementById('plas-result');
    if (btn) btn.disabled = false;
    setSimProgress('plas', false);
    if (out) { out.style.display = 'block'; out.textContent = '弹塑性压溃仿真已取消'; }
    flashToast('已取消弹塑性压溃仿真');
  });
}
