/**
 * export-controller.ts — 参数扫描/导出/水密门/配图（M2 解耦，原 main.ts 行块搬运）
 * main.ts 内部依赖经 ExportDeps 注入；其余直接 import。
 */
import type { AppState, PhysicsMetrics, WorkerResponse } from '../types';
import type { ThreeContext } from '../three-setup';
import type { WorkerBridge } from '../worker/worker-bridge';
import { getState, setState, buildShareURL } from '../state';
import { flashToast } from '../ui/toast';
import { showBlockCard } from '../ui/blockCard';
import { LABEL, updateTips, updateFormulaDisplay } from '../ui-helpers';
import { downloadBlob, downloadText } from '../export/download';
import { hashArray } from '../utils/hash-array';
import { baseIso, buildVtiField } from '../export/vti-field';
import { RES_CAP_HD, hdResolution } from '../core/units';
import { auditMeshIndices } from '../core/mesh-audit';
import { EXPORT_ESCALATE_PER_PERIOD, buildExportBlockRecommendations } from '../core/export-gate-recs';
import { effMm, effWidthMm, geometryStateKey, meshContTag, buildRequestKey, effectiveColoring } from '../core/state-helpers';
import { baseGeo } from '../core/app-context';
import { makeZGrad } from '../core/iso-grad';
import { getTpmsFunction, getCompiledCustomFormula } from '../core/tpms-functions';
import { solveIsoAnalytic } from '../core/porosity-solver';
import { computePhysicsMetrics, BASE_MODULUS } from '../physics/gibson-ashby';
import { cacheKey, geoCacheSet } from '../geometry/geo-cache';
import { buildSurface } from '../geometry/surface-nets';
import { isDesktop, exportHighResViaCli } from '../platform/runtime-adapter';
import { serializeCliAdvancedFlags } from '../core/cli-flags';

/** 外部 STL 容器状态（main.ts 持有，只读访问） */
export interface MeshContState {
  ab: ArrayBuffer;
  sdfCache: Map<number, Float32Array>;
  blend: number;
  name: string;
  scale: number;
  tris: number;
  volumePhys: number;
}

export type ExactIsoRecord = { iso: number; stateSig: string };
export type ActiveBuildRecord = { id: number; requestKey: string; generation: number };

/**
 * 导出控制器所需宿主依赖。
 * 函数由 main.ts 注入；可变簿记状态以 accessor 形式注入（main.ts 侧仍是 let，
 * 经 getter/setter 闭包读写，保持单一真源、零行为漂移）。
 */
export interface ExportDeps {
  requestRender(): void;
  scheduleRebuild(preview: boolean, skipHistory?: boolean): void;
  syncUI(s: AppState): void;
  refreshTaskFlow(): void;
  loadExport(): Promise<typeof import('../export')>;
  loadGcode(): Promise<typeof import('../export/gcode-slicer')>;
  rebuild(preview: boolean, waitForResult?: boolean): {
    fromCache: boolean;
    completion?: Promise<WorkerResponse>;
  };
  applyGeometry(
    positions: Float32Array,
    normals: Float32Array | null,
    indices: Uint32Array,
    vertCount: number,
    triCount: number,
    colors: Float32Array | null,
  ): void;
  onWorkerError(err: string): void;
  meshContParams(R: number): { containerMeshSdf?: Float32Array; containerBlend?: number; containerVolumePhys?: number };
  meshSdfEnsure(R: number): Promise<void>;
  schedulePercolation(delayMs: number): void;
  scheduleMicroPhysics(delayMs: number): void;
  awaitNextRebuild(timeoutMs?: number): Promise<boolean>;
  ctx: ThreeContext;
  bridge: WorkerBridge;
  get meshCont(): MeshContState | null;
  taskFlow: { mfgSig: string | null; exportSig: string | null; paretoDone: boolean; expfitDone: boolean };
  get rebuildTimer(): ReturnType<typeof setTimeout> | null;
  set rebuildTimer(v: ReturnType<typeof setTimeout> | null);
  get hdUpgradeTimer(): ReturnType<typeof setTimeout> | null;
  set hdUpgradeTimer(v: ReturnType<typeof setTimeout> | null);
  get activeBuild(): ActiveBuildRecord | null;
  set activeBuild(v: ActiveBuildRecord | null);
  get buildGeneration(): number;
  set buildGeneration(v: number);
  get gpuSeq(): number;
  set gpuSeq(v: number);
  get lastBuildResolution(): number;
  set lastBuildResolution(v: number);
  get lastPorosityEstimate(): number;
  set lastPorosityEstimate(v: number);
  get lastMeshSolidFraction(): number | null;
  set lastMeshSolidFraction(v: number | null);
  get lastExactIso(): ExactIsoRecord | null;
  set lastExactIso(v: ExactIsoRecord | null);
  get lastBuildUsedExact(): boolean;
  set lastBuildUsedExact(v: boolean);
  get lastAppliedGeometryKey(): string | null;
  set lastAppliedGeometryKey(v: string | null);
  get lastPhysicsMetrics(): PhysicsMetrics | null;
  set lastPhysicsMetrics(v: PhysicsMetrics | null);
  get lastIsoUsed(): number;
  set lastIsoUsed(v: number);
  get levelsetOverrideStateKey(): string | null;
  set levelsetOverrideStateKey(v: string | null);
  get nmWarned(): boolean;
  set nmWarned(v: boolean);
}

let deps: ExportDeps | null = null;
export function registerExportController(d: ExportDeps): void { deps = d; }
function D(): ExportDeps {
  if (!deps) throw new Error('export-controller not registered');
  return deps;
}

// ── 参数扫描 ─────────────────────────────────────────────
/** 参数扫描：自动生成一系列孔隙率的截图（取消入口见 abortSweep） */
let sweepAbort = false;
export function abortSweep(): void { sweepAbort = true; }

