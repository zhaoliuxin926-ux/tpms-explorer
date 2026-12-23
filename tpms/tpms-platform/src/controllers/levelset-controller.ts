/**
 * levelset-controller.ts — 【v7.0 Stage V】水平集主动拓扑优化（P5 受控抽出）
 * 原 main.ts「水平集主动拓扑优化」行块搬运（含 R3-9 容器掩码接线）；main.ts 内部依赖经 LevelSetDeps 注入，
 * 其余直接 import。DOM 选择器、事件语义与提示文案与原位一致——纯搬迁，不改行为。
 */
import type { AppState, AppliedFrame, BuildParams, FrameGeometry } from '../types';
import { getState } from '../state';
import { buildSurface } from '../geometry/surface-nets';
import { effMm, geometryStateKey, buildRequestKey } from '../core/state-helpers';
import { isSolidAt, type SectionAnalysisParams } from '../physics/percolation-analysis';
import { flashToast } from '../ui/toast';
import { setSimProgress } from './sim-controller';
import {
  runLevelSetAsync,
  cancelLevelSet,
  HeavySimCancelledError,
  isHeavySimCancelledError,
} from '../worker/heavy-sim-bridge';

export interface LevelSetDeps {
  /** 外部 STL 容器是否启用（false = 内建 cube / cylinder 容器） */
  hasMeshCont(): boolean;
  meshSdfFor(R: number): Float32Array | null;
  meshSdfEnsure(R: number): Promise<void>;
  /** 外部容器 SDF 缓存按节点数 n 读取（R 档 = R + 1） */
  meshContainerSdfAt(n: number): Float32Array | undefined;
  meshContParams(R: number): { containerMeshSdf?: Float32Array; containerBlend?: number; containerVolumePhys?: number; containerMmPerPhys?: number };
  /** 当前画面帧实际使用的 iso（初始 Φ 的固相判据） */
  getLastIsoUsed(): number;
  currentMmPerWc(s: Readonly<AppState>): number;
  loadLevelSet(): Promise<typeof import('../core/levelset-optimizer')>;
  /** 应用派生几何前：使在飞的常规重建 / 升档 / Worker / GPU 请求全部失效 */
  supersedePendingBuilds(): void;
  /** 派生几何不调度微物理刷新：清除待刷新定时器并在面板标记不可用 */
  markMicroPhysicsStale(): void;
  presentFrame(rec: AppliedFrame, geo: FrameGeometry, opts?: { microPhysics?: boolean }): void;
  setLevelsetOverrideStateKey(key: string | null): void;
}

let deps: LevelSetDeps | null = null;
function D(): LevelSetDeps { if (!deps) throw new Error('levelset-controller not registered'); return deps; }

let lsPhi: Float64Array | null = null;
let lsR = 0;
let lsIso = 0;
let lsAccumSteps = 0;
let lsRunning = false;
/** 水平集初始场对应的几何状态；防止改参后把旧 phi 当成新设计应用。 */
let lsSourceStateKey: string | null = null;
/** 【R3-9】与 lsPhi 同源的容器掩码（null = 无裁剪 / 内建立方） */
let lsDomainMask: Uint8Array | null = null;
let lsAbort: AbortController | null = null;
/**
 * 【R3-9】水平集活跃域掩码（R³ 体素中心，phys ∈ [−1,1]）：1 = 容器内活跃，0 = 容器外固定空气。
 *  - 内建 cube：null（全活跃，优化器走无掩码路径，结果与此前逐位一致）；
 *  - 内建 cylinder：px² + py² < 1（与 isSolidAt / buildSurface 的 boundAt 同式）；
 *  - 外部 STL（containerSdf = R 档容器 SDF，(R+1)³ 节点、外正内负）：体素中心的三线性采样 < 0——
 *    半格点处的三线性插值即 8 个邻节点的均值（上界钳制到 R，同 surface-nets 的 sampleSdf）。
 */