export async function runSweep(): Promise<void> {
  const d = D();
  const initialState = getState();
  const overlay = document.getElementById('sweep-overlay')!;
  const bar = document.getElementById('sweep-bar')!;
  const status = document.getElementById('sweep-status')!;
  const preview = document.getElementById('sweep-preview')!;

  overlay.style.display = 'flex';
  preview.innerHTML = '';
  bar.style.width = '0%';
  sweepAbort = false;

  const startPorosity = 50;
  const endPorosity = 90;
  const step = 5;
  const frames: string[] = [];
  const configs: unknown[] = [];
  const frameRows: Array<{
    frame: number;
    porosity: number;
    type: AppState['type'];
    cellSize: number;
    thickness: number;
    structureMode: AppState['structureMode'];
    containerShape: AppState['containerShape'];
    material: AppState['material'];
  }> = [];
  let sweepError: string | null = null;

  try {
    for (let p = startPorosity; p <= endPorosity && !sweepAbort; p += step) {
      const progress = ((p - startPorosity) / (endPorosity - startPorosity)) * 100;
      bar.style.width = `${progress}%`;
      status.textContent = `孔隙率 ${p}% (${Math.round(progress)}%)`;

      // 更新状态并重建（直接调 rebuild 绕过 150ms 防抖）。
      // 等待与本次请求绑定的 Promise，Worker 错误、被新请求淘汰或超时
      // 都会结束等待并走统一的中止/恢复路径。
      setState({ porosity: p });
      d.syncUI(getState());
      if (d.rebuildTimer) clearTimeout(d.rebuildTimer);
      const outcome = d.rebuild(false, true);
      if (!outcome.fromCache) {
        if (!outcome.completion) throw new Error('扫描构建请求未创建');
        await outcome.completion;
      }

      const frameState = getState();

      // 延迟一帧确保渲染完成
      await new Promise(r => setTimeout(r, 200));

      // 截取 canvas
      d.ctx.composer.render();
      const canvas = d.ctx.renderer.domElement;
      const dataUrl = canvas.toDataURL('image/png');
      frames.push(dataUrl);

      // 生成参数配置（收集到数组，循环结束后合并为单个 JSON 下载，
      // 避免逐帧连发自动下载触发浏览器多文件下载拦截）
      const config = {
        frame: (p - startPorosity) / step,
        porosity: p,
        totalFrames: Math.floor((endPorosity - startPorosity) / step) + 1,
        parameters: {
          type: frameState.type,
          cellSize: frameState.cellSize,
          thickness: frameState.thickness,
          weights: [...frameState.weights],
          structureMode: frameState.structureMode,
          containerShape: frameState.containerShape,
          material: frameState.material,
          gradientDir: frameState.gradientDir,
        },
        generatedAt: new Date().toISOString(),
        platform: 'TPMS Explorer v1.3.0',
      };
      configs.push(config);
      frameRows.push({
        frame: (p - startPorosity) / step,
        porosity: p,
        type: frameState.type,
        cellSize: frameState.cellSize,
        thickness: frameState.thickness,
        structureMode: frameState.structureMode,
        containerShape: frameState.containerShape,
        material: frameState.material,
      });

      // 添加缩略图
      const img = document.createElement('img');
      img.src = dataUrl;
      preview.appendChild(img);
    }
  } catch (err) {
    sweepError = err instanceof Error ? err.message : String(err);
    sweepAbort = true;
  }

  if (!sweepAbort && !sweepError) {
    status.textContent = '扫描完成，正在下载…';
    bar.style.width = '100%';

    // 逐帧下载 PNG（250ms 间隔，降低浏览器连发下载拦截概率）
    for (let i = 0; i < frames.length; i++) {
      const a = document.createElement('a');
      a.href = frames[i];
      a.download = `tpms_sweep_p${startPorosity + i * step}%.png`;
      a.click();
      await new Promise(r => setTimeout(r, 250));
    }

    // 全部帧参数合并为单个 JSON
    downloadBlob(new Blob([JSON.stringify(configs, null, 2)], { type: 'application/json' }), 'tpms_sweep_configs.json');

    // 导出汇总 CSV
    let csv = 'frame,porosity,type,cellSize,thickness,structureMode,container,material\n';
    for (const row of frameRows) {
      csv += `${row.frame},${row.porosity},${row.type},${row.cellSize},${row.thickness},${row.structureMode},${row.containerShape},${row.material}\n`;
    }
    downloadBlob(new Blob([csv], { type: 'text/csv' }), 'tpms_sweep_summary.csv');

    status.textContent = `已完成！共 ${frames.length} 帧`;
    setTimeout(() => { overlay.style.display = 'none'; }, 2000);
  } else {
    status.textContent = sweepError ? `扫描中止：${sweepError}` : '已取消';
    if (sweepError) flashToast(`参数扫描失败：${sweepError}`);
    setTimeout(() => { overlay.style.display = 'none'; }, 1000);
  }

  // 恢复原始孔隙率（程序行为，不进 undo 历史）
  setState({ porosity: initialState.porosity });
  d.syncUI(getState());
  d.scheduleRebuild(false, true);
}

// ── 导出级 HD 几何确保（导出中心与配图模式共享）─────────────────
/**
 * 屏幕几何若非导出级（拖动滑块后 HD 升级未完成 / 参数已变），同步重建高清，
 * 返回 false 表示构建失败（已 toast）。配图模式与导出中心共用——两入口产物
 * 必须同为 HD 口径（figure 无 HD 锁曾致配图基于 preview 网格，2026-08-26 登记）。
 */
/** 导出级几何确保：HD 档重建（与配图模式共享锁）。
 *  overrideR：水密级升档重试（2026-10-24 审查 #7 连带）——hdResolution 显示档（19+k·14）
 *  对 gyroid/diamond 系统性不足以产水密网格（CLI 矩阵：gyroid 需 ~21+ 格/周期），导出
 *  门审计失败后以 CLI 验证过的 32 格/周期档重建再判；不传保持原显示档行为。 */
export async function ensureExportGradeGeometry(s: AppState, overrideR?: number): Promise<boolean> {
  const d = D();
  if (!baseGeo || !baseGeo.index) {
    flashToast('请先生成有效曲面再导出');
    return false;
  }
  // 拖动滑块后 0~350ms 内 HD 升级尚未完成，此时导出会拿到 preview(R=28) 网格——
  // 同步在主线程重建高清（一次性几百 ms），保证导出物与屏幕最终形态一致
  const hdR = overrideR ?? hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize);
  const levelsetOverrideValid = d.levelsetOverrideStateKey === geometryStateKey(s);
  const pendingRebuild = d.rebuildTimer !== null || d.hdUpgradeTimer !== null || d.activeBuild !== null;
  const expectedHdKey = buildRequestKey(s, hdR);
  // Resolution alone is insufficient: a freshly changed type/porosity can
  // still have an older geometry at the same resolution.  A valid level-set
  // override is the one intentional exception (it is a user-applied result).
  if (!levelsetOverrideValid && (d.lastBuildResolution < hdR
    || d.lastAppliedGeometryKey !== expectedHdKey
    || pendingRebuild)) {
    // 导出路径会在当前调用栈内直接完成高清构建。使尚未完成的 Worker
    // 或 WebGPU 预计算失效，避免它们在本次导出后以旧分辨率覆盖屏幕。
    if (d.rebuildTimer) {
      clearTimeout(d.rebuildTimer);
      d.rebuildTimer = null;
    }
    if (d.hdUpgradeTimer) {
      clearTimeout(d.hdUpgradeTimer);
      d.hdUpgradeTimer = null;
    }
    // B+ 专项：导出所需 SDF 档未缓存时异步预热（流式进度经 meshcont-status 展示），
    // 就绪后继续同步导出链——此前该路径主线程同步算 SDF 是导出冻结源
    const meshCont = d.meshCont;
    if (meshCont && !meshCont.sdfCache.has(hdR + 1)) {
      try { await d.meshSdfEnsure(hdR); } catch (e) {
        flashToast('失败：' + (e instanceof Error ? e.message : String(e)));
        return false;
      }
    }
    d.bridge.invalidate();
    d.activeBuild = null;
    d.buildGeneration = d.buildGeneration + 1;
    d.gpuSeq = d.gpuSeq + 1;
    let res: WorkerResponse;
    // 与主重建/导出中心同一 exact 口径——HD 同步重建若走 legacy 二分，
    // 导出 STL 会与屏幕 exact 帧 iso 不一致。
    // 【批十一 P1】iso/targetPorosity/isoGrad 三元组 resolveBuildTrio 单源——此前经
    // resolveExportPorosity 二分回退丢 isoGrad（渐变设计导出级重建变均匀几何且返回成功）。
    const expTrio = resolveBuildTrio(s);
    try {
      res = buildSurface({
        type: s.type, iso: expTrio.iso, periods: s.cellSize, resolution: hdR,
        targetPorosity: expTrio.targetPorosity as number, weights: s.weights, structureMode: s.structureMode,
        containerShape: s.containerShape, thickness: s.thickness, gradientDir: s.gradientDir,
        hybrid: s.hybrid, customFormula: s.customFormula, preview: false,
        endplateMm: meshCont ? 0 : s.endplateMm,
        mmPerWc: effMm(s), // 批六：导出级同步重建与主重建同因子——漏注入会让导出后的指标面板被 legacy 因子覆写
        isoGrad: expTrio.isoGrad,
        ...(meshCont ? d.meshContParams(hdR) : {}), // 红队 A C-3：导出重建路径漏注入——竞态下屏幕 torus 保形、导出 cube 裁剪
        coloring: effectiveColoring(s),
        stress: s.stress,
        hierarchical: s.hierarchical,
        neural: s.neural,
      });
    } catch (err) {
      d.onWorkerError(err instanceof Error ? err.message : String(err));
      return false;
    }
    if (res.type !== 'result' || !res.positions || !res.normals || !res.indices
      || !Number.isFinite(res.vertCount) || res.vertCount <= 0
      || !Number.isFinite(res.triCount) || res.triCount <= 0) {
      d.onWorkerError(res.error || '高清构建结果为空网格');
      return false;
    }

    // Keep metadata in lockstep with the geometry. applyGeometry() refreshes
    // the statistics panel synchronously, so these assignments must precede it.
    d.lastBuildResolution = hdR;
    d.lastIsoUsed = res.isoUsed ?? d.lastIsoUsed;
    d.lastAppliedGeometryKey = expectedHdKey;
    d.lastBuildUsedExact = expTrio.targetPorosity === undefined && !s.isoGrad.enabled;
    if (d.lastBuildUsedExact && res.isoUsed != null && Number.isFinite(res.isoUsed)) {
      d.lastExactIso = { iso: res.isoUsed, stateSig: geometryStateKey(s) };
    }
    d.levelsetOverrideStateKey = null;
    d.lastPorosityEstimate = res.porosityEstimate;
    d.lastMeshSolidFraction = res.meshSolidFraction ?? null;
    // 红队 V-3a：混叠公式的非流形边占比过高时给出采样定理警示。
    {
      const nmRatio = res.nmEdgeCount != null && res.triCount > 0 ? res.nmEdgeCount / (res.triCount * 3) : 0;
      if (nmRatio > 0.02 && !d.nmWarned) {
        d.nmWarned = true;
        flashToast('提示：公式变化太快，超出网格采样能力，导出质量会下降。建议降低公式里的频率（如 x*40 改成 x*20），或提高分辨率');
      } else if (nmRatio <= 0.02) {
        d.nmWarned = false;
      }
    }
    if (res.surfaceArea != null && res.envelopeVolume != null) {
      d.lastPhysicsMetrics = computePhysicsMetrics(
        s.type, res.porosityEstimate, res.surfaceArea, res.envelopeVolume,
        s.material, s.structureMode,
      );
    } else {
      d.lastPhysicsMetrics = null;
    }
    d.applyGeometry(res.positions, res.normals, res.indices, res.vertCount, res.triCount, res.colors ?? null);
    if (s.slice < 100) d.schedulePercolation(80);
    d.scheduleMicroPhysics(250);
    updateFormulaDisplay(s.type, s.weights, res.isoUsed ?? 0);
    updateTips(s.type, s.porosity, s.thickness, res.porosityEstimate ?? null);

    geoCacheSet(cacheKey(s, hdR) + meshContTag(), {
      positions: res.positions,
      normals: res.normals,
      indices: res.indices,
      vertCount: res.vertCount,
      faceCount: res.triCount,
      porosityEstimate: res.porosityEstimate,
      meshSolidFraction: res.meshSolidFraction ?? null,
      meshClosed: res.meshClosed,
      isoUsed: res.isoUsed,
      surfaceArea: res.surfaceArea,
      envelopeVolume: res.envelopeVolume,
    });
    d.requestRender();
  }
  return true;
}

// ── 论文配图模式 ─────────────────────────────────────────────
export async function enterFigureMode(): Promise<void> {
  const d = D();
  // 红队 A F4 防重入：await 间隙（SDF 预热可达数秒）二次点击会并发两份下载且 saved 捕获错误相机
  const figBtn = document.getElementById('btn-figure') as HTMLButtonElement | null;
  if (figBtn?.disabled) return;
  if (figBtn) figBtn.disabled = true;
  const s = getState();
  // 配图先确保导出级 HD 几何（与导出中心共享锁）：截屏走渲染结果，
  // 拖动后 preview 窗口期内进入配图曾产出低清配图与 sidecar
  if (!(await ensureExportGradeGeometry(s))) { if (figBtn) figBtn.disabled = false; return; }
  const saved = {
    autoRotate: d.ctx.controls.autoRotate,
    camPos: d.ctx.camera.position.clone(),
    target: d.ctx.controls.target.clone(),
    fov: d.ctx.camera.fov,
    pixelRatio: d.ctx.renderer.getPixelRatio(),
    cssW: d.ctx.renderer.domElement.clientWidth,
    cssH: d.ctx.renderer.domElement.clientHeight,
  };
  // 论文配图 2x 提分（对齐单文件版）：半屏窗口下普通 DPR 导出的 PNG 达不到期刊 300dpi 要求
  d.ctx.renderer.setPixelRatio(Math.min(saved.pixelRatio * 2, 3));
  d.ctx.renderer.setSize(saved.cssW, saved.cssH, false);
  d.ctx.composer.setSize(saved.cssW, saved.cssH);

  // 隐藏 UI
  document.body.classList.add('figure-mode');
  d.ctx.controls.autoRotate = false;
  d.ctx.camera.position.set(0.3, 4.5, 0.3);
  d.ctx.controls.target.set(0, 0, 0);
  d.ctx.camera.fov = 32;
  d.ctx.camera.updateProjectionMatrix();
  d.ctx.controls.update();

  // 显示水印
  const wm = document.getElementById('figure-watermark');
  if (wm) {
    wm.innerHTML = `TPMS Explorer · <b>${s.type}</b> · target ${s.porosity}% · ${s.structureMode}`;
    wm.classList.add('show');
  }

  setTimeout(async () => {
    d.ctx.composer.render();
    // 导出 PNG
    const a = document.createElement('a');
    a.href = d.ctx.renderer.domElement.toDataURL('image/png');
    a.download = `tpms-figure-${s.type}-p${s.porosity}-c${s.cellSize}-${Date.now()}.png`;
    a.click();

    // 导出 JSON sidecar
    const pos = baseGeo?.attributes.position?.array as Float32Array | undefined;
    const meshHash = pos ? hashArray(pos) : 'nogeo';
    const expFig = await d.loadExport();
    const json = expFig.generateJSONSidecar(s, d.lastPhysicsMetrics, meshHash, { resolution: d.lastBuildResolution, isoUsed: d.lastIsoUsed }, buildShareURL());
    downloadBlob(new Blob([json], { type: 'application/json' }), `tpms-figure-${s.type}-p${s.porosity}-${Date.now()}.json`);

    // 恢复
    setTimeout(() => {
      document.body.classList.remove('figure-mode');
      wm?.classList.remove('show');
      d.ctx.controls.autoRotate = saved.autoRotate;
      d.ctx.camera.position.copy(saved.camPos);
      d.ctx.controls.target.copy(saved.target);
      d.ctx.camera.fov = saved.fov;
      d.ctx.camera.updateProjectionMatrix();
      d.ctx.controls.update();
      d.ctx.renderer.setPixelRatio(saved.pixelRatio);
      d.ctx.renderer.setSize(saved.cssW, saved.cssH, false);
      d.ctx.composer.setSize(saved.cssW, saved.cssH);
      if (figBtn) figBtn.disabled = false;
    }, 300);
  }, 400);
}