function levelSetDomainMask(R: number, containerSdf: Float32Array | null): Uint8Array | null {
  const cylindrical = !containerSdf && getState().containerShape === 'cylinder';
  if (!containerSdf && !cylindrical) return null;
  const N = R + 1;
  const mask = new Uint8Array(R * R * R);
  for (let iz = 0; iz < R; iz++) for (let iy = 0; iy < R; iy++) for (let ix = 0; ix < R; ix++) {
    const i = ix + iy * R + iz * R * R;
    if (cylindrical) {
      const x = ((ix + 0.5) / R) * 2 - 1, y = ((iy + 0.5) / R) * 2 - 1;
      mask[i] = x * x + y * y < 1 ? 1 : 0;
    } else {
      let acc = 0;
      for (let dz = 0; dz <= 1; dz++) for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
        acc += containerSdf![Math.min(R, ix + dx) + Math.min(R, iy + dy) * N + Math.min(R, iz + dz) * N * N];
      }
      mask[i] = acc / 8 < 0 ? 1 : 0;
    }
  }
  return mask;
}

/** 绑定「演化 10 步 / 取消 / 应用到视口」三个按钮（选择器与原 main.ts 行内绑定一致） */
export function bindLevelSetController(d: LevelSetDeps): void {
  deps = d;
  document.getElementById('btn-ls-evolve')?.addEventListener('click', async () => {
    if (lsRunning) return;
    const btnEvolve = document.getElementById('btn-ls-evolve') as HTMLButtonElement | null;
    const out = document.getElementById('ls-result');
    const btnApply = document.getElementById('btn-ls-apply');
    const s = getState();
    const sourceKey = geometryStateKey(s);
    // 参数变更后旧 phi 不再有明确物理来源。清空并从当前隐函数重新开始，
    // 同时保留按钮的正常“演化 10 步”语义，避免静默混用两套设计。
    if (lsPhi && lsSourceStateKey !== sourceKey) {
      lsPhi = null;
      lsSourceStateKey = null;
      lsAccumSteps = 0;
      lsDomainMask = null;
      if (btnApply) btnApply.style.display = 'none';
    }
    const unsupported = s.type === 'custom' || s.type === 'lidinoid' || s.type === 'splitp' || s.type === 'octo' || s.type === 'karcher' || s.type === 'fks' || s.type === 'fky' || s.type === 'gprime' || s.type === 'fcks' || s.type === 'dprime' || s.type === 'dp' || s.type === 'dd' || s.type === 'dg' || s.type === 'fcky' || s.type === 'cdd' || s.type === 'slotp' || s.type === 'fs' || s.type === 'qstar' || s.type === 'ws' || s.type === 'strutbcc' || s.type === 'strutoctet' || s.hybrid.enabled || s.isoGrad.enabled || s.structureMode !== 'solid_network';
    if (unsupported && !lsPhi) {
      if (out) { out.style.display = 'block'; out.textContent = '水平集演化需 solid_network + 内置曲面类型（custom/lidinoid/splitp/混合/壳模式不支持的语义源限制）'; }
      return;
    }
    // 【R3-9】初始 Φ 与演化按真实容器裁剪（内置 cylinder / 外部 STL 容器掩码，见 levelSetDomainMask）；
    // 第三轮 T4 的「外部容器下拒绝演化」守卫随之解除——派生几何不再有未裁剪的立方域可登记。
    lsRunning = true;
    const ac = new AbortController();
    lsAbort = ac;
    if (btnEvolve) btnEvolve.disabled = true;
    if (out) { out.style.display = 'block'; out.textContent = '水平集后台 Worker 演化中…（视口可交互）'; }
    setSimProgress('ls', true, 0.06, '水平集场准备中…');
    try {
      const R = 16;
      const wFlow = Math.min(1, Math.max(0, Number((document.getElementById('ls-wflow') as HTMLInputElement).value) || 0));
      if (!lsPhi) {
        // 初始 Φ：当前结构体素场（solid = V < isoUsed）。
        // 【R3-9】外部 STL 容器：先确保 R 档容器 SDF 就绪（缓存 miss 时等待 Worker，绝不主线程同步算），
        // 再按 SDF 掩码裁剪；等待期间设计若已变化则作废本次演化（不把旧容器的场登记给新设计）。
        let containerSdf: Float32Array | null = null;
        if (D().hasMeshCont()) {
          containerSdf = D().meshSdfFor(R);
          if (!containerSdf) {
            await D().meshSdfEnsure(R);
            containerSdf = D().meshContainerSdfAt(R + 1) ?? null;
          }
          if (!D().hasMeshCont() || !containerSdf) throw new Error('外部容器 SDF 不可用，无法按容器裁剪水平集初始场');
          if (geometryStateKey(getState()) !== sourceKey) throw new Error('容器 SDF 计算期间参数已变化，请重新点击演化');
        }
        const params: SectionAnalysisParams = {
          type: s.type, customFormula: s.customFormula, weights: s.weights,
          periods: s.cellSize, mode: s.structureMode, gradientDir: s.gradientDir,
          // 内置 cylinder 由 isSolidAt 的容器边界裁剪；外部 STL 先取未裁剪周期场，再与 SDF 掩码求与
          container: D().hasMeshCont() ? 'cube' : s.containerShape, isoUsed: D().getLastIsoUsed(), endplateMm: 0,
        };
        lsR = R;
        lsIso = D().getLastIsoUsed();
        lsDomainMask = levelSetDomainMask(R, containerSdf);
        lsPhi = new Float64Array(R * R * R);
        for (let iz = 0; iz < R; iz++) for (let iy = 0; iy < R; iy++) for (let ix = 0; ix < R; ix++) {
          const i = ix + iy * R + iz * R * R;
          const x = ((ix + 0.5) / R) * 2 - 1, y = ((iy + 0.5) / R) * 2 - 1, z = ((iz + 0.5) / R) * 2 - 1;
          lsPhi[i] = (!lsDomainMask || lsDomainMask[i] === 1) && isSolidAt(params, x, y, z) ? 0.05 : -0.05;
        }
        lsAccumSteps = 0;
        lsSourceStateKey = sourceKey;
      }
      if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消水平集演化');
      const res = await runLevelSetAsync(
        { R: lsR, phi0: lsPhi, steps: 10, wStiff: 1, wFlow, reinitEvery: 10, ...(lsDomainMask ? { domainMask: lsDomainMask } : {}) },
        {
          signal: ac.signal,
          onProgress: (p) => {
            if (ac.signal.aborted) return;
            const pct = Math.round(p.fraction * 100);
            setSimProgress('ls', true, Math.max(0.08, p.fraction), `${p.message}（${pct}%）`);
            if (out) out.textContent = `${p.message}（${pct}%）`;
          },
        },
      );
      if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消水平集演化');
      lsPhi = res.phi;
      lsAccumSteps += 10;
      const drop = res.compliance.length > 1
        ? (1 - res.compliance[res.compliance.length - 1] / res.compliance[0]) * 100 : 0;
      if (out) {
        out.style.display = 'block';
        out.textContent = `累计演化 ${lsAccumSteps} 步：单位载荷柔度 ${(res.compliance[res.compliance.length - 1]).toExponential(3)}（本批 ${drop >= 0 ? '↓' : '↑'}${Math.abs(drop).toFixed(2)}%）· 固相 ${((res.solidFraction[res.solidFraction.length - 1]) * 100).toFixed(1)}%${wFlow > 0 ? ` · 界面|∇p| ${res.flowProxy[res.flowProxy.length - 1].toFixed(3)}` : ''} · ${res.elapsedMs}ms`;
      }
      if (btnApply) btnApply.style.display = 'block';
    } catch (err) {
      if (isHeavySimCancelledError(err) || ac.signal.aborted) {
        if (out) { out.style.display = 'block'; out.textContent = '水平集演化已取消'; }
        flashToast('已取消水平集演化');
      } else if (out) {
        out.style.display = 'block';
        out.textContent = `水平集演化失败：${err instanceof Error ? err.message : String(err)}`;
      }
    } finally {
      if (lsAbort === ac) lsAbort = null;
      lsRunning = false;
      if (btnEvolve) btnEvolve.disabled = false;
      setSimProgress('ls', false);
    }
  });
  document.getElementById('btn-ls-cancel')?.addEventListener('click', () => {
    lsAbort?.abort('用户已取消水平集演化');
    cancelLevelSet('用户已取消水平集演化');
  });
  document.getElementById('btn-ls-apply')?.addEventListener('click', async () => {
    if (!lsPhi) return;
    try {
      const s = getState();
      if (!lsSourceStateKey || lsSourceStateKey !== geometryStateKey(s)) {
        flashToast('当前参数已变化，请重新演化水平集结果');
        return;
      }
      // Applying a derived field supersedes any pending normal rebuild.  Without
      // invalidation, a late Worker/GPU result could replace the user's optimized
      // level-set geometry immediately after it is displayed.
      D().supersedePendingBuilds();
      const { phiToVField } = await D().loadLevelSet();
      const vField = phiToVField(lsPhi, lsR, lsIso);
      // 经 gpuVField 注入既有 Surface Nets 管线（水密提取，分辨率 = lsR）。
      // 【R3-9】按真实容器裁剪：内置 cylinder 交给 buildSurface 的容器边界；外部 STL 带 R 档容器 SDF（缺则拒绝，
      // 不得把未裁剪的派生几何登记成容器设计的画面帧）。
      const containerParams = D().meshContParams(lsR);
      if (D().hasMeshCont() && !containerParams.containerMeshSdf) {
        flashToast('应用失败：外部容器 SDF 未就绪，请稍后重试');
        return;
      }
      const params: BuildParams = {
        type: s.type, iso: lsIso, periods: s.cellSize,
        resolution: lsR, targetPorosity: undefined as unknown as number,
        weights: s.weights, structureMode: 'solid_network',
        containerShape: s.containerShape, thickness: s.thickness,
        gradientDir: s.gradientDir, hybrid: s.hybrid,
        customFormula: '', preview: false,
        gpuVField: vField,
        mmPerWc: effMm(s),
        ...containerParams,
      };
      const res = buildSurface(params);
      if (res.type !== 'result' || !res.positions || !res.normals || !res.indices) {
        throw new Error(res.error || '水平集结果为空');
      }
      if (!Number.isFinite(res.vertCount) || res.vertCount <= 0
        || !Number.isFinite(res.triCount) || res.triCount <= 0) {
        throw new Error('水平集结果为空网格');
      }
      // 派生几何按最低档登记：下一次常规重建的任何结果都可以接管它。
      // 该结果来自离散 phi，而不是当前隐函数；清除可能属于旧网格的异步分析，
      // 并在面板中明确标记不可用，避免把旧迂曲度/刚度误报为优化后结果（故不调度微物理刷新）。
      D().markMicroPhysicsStale();
      D().presentFrame({
        designSig: geometryStateKey(s), requestKey: buildRequestKey(s, lsR), resolution: lsR, tier: 'preview',
        iso: res.isoUsed, isoSource: 'none', correction: null, meshClosed: res.meshClosed ?? null,
        porosityEstimate: res.porosityEstimate, meshSolidFraction: res.meshSolidFraction ?? null,
        vertCount: res.vertCount, triCount: res.triCount, mmPerWc: res.mmPerWc ?? D().currentMmPerWc(s),
        surfaceArea: res.surfaceArea ?? null, envelopeVolume: res.envelopeVolume ?? null, nmEdgeCount: res.nmEdgeCount ?? null,
      }, { positions: res.positions!, normals: res.normals!, indices: res.indices! }, { microPhysics: false });
      D().setLevelsetOverrideStateKey(geometryStateKey(s));
      flashToast(`已应用 ${lsAccumSteps} 步演化结果（${res.vertCount} 顶点）`);
    } catch (err) {
      flashToast('应用失败：' + (err instanceof Error ? err.message : String(err)));
    }
  });
}