// ── 导出中心 ─────────────────────────────────────────────
/** 导出侧孔隙率口径与主重建 exact 路径对齐（INP/RVE 体素 vs STL 网格同参数一致） */
export function resolveBuildTrio(s: AppState): { iso: number; targetPorosity: number | undefined; isoGrad: import('../core/iso-grad').IsoGradSpec | undefined } {
  // C1 渐变等值场：密度语义由场内 z 偏置承载（makeZGrad），全局目标孔隙率二分必须停用
  //（surface-nets 互斥守卫）；iso=baseIso 基准——主重建原语，HD 升档/导出级重建共用本单源。
  if (s.isoGrad.enabled) {
    return { iso: baseIso(s), targetPorosity: undefined, isoGrad: makeZGrad(s.isoGrad.hard, s.isoGrad.soft, s.isoGrad.band) };
  }
  const r = resolveExportPorosity(s);
  return { iso: r.iso, targetPorosity: r.targetPorosity, isoGrad: undefined };
}

/**
 * 体素口径不支持清单（批十一 P1，制造检查与 INP/polyMesh 共用单源）：体素模型为
 * 基础均匀多孔段语义（VoxelModelParams 无端板覆写/混合/渐变场/分形/神经场自由度），
 * 这些配置开启时静默体素化=检查或导出的几何不对应交付设计——调用方 fail-closed。
 */
export function voxelUnsupportedReasons(s: AppState): string[] {
  const r: string[] = [];
  if (D().meshCont) r.push('外部 STL 容器');
  if (s.hybrid.enabled) r.push('多相混合');
  if (s.isoGrad.enabled) r.push('渐变等值场');
  if (s.endplateMm > 0) r.push('加载端板');
  if (s.structureMode === 'gradient_shell') r.push('梯度双壳');
  if (s.hierarchical.enabled) r.push('多级分形');
  if (s.neural.enabled) r.push('隐式神经场');
  if (s.manifold.kind !== 'identity') r.push('非欧映射');
  return r;
}
export function resolveExportPorosity(s: AppState): { iso: number; targetPorosity: number | undefined } {
  const d = D();
  const exactCapable =
    s.structureMode === 'solid_network'
    && !s.isoGrad.enabled
    && !s.hybrid.enabled
    && !s.neural.enabled
    && !s.hierarchical.enabled
    && (s.stress?.preset === undefined || s.stress.preset === 'none')
    && s.type !== 'custom'
    && !d.meshCont;
  if (exactCapable) {
    // 优先复用同状态最后一次 exact 完成 iso（含割线）——与屏幕一致
    const sig = geometryStateKey(s);
    if (d.lastExactIso && d.lastExactIso.stateSig === sig) {
      return { iso: d.lastExactIso.iso, targetPorosity: undefined };
    }
    try {
      const f = getTpmsFunction(s.type, s.customFormula || undefined);
      const { iso } = solveIsoAnalytic(f as (x: number, y: number, z: number, w: number[] | readonly number[]) => number, s.porosity / 100, s.weights, undefined, `ui:${s.type}:${s.customFormula || ''}`);
      return { iso, targetPorosity: undefined };
    } catch { /* fall through */ }
  }
  return { iso: baseIso(s), targetPorosity: s.porosity / 100 };
}

/** 设计文件对象构造（审查 #8：导出「设计文件」与「交付包」共用同一真源） */
export function buildDesignFile(s: AppState): Record<string, unknown> {
  return {
    format: 'tpms-design/1.0',
    platform: 'TPMS Explorer v1.3.0',
    savedAt: new Date().toISOString(),
    shareUrl: buildShareURL(),
    formula: s.customFormula,
    state: s,
    notCaptured: [
      ...(D().meshCont ? ['customContainerStl：自定义容器 STL 原文件不在设计文件内——导入后需重新上传容器'] : []),
      'radialGradPanel / regionPanel：径向梯度与分区面板属一次性管线设计，参数不进入 AppState/本文件（其导出走面板自身 STL 出口）',
    ],
    importHint: '工程版工具栏「导入设计」按钮选择本文件；或直接打开 shareUrl',
  };
}

/** 统一导出分发：根据格式调用对应导出器 */
export async function handleExport(fmt: string | null): Promise<void> {
  if (!fmt) return;
  await handleExportInner(fmt);
}

export async function handleExportInner(fmt: string): Promise<{ ok: boolean; verifyFail?: boolean; filename?: string; summary: string }> {
  const d = D();
  const s = getState();
  const pkgStart = fmt === 'pkg' ? { container: d.meshCont, tag: meshContTag(), signature: geometryStateKey(s), state: JSON.stringify(s) } : null;
  const base = `tpms-${s.type}-p${s.porosity}-${s.structureMode}`;
  let exportedFile = `${base}.${fmt}`;
  const needGeo = fmt === 'stl' || fmt === 'vtk' || fmt === 'cfdstl' || fmt === 'glb' || fmt === '3mf' || fmt === 'gcode' || fmt === 'pkg';
  // 导出级 HD 确保提取为 ensureExportGradeGeometry（与配图模式共享锁，2026-09-15）
  if (needGeo && !(await ensureExportGradeGeometry(s))) {
    return { ok: false, summary: '导出失败：高清几何尚未就绪' };
  }
  // 网格交付门（2026-10-24 实用性审查 #7：网页与 CLI 同一口径）：三角网格导出前独立审计
  // 三硬指标——任一非零即硬拒（与 CLI mesh 水密门一致），不触发下载。此前网页仅查
  // "结果非空"+构建期一次性非流形 toast，非流形网格仍可进入 STL/3MF 导出交付。
  // 升档重试：显示档（19+k·14）对 gyroid/diamond 系统性不足以产水密网格（gyroid 需
  // ~21+ 格/周期，R64 过/R61 拒——CLI 矩阵实证），失败先按 CLI 验证过的 32 格/周期档
  // 重建再审（min 128 = BufferPool 上界）；128 帽内仍非水密（如 diamond k5、fcks 薄壁
  // 自触族）= 该设计在可达分辨率下结构性不可产，如实拒并报最终数值。
  if (needGeo) {
    const hdRDisp = hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize);
    let a7 = auditMeshIndices(baseGeo!.attributes.position.array as Float32Array, baseGeo!.index!.array as Uint32Array);
    const bad = (x: { openEdges: number; nonManifoldEdges: number; degenTris: number }) =>
      x.openEdges !== 0 || x.nonManifoldEdges !== 0 || x.degenTris !== 0;
    if (bad(a7)) {
      const escR = Math.min(RES_CAP_HD, Math.max(hdRDisp, s.cellSize * EXPORT_ESCALATE_PER_PERIOD));
      if (escR > hdRDisp && await ensureExportGradeGeometry(s, escR)) {
        a7 = auditMeshIndices(baseGeo!.attributes.position.array as Float32Array, baseGeo!.index!.array as Uint32Array);
      }
    }
    if (bad(a7)) {
      // 【2026-12-20 适用范围】导出门矩阵只按立方体容器实测。圆柱容器的非流形边来自容器壁折痕（掐捏边），
      // 是否出现取决于等值面与网格的对齐，随分辨率不单调、不收敛（界面口径实测 gyroid k=1–5、目标 50–95%
      // 共 135 组仅 k=2 的 2 组可导出）：拦截卡按圆柱给专项说明，不套用立方体矩阵的换族/降周期建议。
      // “降低单元密度并重试”保留（降周期对圆柱有时有效）；本机 CLI 动作不提供（CLI 在 R96–R128 对圆柱
      // 实测全部未过，可产档是 R64 / R80）。
      const isCylinder = s.containerShape === 'cylinder';
      const msg = isCylinder
        ? `已阻止导出：网格未通过水密审计（开放边=${a7.openEdges} 非流形边=${a7.nonManifoldEdges} 退化面=${a7.degenTris}）——圆柱容器在容器壁折痕处产生非流形边（掐捏边），是否出现取决于等值面与网格的对齐，随分辨率不单调、不收敛；本设计在界面导出分辨率档未通过`
        : `已阻止导出：网格未通过水密审计（开放边=${a7.openEdges} 非流形边=${a7.nonManifoldEdges} 退化面=${a7.degenTris}）——该设计在导出分辨率档（含 ${EXPORT_ESCALATE_PER_PERIOD} 格/周期升档重试，≤${RES_CAP_HD}）网格表示不可靠；与 CLI 同口径拒产。可换族/降单元密度，或经 CLI mesh --resolution 96+ 导出；自定义公式可降低频率`;
      // 拦截三段式卡片（批次二 · Gemini §2 设计落地）：原因绯红→推荐琥珀→行动段；持久可行动（toast TTL 1.5s 对长拦截消息不可靠）
      // 推荐文案由 export-gate-matrix.json 实测矩阵与 RES_CAP_HD 程序化派生（队列第 4 项收口）；
      // k6_tolerance_table 与 UI 周期域 1-5 不相交（滑块/NL 钳制/schema 均 ≤5）不入运行时——2026-11-21 重估定案
      const recs = buildExportBlockRecommendations({
        type: s.type,
        cellSize: s.cellSize,
        labelOf: (t) => LABEL[t] ?? t,
        containerShape: s.containerShape,
      });
      const canStep = s.cellSize > 1;
      const actions: Array<{ label: string; run: () => void; disabled?: boolean }> = [{
        label: canStep ? `降低单元密度至 ${s.cellSize - 1} 并重试` : '已至最低单元密度——请换族',
        disabled: !canStep,
        run: () => {
          const el = document.getElementById('cell-size') as HTMLInputElement | null;
          if (!el || !canStep) return;
          el.value = String(s.cellSize - 1);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          // 竞态修复（2026-11-21）：曾 400ms 盲等后重导——降密度重建未完成时审计跑在
          // 旧网格上 → 假拒产级联（B6 实测 5→4→3→2）；awaitNextRebuild 等重建完成再导
          void (async () => {
            await d.awaitNextRebuild(90_000);
            await handleExport(fmt);
          })();
        },
      }];
      // Desktop 专属突破：浏览器 RES_CAP_HD=128 帽内不可产时，经 IPC 调仓库 CLI
      // 在 96–128 档重建并写入工程目录 exports/（Web 行为保持不变，不破坏 fix_check B6）。
      // 圆柱容器不走本机 CLI：CLI 在 R96–R128 对圆柱实测全部未过（可产档是 R64 / R80），该动作对圆柱无效。
      if (isDesktop() && !isCylinder) {
        actions.push({
          label: '本机高清引擎导出（CLI R96–R128）',
          run: () => {
            void (async () => {
              const statusEl = document.getElementById('toolchain-status');
              const setStatus = (msg: string): void => {
                if (statusEl) statusEl.textContent = msg;
                // 持久结果槽（自动化与长任务回读；toast 1.5s 会清空）
                (window as unknown as { __tpmsLastHires?: string }).__tpmsLastHires = msg;
              };
              setStatus('本机高清引擎：CLI 后台构建水密 STL 中…（R96）');
              flashToast('本机高清引擎：CLI 后台构建水密 STL 中…（R96，可继续操作界面）');
              // R1：梯度/混合透传；不支持组合 fail-closed（绝不静默均匀化）
              const adv = serializeCliAdvancedFlags(s);
              if (!adv.ok) {
                const msg = '本机高清引擎已拦截：' + adv.reason;
                setStatus(msg);
                flashToast(msg);
                return;
              }
              const cliR = 96;
              const r = await exportHighResViaCli({
                type: s.type,
                porosity: s.porosity,
                periods: s.cellSize,
                resolution: cliR,
                mode: s.structureMode,
                container: s.containerShape,
                specimenSizeMm: s.specimenSizeMm ?? undefined,
                suggestedName: `tpms-${s.type}-p${s.porosity}-k${s.cellSize}-R${cliR}.stl`,
                isoGrad: adv.isoGrad,
                hybrid: adv.hybrid,
              });
              if (r.ok) {
                const msg = `本机高清引擎已导出：${r.file ?? ''}（${r.fileBytes ?? 0} 字节，水密=${r.watertight ? '是' : '否'}）`;
                setStatus(msg);
                flashToast(msg);
                d.taskFlow.exportSig = geometryStateKey(s);
                d.refreshTaskFlow();
              } else {
                const msg = '本机高清引擎失败：' + r.summary;
                setStatus(msg);
                flashToast(msg);
              }
            })();
          },
        });
      }
      showBlockCard({
        title: '导出已拦截',
        reason: isCylinder
          ? '网格未通过水密审计——圆柱容器在容器壁折痕处产生非流形边（掐捏边），随分辨率不单调、不收敛；本设计在界面导出分辨率档未通过'
          : `网格未通过水密审计——该设计在导出分辨率档（含 ${EXPORT_ESCALATE_PER_PERIOD} 格/周期升档重试，≤${RES_CAP_HD}）网格表示不可靠；与 CLI 同口径拒产`,
        metrics: [['开放边', String(a7.openEdges)], ['非流形边', String(a7.nonManifoldEdges)], ['退化面', String(a7.degenTris)]],
        recommendations: recs,
        actions,
      });
      return { ok: false, verifyFail: true, summary: msg };
    }
  }
  const auditedGeo = baseGeo, auditedGeneration = d.buildGeneration;
  const exp = await d.loadExport();
  const gcodeMod = await d.loadGcode();
  const meshCont = d.meshCont;
  try {
    switch (fmt) {
      case 'stl': {
        // 与 btn-stl 工具栏入口共用同一 mm 缩放（wc 域 ±π → cellSize mm），两入口产物必须一致
        const stlNormals = baseGeo!.attributes.normal?.array as Float32Array | undefined;
        exportedFile = `${base}.stl`;
        exp.exportBinarySTL(baseGeo!.attributes.position.array as Float32Array, baseGeo!.index!.array as Uint32Array, exportedFile, meshCont ? meshCont.scale : effMm(getState()), stlNormals);
        break;
      }
      case 'vtk': {
        const vtkNormals = baseGeo!.attributes.normal?.array as Float32Array | undefined;
        exportedFile = `${base}.vtk`;
        exp.exportVTK(baseGeo!.attributes.position.array as Float32Array, baseGeo!.index!.array as Uint32Array, exportedFile, meshCont ? meshCont.scale : effMm(getState()), vtkNormals);
        break;
      }
      case 'glb': {
        // 彩色 GLB：携带当前顶点色（着色模式开启时）+ mm 缩放，COLOR_0 Float32
        const glbColors = (baseGeo!.getAttribute('color')?.array as Float32Array | undefined) ?? null;
        exportedFile = `${base}.glb`;
        exp.exportGLB(baseGeo!.attributes.position.array as Float32Array, baseGeo!.attributes.normal?.array as Float32Array | undefined, baseGeo!.index!.array as Uint32Array, glbColors, exportedFile, meshCont ? meshCont.scale : effMm(getState()), { type: s.type, mode: s.structureMode, porosityPct: s.porosity });
        break;
      }
      case '3mf': {
        // 工业格式：mm 尺度 + 端板/构型元数据（切片机可读自定义 metadata）
        exportedFile = `${base}.3mf`;
        exp.export3MF(baseGeo!.attributes.position.array as Float32Array, baseGeo!.index!.array as Uint32Array, exportedFile, meshCont ? meshCont.scale : effMm(getState()), {
          configName: base, porosity: s.porosity, endplateMm: s.endplateMm, structureMode: s.structureMode,
        });
        break;
      }
      case 'gcode': {
        // 原生切片引擎直出（诚实边界：单壁轮廓 + 扫描线填充，非工业全特征切片器）
        const gPos = baseGeo!.attributes.position.array as Float32Array;
        const gIdx = baseGeo!.index!.array as Uint32Array;
        const gScale = meshCont ? meshCont.scale : effMm(s);
        const mm = new Float32Array(gPos.length);
        let zMin = Infinity, zMax = -Infinity;
        for (let i = 0; i < gPos.length; i += 3) {
          const x = gPos[i] * gScale, y = gPos[i + 1] * gScale, z = gPos[i + 2] * gScale;
          mm[i] = x; mm[i + 1] = y; mm[i + 2] = z;
          if (z < zMin) zMin = z;
          if (z > zMax) zMax = z;
        }
        const gNum = (id: string, def: number, lo: number, hi: number) => {
          const v = Number((document.getElementById(id) as HTMLInputElement | null)?.value ?? def);
          return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;
        };
        const gPresetRaw = (document.getElementById('gcode-preset') as HTMLSelectElement | null)?.value ?? 'reprap';
        const gOpts = {
          layerHeightMm: gNum('gcode-layer', 0.2, 0.08, 0.32),
          lineWidthMm: gNum('gcode-line', 0.4, 0.2, 0.8),
          zMinMm: zMin, zMaxMm: zMax,
          filamentDiameterMm: 1.75,
          printerPreset: (gPresetRaw === 'bambu' || gPresetRaw === 'klipper' ? gPresetRaw : 'reprap') as 'bambu' | 'klipper' | 'reprap',
          nozzleTempC: gNum('gcode-nozzle', 210, 160, 300),
          bedTempC: gNum('gcode-bed', 60, 0, 120),
          feedrateMmMin: 1800,
        };
        const sliced = gcodeMod.sliceMesh(mm, gIdx, (gIdx.length / 3) | 0, gOpts);
        const g = gcodeMod.compileGcode(sliced.layers, sliced.modelVolumeMm3, gOpts);
        downloadText(g.gcode, `${base}.gcode`, 'text/plain');
        flashToast(`G-code ${g.layerCount} 层 · 体积偏差 ${(g.volumeError * 100).toFixed(1)}%（单壁固有 10–20%）· L${gOpts.layerHeightMm} · ${gOpts.printerPreset}`);
        break;
      }
      case 'cfdstl': {
        // CFD Multi-Patch：与 binary 同一缠绕定向约定 + mm 缩放，OpenFOAM 分块边界
        // （成功提示由函数末尾的通用 toast 统一给出，此处不再叠加）
        const cfdNormals = baseGeo!.attributes.normal?.array as Float32Array | undefined;
        exp.exportMultiSolidSTL(baseGeo!.attributes.position.array as Float32Array, baseGeo!.index!.array as Uint32Array, `${base}-cfd.stl`, meshCont ? meshCont.scale : effMm(getState()), cfdNormals);
        break;
      }
      case 'rvestl': {
        // 【v3.0 阶段 II】周期性 RVE 网格 + PBC 节点配对表：主线程独立构建
        // （wrapped 提取管线，与屏幕几何无关），STL 为开放缝合网格 + JSON 配对表
        if (s.containerShape !== 'cube' || s.structureMode === 'gradient_shell' || s.hybrid.enabled || s.endplateMm > 0
          || s.isoGrad.enabled || s.hierarchical.enabled || s.neural.enabled) {
          const msg = '周期性 RVE 需：立方体容器 + solid/shell 模式 + 关闭混合/端板/渐变等值场/分形/神经场（批十一：这些配置不在周期单胞语义内，静默导出=均匀几何冒充）';
          flashToast(msg);
          return { ok: false, summary: msg };
        }
        const rveR = 48;
        const rvePoro = resolveExportPorosity(s);
        const rveRes = buildSurface({
          type: s.type, iso: rvePoro.iso, periods: s.cellSize, resolution: rveR,
          targetPorosity: rvePoro.targetPorosity as number, weights: s.weights, structureMode: s.structureMode,
          containerShape: 'cube', thickness: s.thickness, gradientDir: s.gradientDir,
          hybrid: { ...s.hybrid, enabled: false }, customFormula: s.customFormula,
          preview: false, periodicRve: true,
          mmPerWc: effMm(s),
        });
        if (rveRes.type !== 'result' || rveRes.vertCount === 0 || !rveRes.pbcPairs) {
          const msg = '周期性 RVE 构建失败：当前参数无有效周期曲面';
          flashToast(msg);
          return { ok: false, summary: msg };
        }
        const scaleRve = effMm(s);
        exportedFile = `${base}-pbc-rve.stl`;
        exp.exportBinarySTL(rveRes.positions!, rveRes.indices!, exportedFile, scaleRve, rveRes.normals);
        const sidecar = {
          format: 'tpms-pbc-rve/1.0',
          unit: 'millimeter',
          note: 'STL 为开放缝合网格：全部开放边躺在单胞六面 (±L/2) 上，±L 配对面由 PBC 方程缝合；3×3×3 平铺内部 100% 水密',
          params: { type: s.type, structureMode: s.structureMode, periods: s.cellSize, resolution: rveR, targetPorosity: s.porosity / 100 },
          counts: { vertices: rveRes.vertCount, triangles: rveRes.triCount, solidFraction: rveRes.meshSolidFraction },
          pbc: {
            pairsX: rveRes.pbcPairs.pairsX,
            pairsY: rveRes.pbcPairs.pairsY,
            pairsZ: rveRes.pbcPairs.pairsZ,
            edgeClasses: rveRes.pbcPairs.edgeClasses,
            cornerClasses: rveRes.pbcPairs.cornerClasses,
          },
        };
        downloadText(JSON.stringify(sidecar, null, 2), `${base}-pbc-rve.json`, 'application/json');
        exportedFile = `${base}-pbc-rve.stl + .json`;
        break;
      }
      case 'inp':
      case 'ofmesh': {
        // 【v3.0 阶段 III】CAE 体网格：Abaqus C3D8 INP / OpenFOAM polyMesh（体素级）
        if (s.type === 'custom' && !s.customFormula.trim()) {
          const msg = '自定义公式为空，无法导出体网格';
          flashToast(msg);
          return { ok: false, summary: msg };
        }
        // 【2026-10-02 审查 M4】外部 STL 容器下体素类导出此前静默按 cube/cylinder
        // 体素化（与屏幕保形几何语义相悖且无提示）——违反无静默回退铁律，改 fail-closed
        if (meshCont) {
          const msg = '外部 STL 容器暂不支持体素网格导出（INP/polyMesh 为 cube/cylinder 口径）——请先移除容器或改用 STL/GLB 导出';
          flashToast(msg);
          return { ok: false, summary: msg };
        }
        // 【批十一 P1】体素模型为均匀多孔段语义（无端板覆写/混合/渐变场/分形/神经场自由度），
        // 这些配置开启时静默导出=交付几何与 INP 不对应——fail-closed（同 meshCont 先例）
        const voxUnsupported = voxelUnsupportedReasons(s);
        if (voxUnsupported.length) {
          const msg = '体网格导出暂不支持：' + voxUnsupported.join('、') + '（体素口径为基础均匀多孔段）——请关闭相关配置，或改用 STL/GLB 网格导出';
          flashToast(msg);
          return { ok: false, summary: msg };
        }
        const caeR = 40;   // 体素分辨率/轴（INP/polyMesh 共用；均衡文件体积与工程精度）
        const caePoro = resolveExportPorosity(s);
        // 【批十四 P1-01】targetPorosity 必须是有限值：exactCapable 时 caePoro 返回
        // undefined，`as number` 掩盖后体素二分 1-undefined=NaN → 全固相（评估实证
        // 75% 设计导出 64000 单元实心盒）。体素对自身离散场二分=正确口径，显式传设计值。
        const vox = exp.buildVoxelModel({
          type: s.type, periods: s.cellSize, weights: s.weights,
          structureMode: s.structureMode, containerShape: s.containerShape,
          thickness: s.thickness, targetPorosity: s.porosity / 100,
          iso: caePoro.iso, customFormula: s.customFormula,
          stress: s.stress,
        }, caeR);
        const specimen = effWidthMm(s);   // 总宽 mm（显式总宽优先；自动=cellSize mm，1 period=1 mm 约定）
        if (fmt === 'inp') {
          const eGPa = BASE_MODULUS[s.material] ?? BASE_MODULUS.tc4;
          const nu = s.material === 'polymer' ? 0.35 : s.material === 'thermal' ? 0.22 : 0.34;
          exportedFile = `${base}-voxel.inp`;
          exp.exportAbaqusInp(vox, {
            youngModulusMPa: eGPa * 1000, poisson: nu,
            nominalStrain: 0.05, specimenSizeMm: specimen,
          }, exportedFile);
          flashToast(`Abaqus INP 导出：${vox.solidCount} 个 C3D8 单元（体素 h≈${(specimen / caeR).toFixed(3)} mm）`);
        } else {
          exportedFile = `${base}-polymesh.zip`;
          exp.exportOpenfoamPolyMesh(vox, specimen, exportedFile, downloadBlob);
          flashToast('OpenFOAM polyMesh 导出：解压到 case 的 constant/polyMesh/ 即可求解');
        }
        break;
      }
      case 'caesuite': {
        // 【v4.0 阶段 III】CAE 验证脚本包：Abaqus/OpenFOAM 自动化求解脚本 + 壳 + 对比模板
        if (meshCont) {
          const msg = '外部 STL 容器暂不支持 CAE 验证套件导出（体素为 cube/cylinder 口径）';
          flashToast(msg);
          return { ok: false, summary: msg };
        }
        const suitePoro = resolveExportPorosity(s);
        // 【批十四 P1-01】同 INP/polyMesh：体素二分需有限 targetPorosity（见上）
        const voxV = exp.buildVoxelModel({
          type: s.type, periods: s.cellSize, weights: s.weights,
          structureMode: s.structureMode, containerShape: s.containerShape,
          thickness: s.thickness, targetPorosity: s.porosity / 100,
          iso: suitePoro.iso, customFormula: s.customFormula, stress: s.stress,
        }, 40);
        exportedFile = `${base}-cae-verification.zip`;
        exp.exportVerificationSuite(
          { type: s.type, solidCount: voxV.solidCount, voidCount: 40 ** 3 - voxV.solidCount },
          exportedFile,
          downloadBlob,
          effWidthMm(s),   // 【批十七 P1-06】总宽随包贯通（壳脚本缺省/runner --specimen）
        );
        break;
      }
      case 'vti': {
        if (s.type === 'custom' && !s.customFormula.trim()) {
          const msg = '自定义公式为空，无法导出体素场';
          flashToast(msg);
          return { ok: false, summary: msg };
        }
        if (meshCont) {
          const msg = '外部 STL 容器暂不支持 VTI 体素场导出（场为 cube/cylinder 口径）';
          flashToast(msg);
          return { ok: false, summary: msg };
        }
        const { field, dims } = buildVtiField(s);
        exportedFile = `${base}.vti`;
        // FieldData 携带 re-contour 所需 iso 与 mm 单位（solid 用 isoUsed，shell 类用 0）
        exp.exportVTI(field, dims, exportedFile, {
          cellSizeMm: effWidthMm(s),   // 【批十四 P1-03】物理总宽（显式优先；此前 s.cellSize 把 20mm 设计缩成 3mm）
          isoUsed: d.lastIsoUsed,
          type: s.type,
          structureMode: s.structureMode,
        });
        break;
      }
      case 'py':
      case 'm':
        // 【阶段 I】自定义公式经 AST→NumPy/MATLAB 翻译后可导出；编译失败（含 hybrid B 侧）才拦截
        if (s.type === 'custom' || (s.hybrid.enabled && s.hybrid.typeB === 'custom')) {
          try {
            getCompiledCustomFormula(s.customFormula);
          } catch (err) {
            const msg = '自定义公式无法翻译为脚本：' + (err instanceof Error ? err.message : String(err));
            flashToast(msg);
            return { ok: false, summary: msg };
          }
        }
        exportedFile = fmt === 'py' ? `${base}.py` : `${base}.m`;
        if (fmt === 'py') exp.exportPythonScript(s, exportedFile);
        else exp.exportMatlabScript(s, exportedFile);
        break;
      case 'bibtex': {
        const pos = baseGeo?.attributes.position?.array as Float32Array | undefined;
        const meshHash = pos ? hashArray(pos) : 'nogeo';
        exportedFile = `${base}.bib`;
        downloadText(exp.generateBibTeX(s, d.lastPhysicsMetrics, meshHash, buildShareURL()), exportedFile, 'text/plain');
        break;
      }
      case 'json': {
        const pos = baseGeo?.attributes.position?.array as Float32Array | undefined;
        const meshHash = pos ? hashArray(pos) : 'nogeo';
        exportedFile = `${base}.json`;
        downloadText(exp.generateJSONSidecar(s, d.lastPhysicsMetrics, meshHash, { resolution: d.lastBuildResolution, isoUsed: d.lastIsoUsed }, buildShareURL()), exportedFile, 'application/json');
        break;
      }
      case 'design': {
        exportedFile = `tpms-design-${s.type}-p${s.porosity}.json`;
        downloadText(JSON.stringify(buildDesignFile(s), null, 2), exportedFile, 'application/json');
        break;
      }
      case 'pkg': {
        const changed = () => !pkgStart || pkgStart.container !== d.meshCont || pkgStart.tag !== meshContTag()
          || pkgStart.state !== JSON.stringify(getState()) || baseGeo !== auditedGeo || auditedGeneration !== d.buildGeneration;
        if (!baseGeo?.index || changed()) throw new Error('设计或网格已变更，请重新导出交付包');
        // 【交付包 v1.0】（2026-10-24 审查"完整交付包"方向首档）：一份 ZIP = 完整设计
        // （design.json，可经「导入设计」恢复=换电脑可复现）+ 水密 STL（needGeo 门+升档
        // 已过）+ manifest 哈希链（尺寸契约/水密审计实测值/模型口径/逐文件 sha256 前 16
        // ——每个结果追到输入与版本）。文件名带时间戳：同名导出不混淆另一设计。
        const designText = JSON.stringify(buildDesignFile(s), null, 2);
        const pkgPos = baseGeo!.attributes.position.array as Float32Array;
        const pkgIdx = baseGeo!.index!.array as Uint32Array;
        const pkgNrm = baseGeo!.attributes.normal?.array as Float32Array | undefined;
        const aPkg = auditMeshIndices(pkgPos, pkgIdx);
        if (aPkg.openEdges || aPkg.nonManifoldEdges || aPkg.degenTris) throw new Error('当前网格未通过水密审计');
        const pkgScale = meshCont ? meshCont.scale : effMm(s);
        const stlBuf = exp.buildBinarySTL(pkgPos, pkgIdx, pkgScale, pkgNrm);
        const stlBytes = new Uint8Array(stlBuf);
        const enc = new TextEncoder();
        const designBytes = enc.encode(designText);
        const sha16 = async (data: ArrayBuffer | Uint8Array): Promise<string> => {
          const ab = data instanceof Uint8Array
            ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
            : data;
          const dg = await crypto.subtle.digest('SHA-256', ab);
          return [...new Uint8Array(dg)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
        };
        const manifestBase = {
          format: 'tpms-delivery/1.0',
          platform: 'TPMS Explorer v1.3.0',
          savedAt: new Date().toISOString(),
          sizeContract: {
            totalWidthMm: meshCont ? null : effWidthMm(s),
            periods: s.cellSize,
            cellSizeMm: meshCont ? null : effWidthMm(s) / s.cellSize,
            convention: meshCont
              ? '外部 STL 容器口径：几何随容器原文件毫米尺度（meshCont.scale）'
              : s.specimenSizeMm != null
                ? `UI 显式总宽：总宽=${effWidthMm(s)} mm，单胞=总宽÷周期=${(effWidthMm(s) / s.cellSize).toFixed(3)} mm（Pareto 候选、逆设计最优解与场景向导采用时写入：周期数 × 单胞 mm；界面亦可手动填写）`
                : 'UI「1 周期=1mm」：总宽=周期数 mm，单胞恒 1mm（派生=总宽÷周期）；「结构参数→试样总宽」可设任意总宽',
          },
          meshAudit: { openEdges: aPkg.openEdges, nonManifoldEdges: aPkg.nonManifoldEdges, degenTris: aPkg.degenTris, note: '交付门=与 CLI 同口径，任一非零不交付（此包已通过）' },
          modelProvenance: {
            type: s.type, structureMode: s.structureMode, containerShape: s.containerShape,
            material: s.material, resolution: d.lastBuildResolution, isoUsed: d.lastIsoUsed,
            exactSolver: d.lastBuildUsedExact, meshHash: hashArray(pkgPos),
            metrics: d.lastPhysicsMetrics ? {
              svRatio: d.lastPhysicsMetrics.svRatio, gibsonAshbyE: d.lastPhysicsMetrics.gibsonAshbyE,
              C1: d.lastPhysicsMetrics.C1, permeability_mm2: d.lastPhysicsMetrics.permeability,
            } : null,
            note: 'metrics=Gibson-Ashby 网格标定口径（gibson-ashby.ts）；inverse-design 文献带口径不同源（差~27%，2026-10-02 勘正在案）',
          },
          importHint: 'design.json 经工程版工具栏「导入设计」恢复（或打开其中 shareUrl）',
        };
        const [shaDesign, shaStl] = await Promise.all([sha16(designBytes), sha16(stlBytes)]);
        if (changed()) throw new Error('校验期间设计或网格已变更，请重新导出交付包');
        const manifest = { ...manifestBase,
          files: [
            { name: 'design.json', bytes: designBytes.byteLength, sha256_16: shaDesign },
            { name: `${base}.stl`, bytes: stlBytes.byteLength, sha256_16: shaStl },
          ],
        };
        const manifestText = JSON.stringify(manifest, null, 2);
        const zip = exp.buildStoredZip([
          { name: 'design.json', data: designBytes },
          { name: `${base}.stl`, data: stlBytes },
          { name: 'manifest.json', data: enc.encode(manifestText) },
        ]);
        const ts = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
        const zipAb = zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer;
        exportedFile = `tpms-pkg-${s.type}-p${s.porosity}-${ts}.zip`;
        downloadBlob(new Blob([zipAb], { type: 'application/zip' }), exportedFile);
        break;
      }
      default:
        return { ok: false, summary: `未知导出格式：${fmt}` };
    }
    flashToast(`已导出 ${fmt.toUpperCase()}`);
    d.taskFlow.exportSig = pkgStart?.signature ?? geometryStateKey(s);
    d.refreshTaskFlow();
    return { ok: true, filename: exportedFile, summary: `已导出 ${exportedFile}（${fmt.toUpperCase()}）` };
  } catch (err) {
    const msg = '导出失败：' + (err instanceof Error ? err.message : String(err));
    flashToast(msg);
    return { ok: false, summary: msg };
  }
}
