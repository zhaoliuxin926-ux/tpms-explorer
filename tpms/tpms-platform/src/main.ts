/**
 * TPMS Platform — 主应用入口
 * 工业级、科研可复现的 TPMS 参数化设计与分析平台。
 */

import * as THREE from 'three';
import { MeshPhysicalMaterial } from 'three';
import { initThree, type ThreeContext, type CameraPresetView } from './three-setup';
import { getState, setState, applyPreset, buildShareURL, shareFormulaDroppedLast, pushHistory, resetHistory, type AppStatePatch } from './state';
import { VALID } from './url-params';
import { initStateFromURL, parseURLParams } from './url-params';
import { WorkerBridge } from './worker/worker-bridge';
import TpmsWorker from './worker/tpms-worker.ts?worker';
import type { WorkerResponse, AppState, MaterialPreset, FrameTier, AppliedFrame, FrameGeometry } from './types';
import type { SliceAxis } from './types';
import { estimateAnisotropicStiffness, BASE_MODULUS, BASE_YIELD_STRENGTH } from './physics/gibson-ashby';
import { analyzeTortuosity3D } from './physics/tortuosity';
import { radialGradTransform, schwarzPPhase, radialGradThresholdAt } from './core/radial-grad';
import { buildRegionMesh } from './geometry/region-mesh';
import { auditMeshIndices } from './core/mesh-audit';
import { marchingTetrahedra } from './geometry/marching-tetrahedra';
import { computeVertexColors } from './geometry/vertex-coloring';
import { probeGpuAvailability } from './geometry/webgpu-evaluator';
import { analyzeSection, analyzeIslands3D } from './physics/percolation-analysis';
import { mapGeometry, manifoldConfigInWc, manifoldMinRadiusWc, DEFAULT_MANIFOLD_RADIUS_MM, MANIFOLD_RADIUS_RANGE_MM } from './core/manifold-mapping';
import type { PhysicsMetrics } from './types';
import { analyzeHierarchical } from './core/hierarchical-functions';
import { computeCrush, computeModal } from './physics/impact-energy';
import { downloadBlob } from './export/download';
import { baseIso } from './export/vti-field';
import { frameTierRank } from './geometry/geo-cache';
import { initTheme } from './ui/theme';
import { flashToast } from './ui/toast';
import { bindKeyboardShortcuts, toggleShortcutHelp } from './ui/shortcuts';
import { initGestures } from './ui/gestures';
import { DISPLAY_SCALE, hdResolution, resolveMmPerWc } from './core/units';
import type { YieldCriterionKind } from './physics/yield-surface';
import type { YieldViewer } from './viewers/yield-viewer';
import type { InverseReport, DesignTargets } from './physics/inverse-design';
import { DEFAULT_STATE } from './types';
import { BoundingBoxAnnotation } from './measure/bounding-box-annotation';
import { CaliperTool } from './measure/caliper';
import { exportSliceSVG } from './measure/svg-slice-exporter';
import { bindWizard, bindTierChrome } from './controllers/wizard-controller';
import { bindCompareLab } from './controllers/compare-controller';
import { bindReportExport } from './controllers/report-export-controller';
import './controllers/report-export-controller.css';
import { bindSidebarController, refreshTaskFlow, revealTargetForNavigation } from './controllers/sidebar-controller';
import { bindTour } from './controllers/tour-controller';
import { matchExplNeighborhood, formatExplBand, formatExtrapolation, formatFluidBand, formatPbcBand } from './core/calibrated-benchmarks';
import { registerSimController, bindPlasticityButtons } from './controllers/sim-controller';
import { bindLevelSetController } from './controllers/levelset-controller';
import { createBuildOrchestrator, type BuildBinding, type RebuildOutcome } from './controllers/build-orchestrator';
import { bindAnalysisCardHost, bindExperimentalFit, bindGalleryCard, bindManufacturingCard, bindParetoCard, bindPhononicCard, bindSimBenchCard, bindTissueCard, refreshSimBench, runManufacturing } from './controllers/analysis-cards-controller';
import { baseGeo, setBaseGeo, lastImpactStats, setLastImpactStats } from './core/app-context';
import { registerExportController, runSweep, enterFigureMode, handleExport, abortSweep, buildDesignFile } from './controllers/export-controller';
import { bindAgentController, awaitNextRebuild } from './controllers/agent-controller';
import {
  isDesktop, saveProject, openProject, setProjectDirty,
  onDesktopNavigate, onDesktopMenuSave, onDesktopProjectLoaded, markCleanAfterLoad,
  probeLocalToolchain, getCaeDaemonBaseUrl, startCaeDaemon, stopCaeDaemon,
} from './platform/runtime-adapter';
import { bindScaffoldSim, getLastMorpho } from './controllers/scaffold-sim-controller';
import { bindFileDrop } from './ui/file-drop';
import { geometryStateKey, effectiveColoring, setMeshContGetter, setFieldAvailableFn } from './core/state-helpers';
import {
  updateFormulaDisplay,
  updateTips,
  updateBadges,
  updateStructureDesc,
  showPresetCard,
  initPresetCard,
  initGlossary,
  initOnboard,
  refreshWeightUI,
  MATERIAL_LABEL,
  initTipToggle,
} from './ui-helpers';

// 重物理 / 导出桶按需加载：首屏只留重建与统计必需，按钮/导出时再取 chunk。
// 首次加载给一行 toast，避免「点了没反应」的网络等待体感。
function lazy<T>(loader: () => Promise<T>, label: string): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (!pending) {
      flashToast(`${label}加载中…`);
      pending = loader().catch((err) => {
        pending = null;
        throw err;
      });
    }
    return pending;
  };
}
const loadExport = lazy(() => import('./export'), '导出模块');
const loadExperimentalFit = lazy(() => import('./physics/experimental-fit'), '试验反演');
const loadHomogenization = lazy(() => import('./physics/homogenization'), '均质化');
const loadEquationParser = lazy(() => import('./core/equation-parser'), '公式解析');
const loadDigitalTwin = lazy(() => import('./physics/digital-twin-compression'), '数字孪生');
const loadLpbf = lazy(() => import('./physics/lpbf-thermo-mechanical'), 'LPBF 热力');
const loadYieldSurface = lazy(() => import('./physics/yield-surface'), '屈服包络');
const loadYieldViewer = lazy(() => import('./viewers/yield-viewer'), '屈服预览');
const loadPhononic = lazy(() => import('./physics/phononic-bandgap'), '声子能带');
const loadTissue = lazy(() => import('./physics/tissue-growth'), '组织长入');
const loadLevelSet = lazy(() => import('./core/levelset-optimizer'), '水平集');
const loadNeuralField = lazy(() => import('./core/neural-implicit-field'), '神经场');
const loadPlasticityColor = lazy(() => import('./physics/gpu-plasticity-webgpu'), '塑性着色');
const loadCtRecon = lazy(() => import('./geometry/ct-reconstruction'), 'CT 重构');
const loadGcode = lazy(() => import('./export/gcode-slicer'), 'G-code');

// ── 全局变量 ─────────────────────────────────────────────
let ctx: ThreeContext;
let bridge: WorkerBridge;
let meshFill: THREE.Mesh | null = null;
let meshStrut: THREE.LineSegments | null = null;
let lastPorosityEstimate = 0;
/**
 * 【2026-12-20 第三轮 T2】exact 路径的一次性割线校正不再经全局 pendingExactFix / forceExactIso 转手
 *（原实现按返回 R 登记键、却调普通 L2 重建消费：校正 iso 被丢弃，且迟到的 L2 帧覆盖高清帧）。
 * 现由结果处理器按原请求绑定（原设计、原 R、原档位、尝试次数 +1）直接派发，见 dispatchSecant。
 */
let lastMeshSolidFraction: number | null = null;
let nmWarned = false;   // 采样定理警示防刷屏：占比回落后才允许再次提示
let lastPhysicsMetrics: PhysicsMetrics | null = null;
let lastIsoUsed = 0;
// 当前 baseGeo 的构建分辨率（导出前用于判断是否需要同步升级到高清）
let lastBuildResolution = 0;
let animId: number;
let bboxAnnotation: BoundingBoxAnnotation | null = null;
let caliperTool: CaliperTool | null = null;
let rebuildTimer: ReturnType<typeof setTimeout> | null = null;
let hdUpgradeTimer: ReturnType<typeof setTimeout> | null = null;
let isFirstBuild = true;
/** 冷启动初始化完成标记：此前 scheduleRebuild 不标 projectDirty */
let appBootComplete = false;

// 材质缓存
const materialCache = new Map<string, MeshPhysicalMaterial>();

// ── 多级分形统计（v3.0 阶段 V）：双重比表面积 + 微孔连通率 ──
let hierStatsTimer: ReturnType<typeof setTimeout> | null = null;

// ── 神经拓扑状态行（v7.0 Stage I）：最近锚点 + 混合熵 ──
async function updateNeuralStatus(): Promise<void> {
  const el = document.getElementById('neural-status');
  if (!el) return;
  const s = getState();
  if (!s.neural.enabled) { el.textContent = ''; return; }
  try {
    const { sanitizeLatent, mixtureWeights, nearestExpertIndex, expertName, expertCount } = await loadNeuralField();
    const z = sanitizeLatent(s.neural.z);
    const mix = mixtureWeights(z);
    const near = nearestExpertIndex(z);
    const entropy = -mix.reduce((a, p) => a + (p > 1e-9 ? p * Math.log(p) : 0), 0);
    const atAnchor = mix[near] > 0.999;
    el.textContent = atAnchor
      ? `锚点态：${expertName(near)}（单专家快路径 · 熵 0.00）`
      : `流形插值：近 ${expertName(near)} · 混合熵 ${entropy.toFixed(2)} / ${Math.log(expertCount()).toFixed(2)}`;
  } catch {
    el.textContent = '潜在码非法（已钳制）';
  }
}
function scheduleHierarchicalStats(): void {
  if (hierStatsTimer) clearTimeout(hierStatsTimer);
  hierStatsTimer = setTimeout(() => {
    const s = getState();
    if (!s.hierarchical.enabled) return;
    try {
      const st = analyzeHierarchical({
        type: s.type, microType: s.hierarchical.microType,
        frequency: s.hierarchical.frequency, amplitude: s.hierarchical.amplitude,
        weights: s.weights, periods: s.cellSize, iso: baseIso(s), customFormula: s.customFormula,
      }, 48);
      const el = document.getElementById('hier-stats');
      if (el) {
        el.textContent = `S 总 ${(st.ssaTotal).toFixed(2)} · S 宏观 ${(st.ssaMacro).toFixed(2)} · 微孔附加 ${(st.ssaMicroAdded).toFixed(2)} · 微孔连通率 ${(st.microConnectivity * 100).toFixed(1)}%`;
      }
    } catch { /* 公式病态时静默（卡片保留旧值） */ }
  }, 400);
}

// ── WebGPU 场计算加速（v3.0 阶段 I）────────────────────────
// GPU 只接管 Surface Nets 第 2 步的 V 场填充（三角函数热循环），
// 网格化/平滑/法线仍走既有 Worker 管道；任何失败无感回退 CPU。
// seq + cacheKey 双守卫：等待 GPU 期间状态变化 ⇒ 本次作废，防旧参数覆写新状态。
let gpuUsable: boolean | null = null;   // null = 尚未探测
let gpuSeq = 0;
/** 最新一次完整构建的世代；GPU 预计算和 Worker 返回都必须匹配它。 */
let buildGeneration = 0;
let activeBuild: ({ id: number; requestKey: string; generation: number } & BuildBinding) | null = null;
/** 请求指纹对应当前画面中的几何；用于导出前识别“同分辨率但旧状态”。 */
let lastAppliedGeometryKey: string | null = null;
/**
 * 当前画面帧的完整登记（来源 + 观测量，AppliedFrame）。同设计的低档结果不得覆盖它；
 * 界面读数与导出快照都从这一份取数；状态区按它发布机器可读的帧来源与读数有效性（publishFrameStatus）。
 */
let appliedFrame: AppliedFrame | null = null;
/** 外部容器更换进行中（已选新文件、新容器尚未启用 / 失败）：期间当前容器仍生效，但导出快照视为过期 */
let meshContPending = false;
/** 最近一次导出门审计（按设计签名登记；设计变更后不再适用，读数提示自动复位） */
let lastAudit: { sig: string; status: 'passed' | 'failed'; tier: FrameTier; resolution: number } | null = null;

/**
 * 把画面帧来源与调度终态写进状态区（data-*，机器可读）：自动化据此等待明确的任务终态，
 * 并逐帧核对“低档结果未覆盖高档”。可见文案另由 updateStats / T3 状态区负责。
 */
function publishFrameStatus(): void {
  const host = document.getElementById('stat-toggle');
  if (!host) return;
  const f = appliedFrame;
  const ds = host.dataset;
  ds.buildState = buildSettled() ? 'settled' : 'busy';
  ds.frameTier = f?.tier ?? '';
  ds.frameResolution = f ? String(f.resolution) : '';
  ds.frameIso = f ? String(f.iso) : '';
  ds.frameIsoSource = f?.isoSource ?? '';
  ds.frameCorrection = f?.correction?.reason ?? '';
  ds.frameClosed = f?.meshClosed == null ? '' : String(f.meshClosed);
  ds.frameKey = f?.requestKey ?? '';
  // 【第三轮 T3】读数有效性：预览估算 / 高清计算（闭合或未闭合）/ 交付已验收 / 网格未通过审计
  const v = readingValidity();
  ds.validity = v.code;
  const chip = document.getElementById('stat-validity');
  if (chip) {
    chip.textContent = v.label;
    chip.title = v.detail;
    chip.className = 'stat-validity' + (v.cls ? ' ' + v.cls : '');
    chip.hidden = !v.label;
  }
}

/**
 * 读数有效性（非闭合几何保留观察值，但派生指标标明未验收；没有做完整审计不得显示已通过）。
 * 审计结果只对同一设计、且不低于被审计档位的帧生效——设计重新有效（改参 / 换容器）后自动回落到帧本身的闭合性。
 */
function readingValidity(): { code: string; label: string; cls: string; detail: string } {
  const f = appliedFrame;
  if (!f) return { code: 'none', label: '', cls: '', detail: '' };
  const audit = lastAudit && lastAudit.sig === f.designSig && frameTierRank(f.tier) >= frameTierRank(lastAudit.tier) ? lastAudit : null;
  const tierName = f.tier === 'preview' ? '预览档' : f.tier === 'l2' ? '中等分辨率档' : f.tier === 'hd' ? '高清档' : '交付升档';
  const src = `读数来源：${tierName} R${f.resolution}，iso ${f.iso.toFixed(6)}${f.correction?.improved ? '（同 R 一步割线校正）' : ''}`;
  if (audit && audit.status === 'failed') {
    return { code: 'audit-failed', label: '网格未通过审计（读数未验收）', cls: 'bad', detail: `${src}；导出门水密审计未通过——孔隙率、模量、渗透率为观察值，未验收` };
  }
  if (audit && audit.status === 'passed') {
    return { code: 'accepted', label: '交付已验收', cls: 'ok', detail: `${src}；网格闭合且已通过导出门水密审计` };
  }
  if (f.tier === 'preview') return { code: 'preview', label: '预览估算', cls: '', detail: `${src}；拖动中的快速估算，非正式读数` };
  if (f.meshClosed === false) {
    return { code: 'open', label: '网格未闭合（读数未验收）', cls: 'warn', detail: `${src}；网格未闭合——孔隙率、模量、渗透率为观察值，未验收；导出时按交付门独立审计` };
  }
  return { code: 'closed', label: '网格闭合（未审计）', cls: '', detail: `${src}；网格闭合，尚未经导出门审计` };
}
/** 水平集“应用”是有意保留的低分辨率派生几何，需单独允许导出。 */
let levelsetOverrideStateKey: string | null = null;

function setGpuStatusText(text: string): void {
  const el = document.getElementById('gpu-status');
  if (el) el.textContent = text;
}

/**
 * 几何缓存不包含顶点色，但 Worker 响应包含颜色，因此请求校验还要
 * 纳入当前有效着色模式。否则用户在重建防抖窗口内切换着色时，旧响应
 * 可能以相同几何键覆盖新视觉状态。
 */
/**
 * mesh 容器指纹（2026-10-02 审查 HIGH-1）：blend 与容器身份进 BuildParams 却
 * 不进 cacheKey，曾被缓存静默吞掉（拖倒角滑块/换 STL 后命中旧几何直接 return）。
 * 所有几何缓存/请求键统一拼入此指纹。
 */

/**
 * 设计文件 state 快照校验（批十一 P1，防盲信原始 JSON）：递归形状对拍 DEFAULT_STATE
 * （键存在+类型匹配，未知键/类型漂移丢弃），枚举串走 VALID 白名单，核心数值域钳制
 * 与 parseURLParams 同域。校验通过的快照以"重置默认再合并"方式应用=替换语义
 * （缺省键显式回落关闭态，导入不再继承当前页面的端板/混合/渐变等设置）。
 */
function sanitizeDesignState(raw: unknown): AppStatePatch {
  const walk = (src: unknown, defv: unknown): unknown | undefined => {
    // 【批十四 P1-02】nullable 字段（如 specimenSizeMm 默认 null）：合法输入=有限数或
    // null——按 typeof 对拍会把数值 20 当类型不匹配丢弃（评估实证：保存 20mm 导入回退 3mm）
    if (defv === null) {
      if (src === null) return null;
      if (typeof src === 'number' && Number.isFinite(src)) return src;
      return undefined;
    }
    if (typeof defv === 'object' && defv !== null && !Array.isArray(defv)) {
      if (typeof src !== 'object' || src === null || Array.isArray(src)) return undefined;
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(defv as Record<string, unknown>)) {
        const v = walk((src as Record<string, unknown>)[k], (defv as Record<string, unknown>)[k]);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    if (Array.isArray(defv)) {
      if (!Array.isArray(src) || src.length !== defv.length || !src.every(Number.isFinite)) return undefined;
      return [...src];
    }
    if (typeof src !== typeof defv) return undefined;
    return src;
  };
  const patchRaw = walk(raw, DEFAULT_STATE);
  if (typeof patchRaw !== 'object' || patchRaw === null) throw new Error('state 快照形状非法');
  const patch = patchRaw as Record<string, unknown>;
  // 枚举串白名单（对齐 parseURLParams 的 VALID 校验；非法回落默认=键删除）
  const dropIfBad = (key: string, list: readonly string[], dflt: string) => {
    if (typeof patch[key] === 'string' && !list.includes(patch[key] as string)) patch[key] = dflt;
  };
  dropIfBad('type', VALID.type, 'gyroid');
  dropIfBad('model', VALID.model, 'surface');
  dropIfBad('structureMode', VALID.structure, 'solid_network');
  dropIfBad('containerShape', VALID.container, 'cube');
  dropIfBad('material', VALID.material, 'auto');
  dropIfBad('gradientDir', VALID.gradient, 'z');
  dropIfBad('coloring', VALID.coloring, 'none');
  // 核心数值域钳制（与 parseURLParams 同域）
  const clampN = (key: string, lo: number, hi: number, dflt: number): number => {
    const v = patch[key];
    const c = typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
    patch[key] = c;
    return c;
  };
  clampN('porosity', 60, 90, 75);
  patch.cellSize = Math.round(clampN('cellSize', 1, 5, 3));
  clampN('thickness', 0.5, 2.0, 1.0);
  clampN('slice', -100, 100, 100);
  clampN('endplateMm', 0, 3.0, 0);
  if (patch.specimenSizeMm != null) clampN('specimenSizeMm', 1, 200, 3);
  // 数组域钳制（批廿一对抗审查 M-4：设计文件导入口径与 URL 面对齐——weights [0,2]、neural.z ±3，
  // 恶意 JSON 的 1e308 数组在导入面即收口，不再流入求值管线产 NaN/∞ 场）
  if (Array.isArray(patch.weights)) patch.weights = patch.weights.map((v) => Math.min(2, Math.max(0, v as number)));
  const nzPatch = patch.neural as Record<string, unknown> | undefined;
  if (nzPatch && Array.isArray(nzPatch.z)) nzPatch.z = (nzPatch.z as number[]).map((v) => Math.min(3, Math.max(-3, v)));
  return patch as AppStatePatch;
}

// ── 重建编排（P5 受控抽出 → controllers/build-orchestrator.ts）──
// 派发 / 重建调度 / Worker 回调 / 帧登记移入编排模块；共享可变状态仍留在本文件，经访问器注入
//（编排模块读写的与下方各处引用是同一份）。注入的函数须为函数声明（提升），此处接线先于任何调用。
const orchestrator = createBuildOrchestrator({
  state: {
    get gpuSeq(): number { return gpuSeq; },
    set gpuSeq(v: number) { gpuSeq = v; },
    get buildGeneration(): number { return buildGeneration; },
    set buildGeneration(v: number) { buildGeneration = v; },
    get gpuUsable(): boolean | null { return gpuUsable; },
    set gpuUsable(v: boolean | null) { gpuUsable = v; },
    get activeBuild() { return activeBuild; },
    set activeBuild(v) { activeBuild = v; },
    get appliedFrame() { return appliedFrame; },
    set appliedFrame(v) { appliedFrame = v; },
    get lastAppliedGeometryKey() { return lastAppliedGeometryKey; },
    set lastAppliedGeometryKey(v) { lastAppliedGeometryKey = v; },
    get rebuildTimer() { return rebuildTimer; },
    set rebuildTimer(v) { rebuildTimer = v; },
    get hdUpgradeTimer() { return hdUpgradeTimer; },
    set hdUpgradeTimer(v) { hdUpgradeTimer = v; },
    get isFirstBuild(): boolean { return isFirstBuild; },
    get appBootComplete(): boolean { return appBootComplete; },
    get levelsetOverrideStateKey() { return levelsetOverrideStateKey; },
    set levelsetOverrideStateKey(v) { levelsetOverrideStateKey = v; },
    get lastPorosityEstimate(): number { return lastPorosityEstimate; },
    set lastPorosityEstimate(v: number) { lastPorosityEstimate = v; },
    get lastMeshSolidFraction() { return lastMeshSolidFraction; },
    set lastMeshSolidFraction(v) { lastMeshSolidFraction = v; },
    get lastIsoUsed(): number { return lastIsoUsed; },
    set lastIsoUsed(v: number) { lastIsoUsed = v; },
    get lastBuildResolution(): number { return lastBuildResolution; },
    set lastBuildResolution(v: number) { lastBuildResolution = v; },
    get lastPhysicsMetrics() { return lastPhysicsMetrics; },
    set lastPhysicsMetrics(v) { lastPhysicsMetrics = v; },
    get nmWarned(): boolean { return nmWarned; },
    set nmWarned(v: boolean) { nmWarned = v; },
    get oneShotPreview() { return oneShotPreview; },
    set oneShotPreview(v) { oneShotPreview = v; },
    get meshCont() { return meshCont; },
    get bridge(): WorkerBridge { return bridge; },
  },
  meshSdfFor, meshContParams, currentMmPerWc, applyGeometry, schedulePercolation, scheduleMicroPhysics,
  publishFrameStatus, refreshSimBench, showEmpty, scheduleHierarchicalStats, setGpuStatusText,
});

// 同名函数声明转发：保持原函数声明的提升语义，调用点与调用时序不变。
//（dispatchFullBuild / validCachedFrame / buildRequestFor / lowerTierBlocked / dispatchSecant 只在编排模块内部互调，不再转发。）
function buildSettled(): boolean { return orchestrator.buildSettled(); }
function cacheFrame(rec: AppliedFrame, geo: FrameGeometry): void { orchestrator.cacheFrame(rec, geo); }
function restoreCachedFrameAt(s: Readonly<AppState>, R: number): boolean { return orchestrator.restoreCachedFrameAt(s, R); }
function rebuild(preview: boolean, waitForResult = false): RebuildOutcome { return orchestrator.rebuild(preview, waitForResult); }
function scheduleRebuild(preview: boolean, skipHistory = false): void { orchestrator.scheduleRebuild(preview, skipHistory); }
function scheduleHdUpgrade(): void { orchestrator.scheduleHdUpgrade(); }
function presentFrame(rec: AppliedFrame, geo: FrameGeometry, opts: { microPhysics?: boolean } = {}): void { orchestrator.presentFrame(rec, geo, opts); }
function onWorkerResult(res: WorkerResponse): void { orchestrator.onWorkerResult(res); }
function onWorkerError(err: string): void { orchestrator.onWorkerError(err); }

// 启动时探测一次可用性（仅状态条展示；真实判定仍以首次 evaluateFieldGPU 结果为准）
void probeGpuAvailability().then((ok) => {
  gpuUsable = ok;
  setGpuStatusText(ok ? 'WebGPU 可用 · 完整重建自动启用' : 'WebGPU 不可用 · CPU 管线');
});

// theme → ui/theme.ts

// ── 初始化 ─────────────────────────────────────────────
window.addEventListener('load', () => {
  // 1) URL 参数恢复（必须在 initThree 之前，避免双重建）
  const urlState = initStateFromURL();
  if (Object.keys(urlState).length > 0) {
    setState(urlState);
  }
  // URL 恢复态是本次会话的起点；后续首次撤销应回到该状态，而非编译期默认值。
  resetHistory();

  // 2) Three.js 场景
  const container = document.getElementById('canvas-container')!;
  ctx = initThree(container);

  // 3) Worker 通信桥
  bridge = new WorkerBridge(() => new TpmsWorker());
  bridge.setCallbacks(onWorkerResult, onWorkerError);

  // 4) UI 事件绑定
  bindUIEvents();

  // 5) 初始化纯 UI 层
  initGlossary();
  initOnboard();
  // 模块 C：60 秒交互式导览——仅 #btn-tour 点击或 ?tour=1 显式拉起，绝不自动弹出
  bindTour();
  initPresetCard();
  initTipToggle();
  initTheme();
  if (document.documentElement.getAttribute('data-embed') === 'harness') {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
  initGestures();

  // 6) 同步 UI 状态与文本
  const s = getState();
  // URL 参数（如 ?autoRotate=0）恢复的旋转开关需同步到 controls
  //（initThree 默认开启 autoRotate，不同步则 state 关了模型仍在转）
  ctx.controls.autoRotate = s.autoRotate;
  syncUI(s);
  updateBadges(s.type, s.model, s.material, s.structureMode);
  updateStructureDesc(s.structureMode);
  updateFormulaDisplay(s.type, s.weights, 0);
  updateTips(s.type, s.porosity, s.thickness, null);

  // 7) 初始重建
  rebuild(false);

  // 8) 启动按需渲染：任意相机变化（拖拽/缩放/自动旋转）触发重绘
  ctx.controls.addEventListener('change', requestRender);
  requestRender();

  // 冷启动初始化构建不标脏；此后用户改动才出现标题栏 *
  appBootComplete = true;
  if (window.self === window.top && new URLSearchParams(location.search).get('wizard') === '1') {
    document.getElementById('btn-wizard')?.click();
  }
});

// ── 按需渲染（P2-3，对齐单文件版方案）──────────────────────
// 空闲（无自动旋转、阻尼已静止、无交互）时彻底停止 RAF，省 GPU；
// controls.update() 返回 true（阻尼/自动旋转仍在推进）则自动续帧。
let rafScheduled = false;
/** 按需渲染暂停计数（缩略图抓取期间 >0）：requestRender 只登记不排帧，让 GPU 侧在途帧排空后再读回画布 */
let renderHold = 0;
let renderHeldPending = false;
function requestRender(): void {
  if (renderHold > 0) { renderHeldPending = true; return; }
  if (rafScheduled) return;
  rafScheduled = true;
  animId = requestAnimationFrame(renderFrame);
}
/**
 * 暂停按需渲染执行 async fn，结束后恢复：期间被拦下的渲染请求合并成恢复后的一帧。
 * 读回 WebGL 画布（缩略图抓取）前使用——见 bindCompareLab.captureThumbnail。
 */
async function withRendersHeld<T>(fn: () => Promise<T>): Promise<T> {
  if (rafScheduled) { cancelAnimationFrame(animId); rafScheduled = false; renderHeldPending = true; }
  renderHold++;
  try {
    return await fn();
  } finally {
    renderHold--;
    if (renderHold === 0 && renderHeldPending) { renderHeldPending = false; requestRender(); }
  }
}
/**
 * 等 GPU 侧在途渲染完成：WebGL2 fence 非阻塞轮询（clientWaitSync 超时 0 立即返回），
 * 主线程在等待期间保持可响应。软件渲染（SwiftShader）下一帧重光栅化是 10 s 级——直接
 * drawImage / toDataURL 读回画布会同步等 GPU 队列排空，主线程整段冻结。
 * 不支持 fence 或等待超过 timeoutMs 时直接返回（退化为同步读回，行为同修前）。
 */
async function waitForGpuIdle(renderer: THREE.WebGLRenderer, timeoutMs = 120_000): Promise<void> {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  if (!gl || typeof gl.fenceSync !== 'function' || typeof gl.clientWaitSync !== 'function') return;
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!sync) return;
  gl.flush();
  const t0 = performance.now();
  try {
    for (;;) {
      const status = gl.clientWaitSync(sync, 0, 0);
      if (status !== gl.TIMEOUT_EXPIRED && status !== gl.WAIT_FAILED) return;
      if (performance.now() - t0 > timeoutMs) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 120));
    }
  } finally {
    gl.deleteSync(sync);
  }
}
function renderFrame(): void {
  rafScheduled = false;
  const container = document.getElementById('canvas-container');
  if (document.hidden || !container || container.clientWidth <= 0 || container.clientHeight <= 0) return;
  const moving = ctx.controls.update();
  ctx.composer.render();
  if (moving) requestRender();
}

// 页面卸载时取消动画帧，避免内存泄漏
window.addEventListener('beforeunload', () => cancelAnimationFrame(animId));

// ── 动态冲击/模态统计（v4.0 阶段 IV）──────────────────────
function updateImpactStats(): void {
  const s = getState();
  const el = {
    sea: document.getElementById('stat-sea'),
    epsd: document.getElementById('stat-epsd'),
    f1: document.getElementById('stat-f1'),
  };
  try {
    const sigmaYs = BASE_YIELD_STRENGTH[s.material] ?? BASE_YIELD_STRENGTH.tc4;
    const rho = 1 - s.porosity / 100;
    const cr = computeCrush(rho, s.type, sigmaYs);
    const md = computeModal(rho, s.type, s.cellSize);
    if (el.sea) el.sea.textContent = `${cr.seaJPerG.toFixed(1)} J/g`;
    if (el.epsd) el.epsd.textContent = `${(cr.epsilonD * 100).toFixed(0)}%`;
    if (el.f1) el.f1.textContent = `${md.f1.toFixed(0)} Hz`;
  } catch {
    if (el.sea) el.sea.textContent = '—';
  }
}

// ──（P5 受控抽出 → controllers/analysis-cards-controller.ts；函数体见该模块，此处保留原位置调用）──

// ── 批五 任务流卡（审查"以任务组织入口"首档）：设计→候选→制造检查→导出→试验分析连续入口 ──
// 状态口径：③制造检查/④导出记录完成时的设计指纹（geometryStateKey=cacheKey+meshContTag），
// 显示时与当前指纹比对，设计变更即转 stale（!）——不静默冒充结果仍对当前设计有效；
// ②Pareto 是全域扫描、⑤试验反演的输入是外部试验数据，均不随当前设计参数失效，不挂指纹。
const taskFlow = { mfgSig: null as string | null, exportSig: null as string | null, paretoDone: false, expfitDone: false };

// ── 分析工具卡宿主注入（P5 受控抽出 → controllers/analysis-cards-controller.ts）：先于下方各卡的原位置调用 ──
bindAnalysisCardHost({
  taskFlow, loadExport, loadExperimentalFit, loadPhononic, loadTissue,
  loadPlasticityColor, scheduleRebuild, syncUI, getMaterial, requestRender,
  get lastIsoUsed(): number { return lastIsoUsed; },
});

bindSidebarController({ geometryStateKey, taskFlow });

bindWizard({
  checkManufacturing: runManufacturing,
  applyCandidate: (patch) => {
    setState(patch);
    syncUI(getState());
    { const sb = getState(); updateBadges(sb.type, sb.model, sb.material, sb.structureMode); }
    updateStructureDesc(getState().structureMode);
    scheduleRebuild(false);
  },
  exportPackage: () => {
    const ov = document.getElementById('wizard-overlay');
    ov?.classList.remove('show');
    // 点击导出菜单内「交付包」项——走 .xm-item handler → handleExport('pkg') 真路径
    const pkgItem = document.querySelector<HTMLElement>('.xm-item[data-export="pkg"]');
    if (pkgItem) {
      pkgItem.click();
    } else {
      void handleExport('pkg');
    }
  },
  containerShape: () => getState().containerShape,
  flashToast,
});
bindCompareLab({
  applyState: (state) => {
    const rebuilt = awaitNextRebuild();
    setState(state);
    const current = getState();
    syncUI(current);
    updateBadges(current.type, current.model, current.material, current.structureMode);
    updateStructureDesc(current.structureMode);
    scheduleRebuild(false);
    return rebuilt;
  },
  captureThumbnail: async () => {
    // 【2026-12-23 P3】读回画布前先暂停按需渲染（自转 / 渐入不再续帧）并同步下发当前几何的一帧，再用 fence 非阻塞等
    // GPU 把这一帧画完，最后才 drawImage + 异步编码。软件渲染下一帧重光栅化是 10 s 级：直接读回（toDataURL /
    // drawImage→convertToBlob 的首段同步 flush）要等 GPU 队列里积压的 2–3 帧全部画完，主线程整段冻结；
    // 真实 GPU 上 fence 立即信号，开销可忽略。页面不可见时 rAF 不触发，沿用同步渲染后直接读回。
    if (document.hidden) {
      ctx.composer.render();
    } else {
      await withRendersHeld(async () => {
        renderFrame();
        await waitForGpuIdle(ctx.renderer);
      });
    }
    const source = ctx.renderer.domElement;
    const width = 480;
    const height = Math.max(1, Math.round(width * source.height / Math.max(1, source.width)));
    let blob: Blob;
    if (typeof OffscreenCanvas !== 'undefined') {
      const offscreen = new OffscreenCanvas(width, height);
      const context = offscreen.getContext('2d');
      if (!context) throw new Error('缩略图 OffscreenCanvas 2D 不可用');
      context.drawImage(source, 0, 0, width, height);
      blob = await offscreen.convertToBlob({ type: 'image/png' });
    } else {
      const thumbnail = document.createElement('canvas');
      thumbnail.width = width;
      thumbnail.height = height;
      const context = thumbnail.getContext('2d');
      if (!context) throw new Error('缩略图 Canvas 2D 不可用');
      context.drawImage(source, 0, 0, width, height);
      blob = await new Promise<Blob>((resolve, reject) => {
        thumbnail.toBlob(
          (value) => (value ? resolve(value) : reject(new Error('缩略图 PNG 编码失败'))),
          'image/png',
        );
      });
    }
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string' && reader.result.length > 0) resolve(reader.result);
        else reject(new Error('缩略图 Data URL 为空'));
      };
      reader.onerror = () => reject(reader.error ?? new Error('缩略图编码读取失败'));
      reader.readAsDataURL(blob);
    });
  },
});
bindReportExport({
  getState,
  getMetrics: () => lastPhysicsMetrics,
  getMeasuredPorosity: () => baseGeo ? lastPorosityEstimate * 100 : null,
  getMorphology: () => {
    if (taskFlow.mfgSig !== geometryStateKey(getState())) return null;
    const m = getLastMorpho();
    return m ? {
      poreP10Um: m.poreDist.p10Mm * 1000,
      poreP50Um: m.poreDist.p50Mm * 1000,
      poreP90Um: m.poreDist.p90Mm * 1000,
      wallP10Um: m.wallDist.p10Mm * 1000,
      wallP50Um: m.wallDist.p50Mm * 1000,
      wallP90Um: m.wallDist.p90Mm * 1000,
    } : null;
  },
  captureScreenshot: () => {
    ctx.composer.render();
    const source = ctx.renderer.domElement;
    const output = document.createElement('canvas');
    output.width = Math.max(1600, source.width);
    output.height = Math.round(output.width * source.height / source.width);
    const context = output.getContext('2d');
    if (!context) throw new Error('报告截图 Canvas 2D 不可用');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, output.width, output.height);
    return output.toDataURL('image/png');
  },
  buildShareURL,
});
bindTierChrome();
registerSimController({
  requestRender,
  loadPlasticityColor,
  loadDigitalTwin,
});
bindPlasticityButtons();
bindScaffoldSim();
registerExportController({
  requestRender,
  scheduleRebuild,
  scheduleHdUpgrade,
  syncUI,
  refreshTaskFlow,
  loadExport,
  loadGcode,
  rebuild,
  onWorkerError,
  meshContParams,
  meshSdfEnsure,
  awaitNextRebuild,
  get ctx() { return ctx; },
  get bridge() { return bridge; },
  get meshCont() { return meshCont; },
  get meshContPending() { return meshContPending; },
  taskFlow,
  get rebuildTimer() { return rebuildTimer; },
  set rebuildTimer(v) { rebuildTimer = v; },
  get hdUpgradeTimer() { return hdUpgradeTimer; },
  set hdUpgradeTimer(v) { hdUpgradeTimer = v; },
  get activeBuild() { return activeBuild; },
  set activeBuild(v) { activeBuild = v; },
  get buildGeneration() { return buildGeneration; },
  set buildGeneration(v) { buildGeneration = v; },
  get gpuSeq() { return gpuSeq; },
  set gpuSeq(v) { gpuSeq = v; },
  get lastBuildResolution() { return lastBuildResolution; },
  get lastAppliedGeometryKey() { return lastAppliedGeometryKey; },
  get lastIsoUsed() { return lastIsoUsed; },
  get levelsetOverrideStateKey() { return levelsetOverrideStateKey; },
  // 【第三轮 T3】正式快照所需的帧操作：读当前帧登记 / 落屏 / 入缓存 / 从缓存恢复 / 审计结果登记
  get appliedFrame() { return appliedFrame; },
  presentFrame,
  cacheFrame,
  restoreCachedFrameAt,
  noteAudit(sig: string, status: 'passed' | 'failed', tier: FrameTier, resolution: number) {
    lastAudit = { sig, status, tier, resolution };
    publishFrameStatus();
  },
});
setMeshContGetter(() => meshCont);
setFieldAvailableFn(fieldAvailable);
bindAgentController({
  syncUI,
  scheduleRebuild,
  rebuild,
  applyGeometry,
  requestRender,
  get ctx() { return ctx; },
  get meshCont() { return meshCont; },
  meshContParams,
  loadExport,
  loadLevelSet,
  loadHomogenization,
  loadDigitalTwin,
  loadLpbf,
  loadYieldSurface,
  loadPhononic,
  loadTissue,
  loadPlasticityColor,
  sanitizeDesignState,
  get lastBuildResolution() { return lastBuildResolution; },
  set lastBuildResolution(v) { lastBuildResolution = v; },
  get lastPorosityEstimate() { return lastPorosityEstimate; },
  set lastPorosityEstimate(v) { lastPorosityEstimate = v; },
  get lastMeshSolidFraction() { return lastMeshSolidFraction; },
  set lastMeshSolidFraction(v) { lastMeshSolidFraction = v; },
  get lastIsoUsed() { return lastIsoUsed; },
  set lastIsoUsed(v) { lastIsoUsed = v; },
  get lastPhysicsMetrics() { return lastPhysicsMetrics; },
  set lastPhysicsMetrics(v) { lastPhysicsMetrics = v; },
  get lastAppliedGeometryKey() { return lastAppliedGeometryKey; },
  set lastAppliedGeometryKey(v) { lastAppliedGeometryKey = v; },
  get lastMicroTort() { return lastMicroTort; },
  set lastMicroTort(v) { lastMicroTort = v; },
  get lastMicroStiff() { return lastMicroStiff; },
  set lastMicroStiff(v) { lastMicroStiff = v; },
  get lastImpactStats() { return lastImpactStats; },
  set lastImpactStats(v) { setLastImpactStats(v); },
  get meshFill() { return meshFill; },
  set meshFill(v) { meshFill = v; },
  get rebuildTimer() { return rebuildTimer; },
  set rebuildTimer(v) { rebuildTimer = v; },
  get hdUpgradeTimer() { return hdUpgradeTimer; },
  set hdUpgradeTimer(v) { hdUpgradeTimer = v; },
  get microTimer() { return microTimer; },
  set microTimer(v) { microTimer = v; },
  get levelsetOverrideStateKey() { return levelsetOverrideStateKey; },
  set levelsetOverrideStateKey(v) { levelsetOverrideStateKey = v; },
  get bridge() { return bridge; },
  scheduleHdUpgrade,
});


// ── 批二十 CAE 仿真工作台（静态命令生成器）：设计参数→sim 管线命令链，四点共识见
//    plans/2026-10-29_批二十-仿真工作台一期.md（显式双列映射不黑盒 / 一期仅 gyroid 诚实降级）──
// ──（P5 受控抽出 → controllers/analysis-cards-controller.ts；函数体见该模块，此处保留原位置调用）──
bindSimBenchCard();

// ──（P5 受控抽出 → controllers/analysis-cards-controller.ts；函数体见该模块，此处保留原位置调用）──
bindExperimentalFit();

// ── 制造几何检查卡（2026-10-24 审查「补齐制造检查」首档：壁厚/孔喉/封闭腔/连通性）──
// 体素化走 INP 导出同款主线程 buildVoxelModel；mm 尺度=effMm（显式总宽优先，自动=1 period=1mm）。
// ──（P5 受控抽出 → controllers/analysis-cards-controller.ts；函数体见该模块，此处保留原位置调用）──
bindManufacturingCard();

// ── 多目标 Pareto 前沿探索器（2026-10-04 第二十四批）：解析代理扫 26 族 × 参数域 →
//    非支配前沿（E 力学 × κ 传质 × Sv 生物活性）→ 点击前沿点写回设计参数。
//    内核复用：paretoFront（ml-surrogate）+ forwardModel（inverse-design，与逆向求解器
//    同源公式——代理一致性由同一数学来源保证，无需独立校准）。
// ──（P5 受控抽出 → controllers/analysis-cards-controller.ts；函数体见该模块，此处保留原位置调用）──
bindParetoCard();

// ── 26 族画廊（同参数对比缩略 + 点击切族）──
// 口径：26 族统一零等值面 iso=0 + 各族默认权重（教科书形态）；桁架杆径由其默认
// 权重 w[0]=0.25 承载。逐族 buildSurface R24 同步提取 + rAF 让步分帧；
// three 离屏 128px 渲染缩略。
// ──（P5 受控抽出 → controllers/analysis-cards-controller.ts；函数体见该模块，此处保留原位置调用）──
bindGalleryCard();

// ── C5 v9.0 外部 STL 保形容器（UI 摄入：文件 → SDF → buildParams 注入）──
let meshCont: {
  ab: ArrayBuffer; sdfCache: Map<number, Float32Array>; blend: number; name: string;
  /** mm/phys（computeMeshSDF.domain.scale = 最长轴半宽 / 0.95）；mm/wc = scale / π（wc = phys × π） */
  scale: number; tris: number; volumePhys: number;
  /** 原文件字节内容指纹——缓存键身份，区分同名同三角数的不同容器 */
  hash: string;
  /** 原文件坐标系下的容器中心（mm），仅追溯用：归一化已减去中心，不声称恢复绝对配准 */
  center: [number, number, number];
  /** 原文件坐标系下的三轴跨度（mm），仅披露用 */
  extents: [number, number, number];
} | null = null;
/**
 * 生效 wc→mm 因子的唯一读取口（外部容器自带尺度优先，见 units.resolveMmPerWc）。
 * 导出、卡尺、包围盒标注、层切预览都必须经此，禁止再写 `meshCont ? meshCont.scale : effMm(s)`
 *（那正是 20 mm 容器导出成 63 mm 的来源：wc × d 而不是 wc × d/π）。
 */
function currentMmPerWc(s: Readonly<AppState> = getState()): number {
  return resolveMmPerWc(s.cellSize, s.specimenSizeMm, meshCont?.scale);
}
/** 与 currentMmPerWc 对应的 wc 域全宽（mm）：内建容器 = 试样总宽；外部容器 = 2d（容器最长轴占其中 0.95） */
function domainWidthMm(s: Readonly<AppState> = getState()): number {
  return 2 * Math.PI * currentMmPerWc(s);
}
/** B+ 专项（2026-09-13）：惰性档 SDF 一律走 Worker 异步预热——此前缓存 miss 在主线程
 * 同步 computeMeshSDF（分辨率切换/HD 升级触发新 R 档时 UI 冻结数秒，Release Notes
 * 「唯一算力边界」的残余半边）。同档并发共享一个 Promise；完成即 scheduleRebuild 重入。 */
let meshSdfSeq = 0;
const sdfEnsureJobs = new Map<number, { promise: Promise<void>; cancel: (reason: string) => void }>();
function meshSdfStatus(): HTMLElement | null {
  return document.getElementById('meshcont-status');
}
function meshSdfEnsure(R: number): Promise<void> {
  const n = R + 1;
  if (!meshCont || meshCont.sdfCache.has(n)) return Promise.resolve();
  const running = sdfEnsureJobs.get(n);
  if (running) return running.promise;
  let cancel: (reason: string) => void = () => {};
  const job = new Promise<void>((resolve, reject) => {
    const cont = meshCont; // 容器身份：容器被更换/移除后，本任务的迟到结果一律作废（过期 SDF 不得写进新容器）
    const ab = cont!.ab.slice(0); // 原始 buffer 不转移（后续档位仍可拷贝）
    const w = new Worker(new URL('./worker/meshcont-worker.ts', import.meta.url), { type: 'module' });
    const id = ++meshSdfSeq;
    const status = meshSdfStatus();
    const t0 = performance.now();
    if (status) { status.style.display = 'block'; status.textContent = '⏳ 容器 SDF R' + R + ' 档计算中 0%'; }
    // 看门狗：worker 卡死时 Promise 永不 settle 且 sdfEnsureJobs 占位——后续同档全挂。
    // 【2026-10-03 R2】与上传路径统一为活跃度看门狗：progress 在跳就重置 180s，任意
    // 文件规模自适应；真卡死=进度停更 180s 才杀（原固定 180s 对 81920 三角实测 ~230s
    // 必然误杀——CT 解剖壳普遍 10 万级三角）
    let watchdog = setTimeout(() => {
      w.terminate();
      sdfEnsureJobs.delete(n);
      if (status) status.textContent = '✗ 容器 SDF R' + R + ' 档计算超时（进度停更 180s，已终止 Worker）';
      reject(new Error(`容器 SDF R${R} 档计算超时`));
    }, 180_000);
    const feedWatchdog = () => { clearTimeout(watchdog); watchdog = setTimeout(() => {
      w.terminate();
      sdfEnsureJobs.delete(n);
      if (status) status.textContent = '✗ 容器 SDF R' + R + ' 档计算超时（进度停更 180s，已终止 Worker）';
      reject(new Error(`容器 SDF R${R} 档计算超时`));
    }, 180_000); };
    cancel = (reason: string) => { clearTimeout(watchdog); w.terminate(); reject(Object.assign(new Error(reason), { silent: true })); };
    w.onmessage = (ev: MessageEvent) => {
      const d = ev.data as { ok?: boolean; id?: number; progress?: number; sdf?: Float32Array; domain?: { scale: number }; volumePhys?: number; error?: string };
      if (d.id !== id) return;
      if (meshCont !== cont) {
        // 过期 SDF：不写缓存、不改 scale/volumePhys、不动状态行
        if (d.progress === undefined) { clearTimeout(watchdog); w.terminate(); reject(Object.assign(new Error('容器已更换：迟到的 SDF 结果作废'), { silent: true })); }
        return;
      }
      if (d.progress !== undefined) {
        feedWatchdog();
        if (status) {
          // ETA 实测外推（免标定吞吐模型）：elapsed×(1−p)/p。前 3% 单条进度噪声大不显示；
          // 秒级取 5s 步进防跳变，≥90s 报分钟量级（大 STL 升档全量可达 10 分钟级，
          // 2026-10-03 取证：裸百分比让用户无从判断该等还是该放弃）
          let eta = '';
          if (d.progress > 0.03) {
            const sec = ((performance.now() - t0) / 1000) * (1 - d.progress) / d.progress;
            eta = sec < 90 ? `（预计剩余 ~${Math.max(5, Math.round(sec / 5) * 5)}s）` : `（预计剩余 ~${Math.max(1, Math.round(sec / 60))} 分钟）`;
          }
          status.textContent = '⏳ 容器 SDF R' + R + ' 档计算中 ' + Math.round(d.progress * 100) + '%' + eta;
        }
        return;
      }
      clearTimeout(watchdog);
      w.terminate();
      sdfEnsureJobs.delete(n);
      if (!d.ok || !d.sdf || !d.domain) {
        if (status) status.textContent = '✗ ' + (d.error ?? 'SDF 计算失败');
        reject(new Error(d.error ?? 'SDF 计算失败'));
        return;
      }
      meshCont!.sdfCache.set(n, d.sdf);
      meshCont!.scale = d.domain.scale;
      meshCont!.volumePhys = d.volumePhys ?? NaN; // 协议缺失即 NaN → surface-nets 口径守卫 fail-closed
      if (status) status.textContent = '✓ ' + meshCont!.name + '（R' + R + ' 档就绪）';
      resolve();
    };
    w.onerror = (e) => {
      clearTimeout(watchdog);
      w.terminate();
      sdfEnsureJobs.delete(n);
      reject(new Error('SDF Worker 加载失败：' + e.message));
    };
    w.postMessage({ ab, n, id }, [ab]); // ab 是 slice 副本，可 transfer；meshCont.ab 保留
  });
  sdfEnsureJobs.set(n, { promise: job, cancel: (reason: string) => cancel(reason) });
  return job;
}
/** 更换 / 移除容器时调用：终止在途 SDF 任务并清空登记，迟到结果不再写入新容器 */
function meshSdfCancelAll(reason: string): void {
  for (const j of sdfEnsureJobs.values()) j.cancel(reason);
  sdfEnsureJobs.clear();
}
/**
 * SDF 降档重采样：【2026-10-03 S2 实测】每个新 R 档全量重算 O(采样×三角)——82k 三角
 * STL 拖一下 cellSize 等 103s。改为：上传时的 HD 档 SDF 算一次，更小档（l2/预览）
 * 三线性降采样瞬时供给。误差口径（球面 SDF 63³→50³ 离线对拍实测）：maxErr≈1.7×目标
 * 格距（三线性+Lipschitz 场的盒半对角级），与该档直接全量计算的表面定位固有精度
 * （±1 格距级）工程等价；升档（R>R0）仍走 Worker 全量，不引入上采样失真。
 */
function meshSdfResampleFrom(n: number): Float32Array | null {
  if (!meshCont) return null;
  if (meshCont.sdfCache.has(n)) return meshCont.sdfCache.get(n) ?? null;
  let srcN = -1;
  for (const k of meshCont.sdfCache.keys()) if (k >= n && k > srcN) srcN = k;
  if (srcN < 0) return null;
  const src = meshCont.sdfCache.get(srcN)!;
  const out = new Float32Array(n * n * n);
  const ratio = (srcN - 1) / (n - 1);
  for (let z = 0; z < n; z++) {
    const zs = Math.min(srcN - 2, z * ratio), z0 = Math.floor(zs), fz = zs - z0;
    for (let y = 0; y < n; y++) {
      const ys = Math.min(srcN - 2, y * ratio), y0 = Math.floor(ys), fy = ys - y0;
      const base = (z * n + y) * n;
      for (let x = 0; x < n; x++) {
        const xs = Math.min(srcN - 2, x * ratio), x0 = Math.floor(xs), fx = xs - x0;
        const i000 = (z0 * srcN + y0) * srcN + x0;
        const c00 = src[i000] + (src[i000 + 1] - src[i000]) * fx;
        const c01 = src[i000 + srcN] + (src[i000 + srcN + 1] - src[i000 + srcN]) * fx;
        const c10 = src[i000 + srcN * srcN] + (src[i000 + srcN * srcN + 1] - src[i000 + srcN * srcN]) * fx;
        const c11 = src[i000 + srcN * srcN + srcN] + (src[i000 + srcN * srcN + srcN + 1] - src[i000 + srcN * srcN + srcN]) * fx;
        out[base + x] = (c00 + (c01 - c00) * fy) + ((c10 + (c11 - c10) * fy) - (c00 + (c01 - c00) * fy)) * fz;
      }
    }
  }
  meshCont.sdfCache.set(n, out);
  return out;
}
function meshSdfFor(R: number): Float32Array | null {
  if (!meshCont) return null;
  const n = R + 1;
  const sdf = meshSdfResampleFrom(n);
  if (!sdf) {
    // 缓存 miss（无更大档可降采样）：触发异步预热，完成后重入重建——绝不主线程同步算（冻结源）
    meshSdfEnsure(R)
      .then(() => scheduleRebuild(false))
      .catch((e) => { if (!(e instanceof Error && (e as Error & { silent?: boolean }).silent)) flashToast('失败：' + (e instanceof Error ? e.message : String(e))); });
    return null;
  }
  return sdf;
}
function meshContParams(R: number): { containerMeshSdf?: Float32Array; containerBlend?: number; containerVolumePhys?: number; containerMmPerPhys?: number } {
  if (!meshCont) return {};
  const sdf = meshSdfFor(R);
  // containerMmPerPhys：容器原始尺度必须随 SDF 一起下发给构建（缺它 buildSurface fail-closed）
  return sdf ? { containerMeshSdf: sdf, containerBlend: meshCont!.blend, containerVolumePhys: meshCont!.volumePhys, containerMmPerPhys: meshCont!.scale } : {};
}
function bindMeshContainer(): void {
  const fileInput = document.getElementById('meshcont-file') as HTMLInputElement | null;
  const status = document.getElementById('meshcont-status') as HTMLElement | null;
  const blendEl = document.getElementById('meshcont-blend') as HTMLInputElement | null;
  const blendVal = document.getElementById('meshcont-blend-value') as HTMLElement | null;
  const removeBtn = document.getElementById('meshcont-remove') as HTMLButtonElement | null;
  if (!fileInput || !status || !blendEl || !blendVal) return;
  // 【SDF Worker 化】上传路径 HD 档预热移入 Worker（主线程曾同步 61s@12k 三角——大 STL 分钟级冻结）；
  // 成功后 Transferable 回传零拷贝入缓存并触发重建；非水密等 fail-closed 经 worker 协议结构化回传。
  let meshcontW: Worker | null = null;
  let meshcontWId = 0;
  // 快速连续选文件：FileReader 完成序 ≠ 选择序——用 seq 保证「后选的赢」
  let meshcontLoadSeq = 0;
  const load = (f: File): void => {
    const myLoad = ++meshcontLoadSeq;
    meshContPending = true;
    const rd = new FileReader();
    rd.onload = () => {
      if (myLoad !== meshcontLoadSeq) return; // 已被更新的上传取代
      const ab = rd.result as ArrayBuffer;
      const s0 = getState();
      const R0 = hdResolution(s0.type, s0.structureMode, s0.gradientDir, s0.cellSize);
      status.style.display = 'block';
      status.textContent = '⏳ ' + f.name + ' SDF 计算中（Worker，' + (R0 + 1) + '³ 网格）—— 大网格约需数十秒，期间界面可正常操作';
      if (meshcontW) meshcontW.terminate();
      meshcontW = new Worker(new URL('./worker/meshcont-worker.ts', import.meta.url), { type: 'module' });
      const myId = ++meshcontWId;
      // 【2026-10-03 R2 实测修正】固定 180s 对真实规模 STL 是硬墙（81920 三角 @62³ 实测
      // ~230s+，CT 解剖壳更大）——改活跃度看门狗：每条 progress 消息重置 180s 计时，
      // 进度在跳就永不大限（任意文件规模自适应）；真卡死=进度停更 180s 才杀
      let upWatchdog = setTimeout(() => {
        if (myLoad !== meshcontLoadSeq) return;
        meshcontW?.terminate(); meshcontW = null;
        meshContPending = false;
        status.textContent = '✗ ' + f.name + ' SDF 计算超时（进度停更 180s，已终止 Worker）';
      }, 180_000);
      const feedWatchdog = () => { clearTimeout(upWatchdog); upWatchdog = setTimeout(() => {
        if (myLoad !== meshcontLoadSeq) return;
        meshcontW?.terminate(); meshcontW = null;
        meshContPending = false;
        status.textContent = '✗ ' + f.name + ' SDF 计算超时（进度停更 180s，已终止 Worker）';
      }, 180_000); };
      meshcontW.onmessage = (ev: MessageEvent) => {
        const d = ev.data as { ok: boolean; id: number; progress?: number; sdf?: Float32Array; domain?: { scale: number; cx: number; cy: number; cz: number; extentsMm?: [number, number, number] }; check?: { tris: number }; volumePhys?: number; hash?: string; error?: string };
        if (d.id !== myId) return;
        // B+ 协议 v2：进度消息不终结 Worker（最终消息无 progress 字段）
        if (d.progress !== undefined) {
          feedWatchdog();
          status.textContent = '⏳ ' + f.name + ' SDF 计算中 ' + Math.round(d.progress * 100) + '%（Worker，' + (R0 + 1) + '³ 网格）';
          return;
        }
        clearTimeout(upWatchdog);
        meshcontW?.terminate(); meshcontW = null;
        if (!d.ok || !d.sdf || !d.domain) {
          status.textContent = '✗ ' + (d.error ?? 'SDF 计算失败');
          meshContPending = false;
          return;
        }
        meshSdfCancelAll('容器已更换'); // 旧容器的在途 SDF 任务作废
        meshCont = { ab, sdfCache: new Map([[R0 + 1, d.sdf]]), blend: meshCont?.blend ?? 0, name: f.name, scale: d.domain.scale, tris: d.check?.tris ?? 0, volumePhys: d.volumePhys ?? NaN, hash: d.hash ?? '', center: [d.domain.cx ?? 0, d.domain.cy ?? 0, d.domain.cz ?? 0], extents: d.domain.extentsMm ?? [d.domain.scale * 1.9, d.domain.scale * 1.9, d.domain.scale * 1.9] };
        const volMm3 = meshCont.volumePhys * Math.pow(meshCont.scale, 3);
        // 尺寸以原文件毫米为准（三轴跨度 = AABB 外形尺寸），不是计算域全宽 2d
        status.textContent = '✓ ' + f.name + '（' + (d.check?.tris ?? 0).toLocaleString() + ' 三角，外形 ' + meshCont.extents.map((v) => v.toFixed(2)).join(' × ') + ' mm，容器体积 ' + (Number.isFinite(volMm3) ? volMm3.toFixed(1) : '无效') + ' mm³，尺寸以原文件毫米为准）已启用 —— 重建中';
        meshContPending = false;
        if (removeBtn) removeBtn.hidden = false;
        if (getState().endplateMm > 0) { setState({ endplateMm: 0 }); flashToast('STL 容器与端板互斥：端板已禁用'); }
        scheduleRebuild(false);
      };
      meshcontW.onerror = (e) => {
        clearTimeout(upWatchdog);
        meshcontW?.terminate(); meshcontW = null;
        meshContPending = false;
        status.textContent = '✗ Worker 失败：' + (e.message ?? '未知');
      };
      const abForW = ab.slice(0); // 单一副本：消息体与 transfer 列表必须同对象（曾用两次 slice 生成不同副本——transfer 失效且多拷贝）
      meshcontW.postMessage({ ab: abForW, n: R0 + 1, id: myId }, [abForW]);
    };
    rd.readAsArrayBuffer(f);
  };
  fileInput.addEventListener("change", () => { const f = fileInput.files?.[0]; if (f) load(f); });
  fileInput.addEventListener("dragover", (ev) => ev.preventDefault());
  fileInput.addEventListener("drop", (ev) => { ev.preventDefault(); const f = ev.dataTransfer?.files?.[0]; if (f) load(f); });
  blendEl.addEventListener("input", () => {
    if (!meshCont) return;
    meshCont.blend = Number(blendEl.value);
    blendVal.textContent = meshCont.blend.toFixed(2);
    scheduleRebuild(false);
  });
  // 【2026-12-20 第三轮】移除容器：此前唯一清除点是「导入设计」的替换语义，用户无法主动回到普通尺寸规则。
  // 移除后外部容器不再继承任何显式总宽——尺寸回到「周期数 / 显式总宽」规则（与加载前完全一致）。
  removeBtn?.addEventListener("click", () => {
    if (!meshCont) return;
    meshcontLoadSeq++; // 作废在途上传
    meshContPending = false;
    meshcontW?.terminate(); meshcontW = null;
    meshSdfCancelAll('容器已移除');
    meshCont = null;
    status.style.display = 'block';
    status.textContent = '已移除外部容器：尺寸回到「周期数 / 显式总宽」规则';
    removeBtn.hidden = true;
    blendEl.value = '0'; blendVal.textContent = '0.00';
    scheduleRebuild(false);
    scheduleHdUpgrade();
  });
}
bindMeshContainer();

// ── 【战役三】直接层切预览（扫描线区间法 · UI 感知层）────────────────
// 一次性预计算全部层（directSlice 纯计算 ~百 ms 量级），Z 滑块只做渲染选层零重复计算；
// 容器跟随构型（cube/cylinder/外部 STL 共用 meshCont SDF）；渲染口径与 CLI slice 完全同源。
let slicePrev: import('./export/direct-slicer').DirectSliceResult | null = null;
function renderSlicePreview(): void {
  const cv = document.getElementById('slicepv-canvas') as HTMLCanvasElement | null;
  const zVal = document.getElementById('slicepv-z-value') as HTMLElement | null;
  const info = document.getElementById('slicepv-info') as HTMLElement | null;
  const slider = document.getElementById('slicepv-z') as HTMLInputElement | null;
  if (!cv || !slicePrev || !zVal || !info || !slider) return;
  const k = Math.min(slicePrev.layers.length - 1, Math.max(0, Number(slider.value)));
  const l = slicePrev.layers[k];
  const size = slicePrev.layers[0] ? getState().cellSize : 1; // 试样全宽 mm（periods）
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, cv.width, cv.height);
  const half = cv.width / 2;
  const mm = cv.width / size; // mm → px
  // 固相填充带（浅）+ 扫描向量（深）
  ctx.fillStyle = 'rgba(148,163,184,0.55)';
  const rowH = size / l.nRows;
  for (const { y, iv } of l.rows) {
    const yTop = size / 2 - (y * rowH + rowH); // canvas y 向下
    for (const [s0, e0] of iv) {
      const x1 = (s0 / l.nRows) * size - size / 2;
      ctx.fillRect(half + x1 * mm, half + yTop * mm, (e0 - s0) / l.nRows * size * mm, rowH * mm + 0.5);
    }
  }
  ctx.strokeStyle = 'rgba(15,23,42,0.9)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const { y, iv } of l.rows) {
    const ym = half + (size / 2 - (y + 0.5) * rowH) * mm;
    for (const [s0, e0] of iv) {
      const x1 = half + ((s0 / l.nRows) * size - size / 2) * mm;
      const x2 = half + ((e0 / l.nRows) * size - size / 2) * mm;
      ctx.moveTo(x1, ym); ctx.lineTo(x2, ym);
    }
  }
  ctx.stroke();
  zVal.textContent = `第 ${k + 1}/${slicePrev.layers.length} 层 · z=${l.z.toFixed(2)}mm`;
  info.textContent = `净面积 ${l.netArea.toFixed(2)}mm²`;
}
function bindSlicePreview(): void {
  const gen = document.getElementById('slicepv-gen') as HTMLButtonElement | null;
  const slider = document.getElementById('slicepv-z') as HTMLInputElement | null;
  const status = document.getElementById('slicepv-status') as HTMLElement | null;
  if (!gen || !slider || !status) return;
  gen.addEventListener('click', async () => {
    const s = getState();
    // 守卫必须在动态 import 之前：shell 点击不应触发 chunk 加载，也不应残留上一轮「就绪」
    if (s.structureMode !== 'solid_network') {
      flashToast('直接层切预览仅支持 solid_network（与 CLI slice 同语义）');
      status.textContent = '仅 solid_network 模式可层切（当前 ' + s.structureMode + '）';
      slicePrev = null;
      slider.disabled = true;
      return;
    }
    const { buildVoxelModel, directSlice } = await loadExport();
    status.textContent = '⏳ 层切计算中（隐式场扫描线区间法）…';
    // 异步一拍：让状态行先渲染（计算为百 ms 级同步，避免视觉冻结感）
    void (async () => {
      try {
        const R = 64;
        const useMesh = meshCont !== null;
        const vox = buildVoxelModel({
          type: s.type, periods: s.cellSize, weights: s.weights, structureMode: s.structureMode,
          containerShape: useMesh ? 'cube' : s.containerShape, thickness: s.thickness,
          targetPorosity: s.porosity / 100, iso: 0, customFormula: s.type === 'custom' ? s.customFormula : '',
          containerSdf: useMesh ? (meshSdfFor(R) ?? undefined) : undefined,
        }, R);
        // wc 域全宽 → mm：外部容器 = 2d（容器最长轴 1.9d），内建容器 = 试样总宽（此前恒传 periods，显式总宽下层切 mm 口径失真）
        const res = directSlice(vox, 120, domainWidthMm(s), {
          containerShape: useMesh ? 'mesh' : s.containerShape,
          containerSdf: useMesh ? (meshSdfFor(R) ?? undefined) : undefined,
        });
        slicePrev = res;
        slider.disabled = false;
        slider.max = String(res.layers.length - 1);
        renderSlicePreview();
        status.textContent = `✓ ${res.layers.length} 层就绪 · 层高 ${res.layerHeightMm.toFixed(3)}mm · 总体积 ${res.volumeMm3.toFixed(2)}mm³（${useMesh ? '外部 STL 容器' : s.containerShape} 裁剪）——拖动层位滑块查看断面`;
      } catch (e) {
        slicePrev = null;
        slider.disabled = true;
        status.textContent = '✗ ' + (e instanceof Error ? e.message : String(e));
      }
    })();
  });
  slider.addEventListener('input', renderSlicePreview);
}
bindSlicePreview();

// ── 【M(r) 度规梯度构型】radial-grad 预览与导出（MT 提取器管线，2026-09-15）──
// 与 CLI `mesh --radial-grad` 完全同源：radialGradTransform 坐标映射 + 平方壳场
// max(P²−C², r1²−rb², |Z|−rb) + Marching Tetrahedra + δ=1e-6 顶点焊接 + 自环过滤。
// surface-nets 在该场上 |P|² 折痕结构性非流形（战役 B 定案）——预览/导出均走 MT。
// 一次性预览卡（层切卡同模式）：不进 rebuild 状态机、不写 URL/缓存。
// B5 真机体验：活跃一次性预览登记——常规重建接管时 toast 显式告知（此前静默冲掉，仅状态行小字提及）
let oneShotPreview: 'radial-grad' | 'region' | null = null;
const RG_TB_TABLE: Record<string, number> = { '1.25': 0.278, '1.5': 0.322, '1.75': 0.345, '2': 0.370 };
interface RadialGradBuild {
  positions: Float32Array; normals: Float32Array; indices: Uint32Array; triCount: number;
  porosity: number; scaleMm: number;
}
function runRadialGradPipeline(K: number, ta: number, tb: number, sizeMm: number, R: number): RadialGradBuild {
  const voxPerWall = (ta * R) / sizeMm;
  if (voxPerWall < 2) throw new Error(`壁厚体素数不足（ta·R/周期=${voxPerWall.toFixed(2)} < 2）——亚体素壁必致非流形；增 ta 或降周期`);
  const h = 0.5 / R, rb = 1 - h;                 // clip 半格内移（CLI 同款：边界 corner 恒负防贴角退化）
  const Ln = 2 / sizeMm;
  const rc = { K, sizeMm, taMm: ta, tbMm: K === 1 ? ta : tb };
  const field = (X: number, Y: number, Z: number) => {
    const [x2, y2, z2] = radialGradTransform(X, Y, Z, K);
    const P = schwarzPPhase(x2, y2, z2, Ln);
    const C = radialGradThresholdAt(X, Y, rc, sizeMm);
    const r1 = Math.hypot(X, Y);
    return Math.max(P * P - C * C, r1 * r1 - rb * rb, Math.abs(Z) - rb);
  };
  const mt = marchingTetrahedra(field, R);
  // δ=1e-6 顶点量化焊接 + 自环过滤（CLI mesh 同款——等值面贴角近重合顶点收编）
  {
    const Pm = mt.positions, D = 1e6;
    const weldMap = new Map<string, number>();
    const remap = new Int32Array(Pm.length / 3);
    let wCount = 0;
    for (let v = 0; v < remap.length; v++) {
      const k = Math.round(Pm[v * 3] * D) + ',' + Math.round(Pm[v * 3 + 1] * D) + ',' + Math.round(Pm[v * 3 + 2] * D);
      let id = weldMap.get(k);
      if (id === undefined) { id = wCount++; weldMap.set(k, id); }
      remap[v] = id;
    }
    const keep: number[] = [];
    for (let t = 0; t < mt.indices.length; t += 3) {
      const a = remap[mt.indices[t]], b = remap[mt.indices[t + 1]], c = remap[mt.indices[t + 2]];
      if (a === b || b === c || a === c) continue;
      keep.push(mt.indices[t], mt.indices[t + 1], mt.indices[t + 2]);
    }
    mt.indices = Uint32Array.from(keep);
    mt.triCount = keep.length / 3;
  }
  let vol6 = 0;
  const Pp = mt.positions, Ii = mt.indices;
  for (let t = 0; t < Ii.length; t += 3) {
    const i0 = Ii[t] * 3, i1 = Ii[t + 1] * 3, i2 = Ii[t + 2] * 3;
    vol6 += Pp[i0] * (Pp[i1 + 1] * Pp[i2 + 2] - Pp[i1 + 2] * Pp[i2 + 1])
      + Pp[i0 + 1] * (Pp[i1 + 2] * Pp[i2] - Pp[i1] * Pp[i2 + 2])
      + Pp[i0 + 2] * (Pp[i1] * Pp[i2 + 1] - Pp[i1 + 1] * Pp[i2]);
  }
  const volN = Math.abs(vol6) / 6;
  return {
    positions: mt.positions, normals: mt.normals, indices: mt.indices, triCount: mt.triCount,
    porosity: Math.max(0, Math.min(1, 1 - volN / (2 * Math.PI))),  // 圆柱包络（归一域 2π）
    scaleMm: sizeMm / 2,                                          // 归一域 [-1,1] 全宽 = sizeMm
  };
}
/** 边配对水密审计（UI 导出 fail-closed——红队 B m5：CLI 有 auditMeshIndices 门，UI 侧补齐；
 * 数值键 a*2^19+b（双精度 53 位安全），80 万三角 ~1-2s 主线程，导出路径已有数秒等待） */
function auditRadialMeshInline(indices: Uint32Array): { open: number; nm: number } {
  const edge = new Map<number, { c: number; d: number }>();
  for (let t = 0; t < indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = indices[t + e], b = indices[t + (e + 1) % 3];
      if (a === b) continue;
      const k = a < b ? a * 524288 + b : b * 524288 + a;
      const rec = edge.get(k);
      if (rec === undefined) edge.set(k, { c: 1, d: a < b ? 1 : 2 });
      else { rec.c++; rec.d |= a < b ? 1 : 2; }
    }
  }
  let open = 0, nm = 0;
  for (const rec of edge.values()) {
    if (rec.c === 1) open++;
    else if (rec.c > 2) nm++;
  }
  return { open, nm };
}

function bindRadialGradCard(): void {
  const kS = document.getElementById('rg-k') as HTMLInputElement | null;
  const taS = document.getElementById('rg-ta') as HTMLInputElement | null;
  const tbS = document.getElementById('rg-tb') as HTMLInputElement | null;
  const kV = document.getElementById('rg-k-value') as HTMLElement | null;
  const taV = document.getElementById('rg-ta-value') as HTMLElement | null;
  const tbV = document.getElementById('rg-tb-value') as HTMLElement | null;
  const info = document.getElementById('rg-info') as HTMLElement | null;
  const gen = document.getElementById('rg-gen') as HTMLButtonElement | null;
  const exp = document.getElementById('rg-export') as HTMLButtonElement | null;
  const status = document.getElementById('rg-status') as HTMLElement | null;
  if (!kS || !taS || !tbS || !kV || !taV || !tbV || !info || !gen || !exp || !status) return;
  const syncLabels = () => {
    const K = Number(kS.value);
    if (K === 1) { tbS.disabled = true; tbS.value = taS.value; }   // K=1 均匀分支 tb 不参与
    else { tbS.disabled = false; if (tbS.dataset.auto !== '0') tbS.value = String(RG_TB_TABLE[String(K)] ?? 0.3); }
    kV.textContent = String(K); taV.textContent = Number(taS.value).toFixed(2); tbV.textContent = Number(tbS.value).toFixed(2);
    info.textContent = `K=${K}`;
  };
  kS.addEventListener('input', () => { tbS.dataset.auto = '1'; syncLabels(); });
  taS.addEventListener('input', syncLabels);
  tbS.addEventListener('input', () => { tbS.dataset.auto = '0'; syncLabels(); });
  syncLabels();
  const guard = (): boolean => {
    const s = getState();
    // 拦截时同时写 status（toast 有 TTL，慢跑者上不可靠；status 持久可作测试实证）
    const block = (msg: string): false => { flashToast(msg); status.textContent = '✗ ' + msg; return false; };
    if (s.type !== 'schwarz') return block('radial-grad 须 Schwarz P 曲面（论文口径，与 CLI 同守卫）');
    if (s.structureMode !== 'solid_network') return block('radial-grad 须 solid_network 模式');
    if (s.containerShape !== 'cube') return block('radial-grad 须 cube 容器（立方采样域 + 场内圆柱裁剪）');
    if (meshCont) return block('radial-grad 与外部 STL 容器互斥（归一化域即映射域）');
    // 红队 B MAJOR-1 补连：CLI 互斥守卫全集（tpms.mjs 同语义）——开启时静默放行
    // 会产出与主视图状态语义矛盾的 MT 几何（「无静默回退」铁律）
    if (s.isoGrad.enabled) return block('radial-grad 与渐变等值场互斥（径向阈值场已由 C(r) 承担）');
    if (s.hybrid.enabled) return block('radial-grad 与混合场互斥');
    // 红队 B MINOR-3：manifold warp 开启时预览会被 warp 而导出走独立管线不会——所见≠所导，拒绝
    if (s.manifold.kind !== 'identity') return block('radial-grad 与非欧映射互斥（预览会被 warp 而导出不会）');
    return true;
  };
  gen.addEventListener('click', () => {
    if (!guard()) return;
    const s = getState();
    status.textContent = '⏳ MT 提取中（Marching Tetrahedra，R=48）…';
    setTimeout(() => {
      try {
        // 使 pending 常规重建失效（导出 HD 锁同语义）：否则后到的 worker 响应
        // 会用普通 schwarz 几何覆盖刚生成的 MT 预览（竞态实测 94.0k≠192k 实锤）
        if (rebuildTimer) { clearTimeout(rebuildTimer); rebuildTimer = null; }
        if (hdUpgradeTimer) { clearTimeout(hdUpgradeTimer); hdUpgradeTimer = null; }
        bridge.invalidate();
        activeBuild = null;
        appliedFrame = null;
        buildGeneration++;
        const res = runRadialGradPipeline(Number(kS.value), Number(taS.value), Number(tbS.value), s.cellSize, 48);
        // 预览视觉归一：MT 归一域 ±1 → 主视图 wc 域 ±π 尺度（导出走独立管线，不受影响）
        const scaled = res.positions.map((v) => v * Math.PI) as Float32Array;
        const scaledN = res.normals; // 法线方向不受均匀缩放影响
        applyGeometry(scaled, scaledN, res.indices, scaled.length / 3, res.triCount);
        oneShotPreview = 'radial-grad';
        status.textContent = `✓ K=${kS.value} · ${res.triCount.toLocaleString()} 三角 · 实测孔隙率 ${(res.porosity * 100).toFixed(1)}%（圆柱包络）——预览为一次性视图，改动参数后常规重建即恢复`;
      } catch (e) {
        status.textContent = '✗ ' + (e instanceof Error ? e.message : String(e));
      }
    }, 30);
  });
  exp.addEventListener('click', async () => {
    if (!guard()) return;
    const s = getState();
    status.textContent = '⏳ HD MT 提取中（R=96，可能数秒）…';
    setTimeout(async () => {
      try {
        const res = runRadialGradPipeline(Number(kS.value), Number(taS.value), Number(tbS.value), s.cellSize, 96);
        const audit = auditRadialMeshInline(res.indices);
        if (audit.open > 0 || audit.nm > 0) {
          status.textContent = `✗ 水密审计拒绝（open=${audit.open} nm=${audit.nm}）——STL 不导出，与 CLI 水密门同标准`; 
          return;
        }
        const { exportBinarySTL } = await loadExport();
        exportBinarySTL(res.positions, res.indices, `tpms-radial-grad-K${kS.value}-ta${taS.value}-tb${Number(tbS.value).toFixed(3)}-c${s.cellSize}.stl`, res.scaleMm, res.normals);
        status.textContent = `✓ STL 已导出（HD R=96 · ${res.triCount.toLocaleString()} 三角 · 孔隙率 ${(res.porosity * 100).toFixed(1)}% · 直径 ${s.cellSize}mm）`;
      } catch (e) {
        status.textContent = '✗ ' + (e instanceof Error ? e.message : String(e));
      }
    }, 30);
  });
}
bindRadialGradCard();

// ── 径向双族分区：Web 预览及导出使用与 CLI 相同的几何内核 ──
const REGION_UI_TYPES = ['gyroid', 'diamond', 'schwarz', 'neovius', 'iwp', 'frd', 'lidinoid', 'octo', 'karcher', 'gprime', 'dp', 'dd', 'dg'] as const;

function bindRegionCard(): void {
  const innerSel = document.getElementById('rgn-inner') as HTMLSelectElement | null;
  const rS = document.getElementById('rgn-r') as HTMLInputElement | null;
  const bS = document.getElementById('rgn-blend') as HTMLInputElement | null;
  const rV = document.getElementById('rgn-r-value') as HTMLElement | null;
  const bV = document.getElementById('rgn-blend-value') as HTMLElement | null;
  const info = document.getElementById('rgn-info') as HTMLElement | null;
  const gen = document.getElementById('rgn-gen') as HTMLButtonElement | null;
  const exp = document.getElementById('rgn-export') as HTMLButtonElement | null;
  const status = document.getElementById('rgn-status') as HTMLElement | null;
  if (!innerSel || !rS || !bS || !rV || !bV || !info || !gen || !exp || !status) return;
  for (const t of REGION_UI_TYPES) {
    const opt = document.createElement('option');
    opt.value = t; opt.textContent = t;
    innerSel.appendChild(opt);
  }
  innerSel.value = 'diamond';
  const syncLabels = () => {
    rV.textContent = Number(rS.value).toFixed(2); bV.textContent = Number(bS.value).toFixed(2);
    info.textContent = `${innerSel.value} @ r=${Number(rS.value).toFixed(2)}`;
  };
  rS.addEventListener('input', syncLabels);
  bS.addEventListener('input', syncLabels);
  // C1 真机体验：内区族变更即时同步 info 徽标（此前只读 r/b 滑块触发，切族后徽标滞留旧族名）
  innerSel.addEventListener('change', syncLabels);
  syncLabels();
  const guard = (): boolean => {
    const s = getState();
    const block = (msg: string): false => { flashToast(msg); status.textContent = '✗ ' + msg; return false; };
    if (innerSel.value === s.type) return block(`内区族（${innerSel.value}）与外区族同族，无分区语义`);
    if (s.structureMode !== 'solid_network') return block('分区构型须 solid_network 模式');
    if (s.containerShape !== 'cube') return block('分区构型须 cube 容器（分区半径按归一化圆柱半径 r1 定义）');
    if (meshCont) return block('分区构型与外部 STL 容器互斥');
    if (s.isoGrad.enabled) return block('分区构型与渐变等值场互斥');
    if (s.hybrid.enabled) return block('分区构型与混合场互斥');
    if (s.manifold.kind !== 'identity') return block('分区构型与非欧映射互斥（预览会被 warp 而导出不会）');
    return true;
  };
  gen.addEventListener('click', () => {
    if (!guard()) return;
    const s = getState();
    status.textContent = '⏳ MT 提取中（Marching Tetrahedra，R=48）…';
    setTimeout(() => {
      try {
        // pending 常规重建失效（radial 卡同语义：否则后到 worker 响应覆盖一次性预览）
        if (rebuildTimer) { clearTimeout(rebuildTimer); rebuildTimer = null; }
        if (hdUpgradeTimer) { clearTimeout(hdUpgradeTimer); hdUpgradeTimer = null; }
        bridge.invalidate();
        activeBuild = null;
        appliedFrame = null;
        buildGeneration++;
        const res = buildRegionMesh(s.type, innerSel.value as Parameters<typeof buildRegionMesh>[1], Number(rS.value), Number(bS.value), s.cellSize, 48);
        const scaled = res.positions.map((v) => v * Math.PI) as Float32Array;
        applyGeometry(scaled, res.normals, res.indices, scaled.length / 3, res.triCount);
        oneShotPreview = 'region';
        status.textContent = `✓ 外区 ${s.type} / 内区 ${innerSel.value} @ r=${rS.value} · ${res.triCount.toLocaleString()} 三角 · 实测孔隙率 ${(res.porosity * 100).toFixed(1)}%（立方包络）——预览为一次性视图，改动参数后常规重建即恢复`;
      } catch (e) {
        status.textContent = '✗ ' + (e instanceof Error ? e.message : String(e));
      }
    }, 30);
  });
  exp.addEventListener('click', async () => {
    if (!guard()) return;
    const s = getState();
    status.textContent = '⏳ HD MT 提取中（R=96，可能数秒）…';
    setTimeout(async () => {
      try {
        const res = buildRegionMesh(s.type, innerSel.value as Parameters<typeof buildRegionMesh>[1], Number(rS.value), Number(bS.value), s.cellSize, 96);
        const audit = auditMeshIndices(res.positions, res.indices, { degenMode: 'shape' });
        if (audit.openEdges || audit.nonManifoldEdges || audit.degenTris) {
          status.textContent = `✗ 水密审计拒绝（open=${audit.openEdges} nm=${audit.nonManifoldEdges} degen=${audit.degenTris}）——STL 不导出`;
          return;
        }
        const { exportBinarySTL } = await loadExport();
        exportBinarySTL(res.positions, res.indices, `tpms-region-${s.type}-${innerSel.value}-r${Number(rS.value).toFixed(2)}-b${Number(bS.value).toFixed(2)}-c${s.cellSize}.stl`, res.scaleMm, res.normals);
        status.textContent = `✓ STL 已导出（HD R=96 · ${res.triCount.toLocaleString()} 三角 · 孔隙率 ${(res.porosity * 100).toFixed(1)}% · 边长 ${s.cellSize}mm）`;
      } catch (e) {
        status.textContent = '✗ ' + (e instanceof Error ? e.message : String(e));
      }
    }, 30);
  });
}
bindRegionCard();

// ── LPBF 工艺模拟（v6.0 阶段 IV）──────────────────────

// ── 【v7.1 UI】移动端底部抽屉开关（存量缺口：handle 无任何接线，sheet 永远无法展开）──
{
  const handle = document.getElementById('sheet-handle');
  const controls = document.querySelector('.panel.controls');
  handle?.addEventListener('click', () => {
    controls?.classList.toggle('sheet-open');
  });
}

// ── 【v7.1 UI】控制台分组跳转导航 ──
{
  const rail = document.querySelector('.panel.controls');
  const jumpBtns = [...document.querySelectorAll<HTMLButtonElement>('.ls-jump [data-jump]')];
  const groups = jumpBtns.map((b) => document.getElementById(b.dataset.jump ?? ''));
  const activate = (idx: number): void => {
    jumpBtns.forEach((b, i) => b.classList.toggle('on', i === idx));
  };
  let jumpLock: number | null = null;
  let settleTimer: number | null = null;
  let scrollFrame: number | null = null;
  const JUMP_LOCK_MS = 1200;

  const indexAtScrollPosition = (): number => {
    if (!rail) return 0;
    const maxScroll = rail.scrollHeight - rail.clientHeight;
    // The last group cannot reach the sticky jump bar when it is shorter than
    // the viewport, so the bottom edge is its explicit activation boundary.
    if (maxScroll > 0 && rail.scrollTop >= maxScroll - 2) return groups.length - 1;

    const jumpBar = document.getElementById('ls-jump');
    const marker = (jumpBar?.getBoundingClientRect().bottom
      ?? rail.getBoundingClientRect().top) + 12;
    let idx = 0;
    groups.forEach((group, i) => {
      if (group && group.getBoundingClientRect().top <= marker) idx = i;
    });
    return idx;
  };

  const syncFromScroll = (): void => activate(indexAtScrollPosition());
  const armJumpSettle = (delay = JUMP_LOCK_MS): void => {
    if (settleTimer != null) window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      settleTimer = null;
      jumpLock = null;
      syncFromScroll();
    }, delay);
  };

  jumpBtns.forEach((btn, idx) => {
    btn.addEventListener('click', () => {
      const g = groups[idx];
      revealTargetForNavigation(g);
      jumpLock = idx;
      if (g && rail) rail.scrollTo({ top: g.offsetTop - 6, behavior: 'smooth' });
      activate(idx);
      // Also releases the lock when the target is already at the current
      // position and the browser therefore emits no scroll event.
      armJumpSettle();
    });
  });
  // 滚动联动高亮。点击平滑滚动期间锁住目标，避免中途经过的短分组
  // 抢占高亮；滚动停止后再按 sticky 导航条下方的实际位置校准。
  if (rail) {
    rail.addEventListener('scroll', () => {
      // Smooth scrolling can pause for a frame (especially under a busy
      // renderer), so do not reset or release the click lock on each event.
      // The fixed settle window keeps the requested group highlighted while
      // the browser traverses intermediate groups.
      if (jumpLock != null) return;
      if (scrollFrame != null) return;
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = null;
        syncFromScroll();
      });
    }, { passive: true });
  }
  // 分组头点击 = 同跳转
  document.querySelectorAll<HTMLElement>('.sgroup-h[data-target]').forEach((h) => {
    h.addEventListener('click', () => {
      const idx = groups.findIndex((g) => g?.id === h.dataset.target);
      if (idx >= 0) jumpBtns[idx]?.click();
    });
  });
}

// ── 【B4 真机体验】region / radial-grad 卡埋深入口锚：曲面类型组一键展开并跳转「工程观察」──
document.getElementById('jump-engview')?.addEventListener('click', (e) => {
  e.preventDefault();
  const sect = document.getElementById('sect-engview');
  revealTargetForNavigation(sect);
  if (sect instanceof HTMLDetailsElement) sect.open = true;
  document.querySelector<HTMLElement>('.sgroup-h[data-target="grp-view"]')?.click();
});

document.getElementById('btn-lpbf')?.addEventListener('click', async () => {
  const { simulateLPBF } = await loadLpbf();
  const out = document.getElementById('lpbf-result');
  const power = Number((document.getElementById('lpbf-power') as HTMLInputElement)?.value ?? 200);
  const speed = Number((document.getElementById('lpbf-speed') as HTMLInputElement)?.value ?? 0.8);
  try {
    const res = simulateLPBF({ N: 32, dx: 25e-6, power, speed, totalTime: 1.2e-3 });
    if (out) {
      out.style.display = 'block';
      out.textContent = `窗口：${res.window} · 峰值 ${res.peakTemperature.toFixed(0)}K（熔池 ${res.meltPoolVoxels} 体素）· `
        + `R=${res.coolingRate.toExponential(1)}K/s · G×R=${res.gR.toExponential(1)}K²/s · `
        + `σ_res=${(res.residualStress / 1e6).toFixed(0)}MPa · 翘曲 ${(res.distortion * 1e6).toFixed(2)}µm · `
        + `能量平衡 ${(res.energyBalance * 100).toFixed(3)}%`;
    }
  } catch (err) {
    if (out) out.textContent = `模拟失败：${err instanceof Error ? err.message : String(err)}`;
  }
});

// ── 【v7.0 Stage II】多轴屈服包络面：参数推导 + 3D 预览 + 安全系数 ──
let yieldViewer: YieldViewer | null = null;
document.getElementById('btn-yield')?.addEventListener('click', async () => {
  const ys = await loadYieldSurface();
  const { createYieldViewer } = await loadYieldViewer();
  const out = document.getElementById('yield-result');
  const canvas = document.getElementById('yield-canvas') as HTMLCanvasElement | null;
  try {
    const s = getState();
    const rho = lastMeshSolidFraction ?? (1 - s.porosity / 100);
    const matKey = s.material === 'auto' ? 'tc4' : s.material;
    const d = ys.deriveScaffoldYieldConfigs(rho, s.type, s.porosity / 100, matKey);
    const kind = (document.getElementById('yield-criterion') as HTMLSelectElement).value as YieldCriterionKind;
    const cfg = kind === 'hill48' ? d.hill : kind === 'tsaiwu' ? d.tsaiwu : kind === 'gurson' ? d.gurson : d.dp;
    const sigma0: [number, number, number] = [
      Number((document.getElementById('yield-s1') as HTMLInputElement).value) || 0,
      Number((document.getElementById('yield-s2') as HTMLInputElement).value) || 0,
      Number((document.getElementById('yield-s3') as HTMLInputElement).value) || 0,
    ];
    const mesh = ys.buildEnvelopeMesh(kind, cfg);
    const sfRes = ys.safetyFactor(kind, cfg, sigma0);
    const crit = ys.criticalMode([
      { kind: 'hill48', config: d.hill },
      { kind: 'tsaiwu', config: d.tsaiwu },
      { kind: 'gurson', config: d.gurson },
      { kind: 'drucker-prager', config: d.dp },
    ], sigma0);
    // 3D 预览（惰性创建渲染器；重复点击复用并更新几何）
    if (canvas) {
      canvas.style.display = 'block';
      if (!yieldViewer || yieldViewer.disposed) yieldViewer = createYieldViewer(canvas);
      yieldViewer.update(mesh.positions, mesh.indices, sigma0);
    }
    if (out) {
      out.style.display = 'block';
      const sfTxt = sfRes.sf >= 100 ? '≥100' : sfRes.sf.toFixed(2);
      const critTxt = crit ? `${ys.YIELD_CRITERIA_LABEL[crit.kind]}（SF ${crit.result.sf >= 100 ? '≥100' : crit.result.sf.toFixed(2)}）` : '—';
      out.textContent = `${ys.YIELD_CRITERIA_LABEL[kind]}：包络半径带 ${mesh.rMin.toFixed(2)}~${mesh.rMax.toFixed(2)} MPa · `
        + `安全系数 SF=${sfTxt}（应力模长 ${sfRes.stressNorm.toFixed(2)} MPa）· 临界失效模式：${critTxt}`;
      const sfVal = crit ? crit.result.sf : sfRes.sf;
      out.textContent += sfVal < 1 ? ' ⚠ 应力状态已在包络外（失效）' : sfVal < 1.5 ? ' ⚠ 裕度偏低' : '';
      out.textContent += ` · 推导口径：ρ̄=${rho.toFixed(2)} σ_pl=${d.sigmaPl.toFixed(1)} MPa`;
    }
  } catch (err) {
    if (out) { out.style.display = 'block'; out.textContent = `屈服面评估失败：${err instanceof Error ? err.message : String(err)}`; }
  }
});

// ── 【v7.0 Stage III】声子能带色散图 + 禁带识别 ──
// ──（P5 受控抽出 → controllers/analysis-cards-controller.ts；函数体见该模块，此处保留原位置调用）──
bindPhononicCard();

// ── 【v7.0 Stage IV】组织长入 0~28 天：模拟 + 时序云图播放 ──
// ──（P5 受控抽出 → controllers/analysis-cards-controller.ts；函数体见该模块，此处保留原位置调用）──
bindTissueCard();

// ── 【v7.0 Stage V】水平集主动拓扑优化 ──
// P5 受控抽出：状态、容器掩码与三个按钮的处理器移至 controllers/levelset-controller.ts（纯搬迁）；
// main.ts 内部依赖经 LevelSetDeps 注入，选择器与行为不变。
bindLevelSetController({
  hasMeshCont: () => !!meshCont,
  meshSdfFor,
  meshSdfEnsure,
  meshContainerSdfAt: (n) => meshCont?.sdfCache.get(n),
  meshContParams,
  getLastIsoUsed: () => lastIsoUsed,
  currentMmPerWc,
  loadLevelSet,
  // 应用派生几何即取代在飞的常规重建：原处理器内联的失效逻辑，原样保留
  supersedePendingBuilds: () => {
    if (rebuildTimer) {
      clearTimeout(rebuildTimer);
      rebuildTimer = null;
    }
    if (hdUpgradeTimer) {
      clearTimeout(hdUpgradeTimer);
      hdUpgradeTimer = null;
    }
    bridge.invalidate();
    activeBuild = null;
    appliedFrame = null;
    buildGeneration++;
    gpuSeq++;
  },
  // 派生几何不调度微物理刷新：清除待刷新定时器并在面板标记不可用（原处理器内联，原样保留）
  markMicroPhysicsStale: () => {
    if (microTimer) {
      clearTimeout(microTimer);
      microTimer = null;
    }
    lastMicroTort = '水平集派生结果暂不支持';
    lastMicroStiff = '—';
  },
  presentFrame,
  setLevelsetOverrideStateKey: (key) => { levelsetOverrideStateKey = key; },
});

// ──（P5 受控抽出 → controllers/analysis-cards-controller.ts；函数体见该模块，此处保留原位置调用）──

// ── 重建调度 ──（P5 受控抽出 → controllers/build-orchestrator.ts）
// rebuild / scheduleRebuild / scheduleHdUpgrade / presentFrame / 缓存帧存取移入编排模块；
// 本文件内的同名函数声明转发见上方「重建编排」接线段。

// ── 着色模式 ─────────────────────────────────────────────
/** field 口径的可用性：需异构混合开启或梯度双壳在场 */
function fieldAvailable(s: AppState): boolean {
  return s.hybrid.enabled || s.structureMode === 'gradient_shell';
}

/** 最近一次弹出防折叠提示的设计键（同一设计只提示一次；画面帧重放不刷屏） */
let manifoldFoldWarnKey: string | null = null;
/**
 * 【R3-11】非欧映射防折叠校验（mm 口径）：界面 radius（mm）先换算到 wc 域，再与域半宽比较
 * （圆柱 R > 域半宽；环面 R·0.4 > 域半宽 且 R > R·0.4 + 域半宽）。返回面向用户的提示，合法返回 null。
 * 仅提示不阻断——与 2026-09-20 走查以来的口径一致。
 */
function manifoldFoldWarning(s: Readonly<AppState>): string | null {
  const kind = s.manifold?.kind ?? 'identity';
  if (kind === 'identity') return null;
  const mmPerWc = currentMmPerWc(s);
  const cfgWc = manifoldConfigInWc(s.manifold, mmPerWc);
  const minWc = manifoldMinRadiusWc(kind, cfgWc, Math.PI * s.cellSize);
  if (minWc === null || (cfgWc.radius ?? 0) > minWc) return null;
  const kindLabel = kind === 'cylinder' ? '圆柱弯曲' : '环面闭合';
  return `非欧映射：${kindLabel}会折叠自交——弯曲半径 R=${(s.manifold.radius ?? DEFAULT_MANIFOLD_RADIUS_MM).toFixed(1)} mm ≤ 防折叠下限 ${(minWc * mmPerWc).toFixed(2)} mm（域半宽 ${(Math.PI * s.cellSize * mmPerWc).toFixed(2)} mm${kind === 'torus' ? '，另需 R×0.4 大于域半宽' : ''}）。请增大 R 或减小单元尺寸 / 试样总宽`;
}
/**
 * 【R3-11】弯曲半径滑块范围随当前设计走：下限抬到防折叠阈值之上（mm，按 step 上取整），
 * 上限保证可调范围 ≥ 4× 下限；无折叠约束的族与外部容器尺度非法时保持 index.html 的静态范围。
 */
function syncManifoldRadiusBounds(s: Readonly<AppState>): void {
  const mr = document.getElementById('manifold-radius') as HTMLInputElement | null;
  if (!mr) return;
  const step = Number(mr.step) || 0.5;
  let minMm = MANIFOLD_RADIUS_RANGE_MM.min;
  try {
    const mmPerWc = currentMmPerWc(s);
    const minWc = manifoldMinRadiusWc(s.manifold?.kind ?? 'identity', manifoldConfigInWc(s.manifold, mmPerWc), Math.PI * s.cellSize);
    if (minWc !== null) minMm = Math.max(minMm, (Math.floor((minWc * mmPerWc) / step) + 1) * step);
  } catch { /* 外部容器尺度非法：保持静态下限（构建侧另有 fail-closed 报错） */ }
  mr.min = String(minMm);
  mr.max = String(Math.max(MANIFOLD_RADIUS_RANGE_MM.max, Math.ceil((minMm * 4) / step) * step));
}

// ── 几何应用 ─────────────────────────────────────────────
function applyGeometry(
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
  vertCount: number,
  _faceCount: number,
  colors?: Float32Array | null,
): void {
  disposeGeometry();

  if (vertCount === 0) {
    showEmpty(true);
    updateStats();
    return;
  }
  showEmpty(false);

  // 缓存命中路径不带颜色（颜色不入缓存）：按当前状态现场补算。
  // S(x) 只是位置的纯函数（几十万顶点 ≪10ms），远比一次 worker 往返便宜
  const s0 = getState();
  const cols = colors ?? (() => {
    const eff = effectiveColoring(s0);
    return eff !== 'none'
      ? computeVertexColors(positions, vertCount, {
          mode: eff,
          // 混合对所有标量口径生效（field 权重 / 曲率的 f_A·w+f_B 混合场均依赖它）
          hybrid: s0.hybrid.enabled ? s0.hybrid : undefined,
          gradientDir: s0.gradientDir,
          field: {
            type: s0.type,
            customFormula: s0.customFormula,
            weights: s0.weights,
            periods: s0.cellSize,
            thickness: s0.thickness,
            iso: baseIso(s0),
          },
        })
      : null;
  })();

  // 【阶段 IV】非欧度规空间映射：顶点级连续 warp（水密/流形性质由构造继承）。
  // Worker 返回和 LRU 缓存中的数组是未映射的规范几何，不能原地修改；
  // 否则缓存命中时会在已映射坐标上再次映射。恒等映射仍保持零拷贝。
  let renderPositions = positions;
  let renderNormals = normals;
  const manifold = s0.manifold ?? { kind: 'identity', radius: DEFAULT_MANIFOLD_RADIUS_MM, scale: 1.4, axis: 'z' };
  if (manifold.kind !== 'identity' && manifold.kind !== undefined) {
    renderPositions = positions.slice();
    renderNormals = normals.slice();
    // 【R3-11】界面 radius 的单位是 mm；顶点在 wc 域（1 wc = currentMmPerWc(s0) 毫米），先换算再映射。
    // 防折叠校验同一口径（manifoldFoldWarning）；画面帧会多次重放，同一设计只提示一次。
    const manifoldWc = manifoldConfigInWc(manifold, currentMmPerWc(s0));
    mapGeometry(manifold.kind, manifoldWc, { half: Math.PI * s0.cellSize }, renderPositions);
    const foldKey = geometryStateKey(s0);
    const foldMsg = manifoldFoldWarning(s0);
    if (foldMsg && manifoldFoldWarnKey !== foldKey) { manifoldFoldWarnKey = foldKey; flashToast(foldMsg); }
    else if (!foldMsg) manifoldFoldWarnKey = null;
    const tmpGeo = new THREE.BufferGeometry();
    tmpGeo.setAttribute('position', new THREE.Float32BufferAttribute(renderPositions, 3));
    tmpGeo.setIndex(new THREE.BufferAttribute(indices.slice(), 1));
    tmpGeo.computeVertexNormals();
    const nn = tmpGeo.getAttribute('normal').array as Float32Array;
    renderNormals.set(nn.subarray(0, Math.min(renderNormals.length, nn.length)));
    tmpGeo.dispose();
  }

  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.Float32BufferAttribute(renderPositions, 3));
  bg.setAttribute('normal', new THREE.Float32BufferAttribute(renderNormals, 3));
  if (cols) {
    bg.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }
  bg.setIndex(new THREE.BufferAttribute(indices, 1));
  bg.computeBoundingSphere();
  setBaseGeo(bg);

  const mat = getMaterial(s0.material, s0.model);
  // 顶点色开关打在共享材质上：color attribute 缺失时必须关掉，
  // 否则 Three.js 以未定义 attribute 参与 shader 输出（渲染黑面）
  const wantVertexColors = !!cols && s0.model !== 'strut'; // LineBasicMaterial 无顶点色通道，线框保持纯色
  mat.vertexColors = wantVertexColors;
  mat.needsUpdate = true;

  const s = s0;

  if (s.model === 'strut') {
    // 线框模式
    const edges = new THREE.EdgesGeometry(bg, 15);
    meshStrut = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      clippingPlanes: [ctx.clipPlane],
    }));
    meshStrut.scale.set(DISPLAY_SCALE, DISPLAY_SCALE, DISPLAY_SCALE);
    ctx.scene.add(meshStrut);
    if (meshFill) { ctx.scene.remove(meshFill); meshFill = null; }
  } else {
    // surface / solid 模式
    meshFill = new THREE.Mesh(bg, mat);
    meshFill.scale.set(DISPLAY_SCALE, DISPLAY_SCALE, DISPLAY_SCALE);
    meshFill.castShadow = true;
    meshFill.receiveShadow = true;
    ctx.scene.add(meshFill);
    if (meshStrut) { ctx.scene.remove(meshStrut); meshStrut = null; }
  }

  // 截面裁剪 + stencil 封边 overlay（依赖新 baseGeo，必须在裁切后同步重建）
  updateClipPlane();
  syncCapOverlay();

  // 测量工具同步
  if (bboxAnnotation && baseGeo) {
    bboxAnnotation.update(baseGeo, domainWidthMm(getState()));
  }
  if (caliperTool) {
    caliperTool.dispose();
    caliperTool = meshFill ? new CaliperTool(ctx.renderer, ctx.camera, ctx.scene, meshFill, currentMmPerWc()) : null;
    if (caliperTool) {
      const btn = document.getElementById('btn-caliper');
      if (btn) btn.classList.add('on');
      caliperTool.enable();
    }
  }

  // 首屏渐入 + 立即解除开屏遮罩
  if (isFirstBuild) {
    isFirstBuild = false;
    (window as unknown as { __dismissTpmsLoader?: () => void }).__dismissTpmsLoader?.();
    const target = meshFill || meshStrut;
    if (target) {
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (reducedMotion) {
        target.scale.set(DISPLAY_SCALE, DISPLAY_SCALE, DISPLAY_SCALE);
      } else {
        target.scale.set(0.01, 0.01, 0.01);
        let progress = 0;
        const duration = 320;
        const startTime = performance.now();
        const tick = () => {
          progress = Math.min(1, (performance.now() - startTime) / duration);
          const ease = 1 - Math.pow(1 - progress, 3);
          target.scale.set(DISPLAY_SCALE * ease, DISPLAY_SCALE * ease, DISPLAY_SCALE * ease);
          requestRender(); // 按需渲染：渐入动画每帧重绘
          if (progress < 1) requestAnimationFrame(tick);
        };
        tick();
      }
    }
  }

  updateStats();
  requestRender(); // 按需渲染：几何更新后重绘
}

// ── 材质管理 ─────────────────────────────────────────────
function getMaterial(preset: MaterialPreset, model: string): MeshPhysicalMaterial {
  const key = `${preset}-${model}`;
  if (materialCache.has(key)) return materialCache.get(key)!;

  const configs: Record<string, Partial<THREE.MeshPhysicalMaterialParameters>> = {
    // 通用：淡蓝灰，类似钛金属但更哑光
    auto: {
      color: 0x9dafc0,
      metalness: 0.15,
      roughness: 0.52,
      clearcoat: 0.12,
      clearcoatRoughness: 0.32,
      envMapIntensity: 0.55,
      emissive: 0x1c232d,
      emissiveIntensity: 0.06,
      sheen: 0.1,
      sheenColor: 0x6a8aa8,
      sheenRoughness: 0.5,
    },
    // TC4 钛合金：冷调金属光泽
    tc4: {
      color: 0xa0aebc,
      metalness: 0.75,
      roughness: 0.32,
      clearcoat: 0.5,
      clearcoatRoughness: 0.2,
      envMapIntensity: 0.7,
      emissive: 0x141a20,
      emissiveIntensity: 0.04,
      iridescence: 0.15,
      iridescenceIOR: 1.3,
      iridescenceThicknessRange: [200, 600],
    },
    // PLLA 高分子：奶白哑光
    polymer: {
      color: 0xc8b8a4,
      metalness: 0.0,
      roughness: 0.72,
      clearcoat: 0.04,
      clearcoatRoughness: 0.6,
      envMapIntensity: 0.3,
      emissive: 0x231a13,
      emissiveIntensity: 0.05,
      sheen: 0.2,
      sheenColor: 0xd8c0a0,
      sheenRoughness: 0.7,
    },
    // 导热材：深蓝灰亚光金属
    thermal: {
      color: 0x455a72,
      metalness: 0.45,
      roughness: 0.38,
      clearcoat: 0.4,
      clearcoatRoughness: 0.25,
      envMapIntensity: 0.55,
      emissive: 0x0e1420,
      emissiveIntensity: 0.03,
      sheen: 0.05,
      sheenColor: 0x6080a0,
    },
  };

  const mat = new MeshPhysicalMaterial({
    side: THREE.DoubleSide,
    clippingPlanes: [ctx.clipPlane],
    clipShadows: true,
    ...configs[preset],
  });
  materialCache.set(key, mat);
  return mat;
}

// ── 截面裁剪 ─────────────────────────────────────────────
// ── 动态剖切（三轴 + 反向 + stencil 封边）─────────────────
// 显示空间：mesh 缩放 DISPLAY_SCALE=0.33，wc ±π → 视口 ±1.036；滑杆 100=完整。
let capStencilGroup: THREE.Group | null = null;
let capPlaneMesh: THREE.Mesh | null = null;
const CAP_COLOR = 0x0ea5a3;   // 剖面着色（纯色 cap，主题青）

function disposeCapOverlay(): void {
  if (capStencilGroup) {
    ctx.scene.remove(capStencilGroup);
    capStencilGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.material) {
        const mat = m.material as THREE.Material | THREE.Material[];
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat.dispose();
      }
    });
    capStencilGroup = null;
  }
  if (capPlaneMesh) {
    ctx.scene.remove(capPlaneMesh);
    (capPlaneMesh.material as THREE.Material).dispose();
    capPlaneMesh.geometry.dispose();
    capPlaneMesh = null;
  }
}

/** 按 baseGeo + 当前剖切平面重建 stencil 封边 overlay（three.js webgl_clipping_stencil 模式） */
function syncCapOverlay(): void {
  const s = getState();
  const active = s.slice < 100 && s.model !== 'strut' && !!baseGeo;
  disposeCapOverlay();
  if (!active || !baseGeo) { requestRender(); return; }

  // ① stencil 组：对同一 geometry 以 Back/Front 双 pass 写入模板缓冲
  const group = new THREE.Group();
  const baseMat = new THREE.MeshBasicMaterial();
  baseMat.depthWrite = false; baseMat.depthTest = false; baseMat.colorWrite = false;
  baseMat.stencilWrite = true; baseMat.stencilFunc = THREE.AlwaysStencilFunc;
  const back = baseMat.clone();
  back.side = THREE.BackSide;
  back.clippingPlanes = [ctx.clipPlane];
  back.stencilFail = THREE.IncrementWrapStencilOp;
  back.stencilZFail = THREE.IncrementWrapStencilOp;
  back.stencilZPass = THREE.IncrementWrapStencilOp;
  const backMesh = new THREE.Mesh(baseGeo, back);
  backMesh.renderOrder = 6;
  backMesh.scale.setScalar(DISPLAY_SCALE);
  group.add(backMesh);
  const front = baseMat.clone();
  front.side = THREE.FrontSide;
  front.clippingPlanes = [ctx.clipPlane];
  front.stencilFail = THREE.DecrementWrapStencilOp;
  front.stencilZFail = THREE.DecrementWrapStencilOp;
  front.stencilZPass = THREE.DecrementWrapStencilOp;
  const frontMesh = new THREE.Mesh(baseGeo, front);
  frontMesh.renderOrder = 6;
  frontMesh.scale.setScalar(DISPLAY_SCALE);
  group.add(frontMesh);
  ctx.scene.add(group);
  capStencilGroup = group;

  // ② 剖面着色平面：stencilRef≠0 处着色（即被裁掉的开口截面）
  const capMat = new THREE.MeshBasicMaterial({
    color: CAP_COLOR,
    side: THREE.DoubleSide,
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ReplaceStencilOp,
    stencilZFail: THREE.ReplaceStencilOp,
    stencilZPass: THREE.ReplaceStencilOp,
    clippingPlanes: [],
  });
  const planeMesh = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 3.4), capMat);
  planeMesh.renderOrder = 6.1;
  ctx.scene.add(planeMesh);
  capPlaneMesh = planeMesh;

  placeCapPlaneMesh();
  requestRender();
}

/** 把剖面 mesh 贴到当前 clipPlane 上（每帧裁切变化时同步姿态） */
function placeCapPlaneMesh(): void {
  if (!capPlaneMesh) return;
  ctx.clipPlane.coplanarPoint(capPlaneMesh.position);
  capPlaneMesh.lookAt(
    capPlaneMesh.position.x - ctx.clipPlane.normal.x,
    capPlaneMesh.position.y - ctx.clipPlane.normal.y,
    capPlaneMesh.position.z - ctx.clipPlane.normal.z,
  );
}

function updateClipPlane(): void {
  const s = getState();
  const showClip = s.slice < 100;
  const c = (s.slice / 100) * 1.6;
  const normal = s.sliceAxis === 'x' ? new THREE.Vector3(1, 0, 0)
    : s.sliceAxis === 'y' ? new THREE.Vector3(0, 1, 0)
      : new THREE.Vector3(0, 0, 1);
  if (s.sliceInvert) normal.negate();
  ctx.clipPlane.normal.copy(normal);
  ctx.clipPlane.constant = showClip ? c : 100;

  // shadow 盘仅对 z 轴语义成立；x/y 轴剖切时隐藏以保持视觉一致
  const zAxis = s.sliceAxis === 'z';
  ctx.shadowPlane.position.y = showClip && zAxis ? c - 0.02 : -2.04;
  ctx.gridHelper.visible = !(showClip && zAxis);

  placeCapPlaneMesh();
  requestRender(); // 按需渲染：裁剪面变化需重绘
}

// ── 截面连通性预检（Percolation Preflight）───────────────
let percolTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePercolation(delayMs: number): void {
  if (percolTimer) clearTimeout(percolTimer);
  percolTimer = setTimeout(() => runPercolation(), delayMs);
}

function runPercolation(): void {
  const s = getState();
  const card = document.getElementById('percolation-card');
  if (!card) return;
  if (s.slice >= 100) { card.style.display = 'none'; return; }
  card.style.display = '';

  const note = document.getElementById('pc-note');
  const setVals = (a: string, b: string, c2: string, d: string) => {
    document.getElementById('pc-through')!.textContent = a;
    document.getElementById('pc-cavity')!.textContent = b;
    document.getElementById('pc-island')!.textContent = c2;
    document.getElementById('pc-porosity')!.textContent = d;
  };

  if (s.hybrid.enabled) {
    setVals('—', '—', '—', '—');
    if (note) note.textContent = '混合（Hybrid）场暂不支持连通性预检。';
    return;
  }
  if (levelsetOverrideStateKey === geometryStateKey(s)) {
    setVals('—', '—', '—', '—');
    if (note) note.textContent = '水平集派生场已应用；当前预检仅支持标准隐函数场。';
    return;
  }
  if (lastIsoUsed === 0) {
    setVals('—', '—', '—', '—');
    if (note) note.textContent = '等待网格重建完成…';
    return;
  }

  const result = analyzeSection(
    {
      type: s.type, customFormula: s.customFormula, weights: s.weights,
      periods: s.cellSize, mode: s.structureMode, gradientDir: s.gradientDir,
      container: s.containerShape, isoUsed: lastIsoUsed, endplateMm: s.endplateMm,
    },
    { axis: s.sliceAxis, posNorm: (s.slice / 100) * (1 - 0.02), sampleN: 96 },
  );

  if (!result) {
    setVals('—', '—', '—', '—');
    if (note) note.textContent = '该曲面类型（Lidinoid / Split-P / 自定义公式）暂不支持预检。';
    return;
  }

  setVals(
    String(result.throughChannels),
    String(result.closedCavities),
    '…',
    `${(result.sectionPorosity * 100).toFixed(1)}%`,
  );
  // 孤岛用 3D 固相连通判定：2D 截面孤立斑是蜂窝切片的必然表象，非打印风险；
  // 真正的悬空结构=3D 上既不触边界也不触剖切面的固相连通片（无支撑锚）
  const islands3D = analyzeIslands3D(
    {
      type: s.type, customFormula: s.customFormula, weights: s.weights,
      periods: s.cellSize, mode: s.structureMode, gradientDir: s.gradientDir,
      container: s.containerShape, isoUsed: lastIsoUsed, endplateMm: s.endplateMm,
    },
    s.sliceAxis, (s.slice / 100) * (1 - 0.02),
  );
  const islandEl = document.getElementById('pc-island');
  if (islandEl) {
    islandEl.textContent = String(islands3D.isolatedIslands3D);
    islandEl.style.color = islands3D.isolatedIslands3D > 0 ? '#ef4444' : '';
  }

  const warn: string[] = [];
  if (islands3D.isolatedIslands3D > 0) warn.push(`检测到 ${islands3D.isolatedIslands3D} 处 3D 悬空孤岛（无锚定固相块）：打印时缺支撑，建议提高孔隙率或更换剖切轴向`);
  if (result.closedCavities > 0) warn.push(`截面 ${result.closedCavities} 处封闭死腔（2D 视角）：残留粉末/树脂可能无法排出`);
  if (note) note.textContent = warn.length ? '⚠ ' + warn.join('；') : '截面拓扑健康：贯通通道连续，无 3D 悬空孤岛。';
}

// baseIso → export/vti-field.ts

// ── 清理几何 ─────────────────────────────────────────────
function disposeGeometry(): void {
  disposeCapOverlay();   // stencil overlay 共享 baseGeo 引用，必须先于 baseGeo 释放移除
  if (meshFill) {
    ctx.scene.remove(meshFill);
    meshFill.geometry.dispose();
    meshFill = null;
  }
  if (meshStrut) {
    ctx.scene.remove(meshStrut);
    meshStrut.geometry.dispose();
    meshStrut = null;
  }
  if (baseGeo) {
    // 显式摘除 color attribute：顶点色开启/关闭循环时确保无陈旧引用残留
    // （geometry.dispose() 本身会释放全部 GPU 缓冲，这里是防御性清理）
    baseGeo.deleteAttribute('color');
    baseGeo.deleteAttribute('position');
    baseGeo.deleteAttribute('normal');
    baseGeo.dispose();
    setBaseGeo(null);
  }
  if (bboxAnnotation) {
    bboxAnnotation.clear();
  }
  if (caliperTool) {
    caliperTool.clearPoints();
  }
}

// ── 空态显示 ─────────────────────────────────────────────
const EMPTY_DEFAULT_TEXT = '当前参数下未生成有效曲面，请适当降低孔隙率或单元密度。';
function showEmpty(show: boolean, message?: string): void {
  const el = document.getElementById('empty');
  if (!el) return;
  el.style.display = show ? 'flex' : 'none';
  if (message !== undefined) el.textContent = message;
  else if (show) el.textContent = EMPTY_DEFAULT_TEXT;
}

// ── 统计更新 ─────────────────────────────────────────────
function updateStats(): void {
  try { updateImpactStats(); } catch { /* 统计失败不阻塞 */ }
  const porosityEl = document.getElementById('stat-porosity');
  const materialEl = document.getElementById('stat-material');
  const vertEl = document.getElementById('stat-verts');
  const triEl = document.getElementById('stat-tris');
  const svEl = document.getElementById('stat-sv');
  const youngEl = document.getElementById('stat-young');
  const sigmaEl = document.getElementById('stat-sigma');
  const c1El = document.getElementById('stat-c1');
  const permEl = document.getElementById('stat-perm');
  const poreEl = document.getElementById('stat-pore');
  const tortEl = document.getElementById('stat-tort');

  if (porosityEl) porosityEl.textContent = (lastPorosityEstimate * 100).toFixed(1) + '%';
  // 显示材料名（非体积占比——占比语义放 title，避免"材料 24.5%"的误导）
  if (materialEl) {
    const mat = getState().material;
    materialEl.textContent = MATERIAL_LABEL[mat] || mat;
    const meshPct = lastMeshSolidFraction != null ? (lastMeshSolidFraction * 100).toFixed(1) : null;
    materialEl.title = meshPct != null
      ? `材料体积占比（网格实测）≈ ${meshPct}%`
      : `材料体积占比 ≈ ${((1 - lastPorosityEstimate) * 100).toFixed(1)}%`;
  }
  if (vertEl && baseGeo) vertEl.textContent = (baseGeo.attributes.position.count / 1000).toFixed(1) + 'k';
  if (triEl && baseGeo) triEl.textContent = (baseGeo.index!.count / 3000).toFixed(1) + 'k';

  if (svEl && lastPhysicsMetrics) {
    svEl.textContent = lastPhysicsMetrics.svRatio.toFixed(3) + ' mm⁻¹';
  }
  if (youngEl && lastPhysicsMetrics) {
    youngEl.textContent = lastPhysicsMetrics.youngsModulusGPa.toFixed(2) + ' GPa';
  }
  if (sigmaEl && lastPhysicsMetrics) {
    sigmaEl.textContent = lastPhysicsMetrics.yieldStrengthMPa.toFixed(1) + ' MPa';
  }
  if (c1El && lastPhysicsMetrics) {
    if (lastPhysicsMetrics.gradientRange) {
      c1El.textContent = `${lastPhysicsMetrics.gradientRange.minE.toFixed(4)}–${lastPhysicsMetrics.gradientRange.maxE.toFixed(4)}`;
      c1El.title = `梯度结构弹性模量范围。平均值: ${lastPhysicsMetrics.gradientRange.avgE.toFixed(4)}`;
    } else {
      c1El.textContent = lastPhysicsMetrics.C1.toFixed(2);
      c1El.title = '';
    }
  }
  if (permEl && lastPhysicsMetrics) {
    permEl.textContent = (lastPhysicsMetrics.permeability * 1e6).toFixed(2) + ' μm²';
  }
  if (poreEl && lastPhysicsMetrics) {
    poreEl.textContent = lastPhysicsMetrics.poreStats.meanDiameter.toFixed(3) + ' mm';
  }
  if (tortEl && lastPhysicsMetrics) {
    tortEl.textContent = lastPhysicsMetrics.poreStats.tortuosity.toFixed(3);
    tortEl.title = '经验式估算（Mackie-Meares）。三向几何迂曲度见下方 τ(x/y/z) 与 Zener 行。';
  }
  // 三向几何迂曲度 + 各向异性刚度（异步微物理分析结果，见 scheduleMicroPhysics）
  const tortXYZ = document.getElementById('stat-tort-xyz');
  if (tortXYZ) tortXYZ.textContent = lastMicroTort ?? '分析中…';
  const zenerEl = document.getElementById('stat-zener');
  if (zenerEl) zenerEl.textContent = lastMicroStiff ?? '分析中…';
  const anisoEl = document.getElementById('stat-aniso');
  if (anisoEl && lastPhysicsMetrics) {
    anisoEl.textContent = lastPhysicsMetrics.anisotropy.toFixed(2);
    anisoEl.title = '各向异性系数 (E_max/E_min)。Gibson-Ashby 模型为各向同性近似，实际值可能因方向而异。';
  }
  refreshCalibrationBand();
}

/** M2：高保真标定对照带 / 解析外推域诚实披露（core/calibrated-benchmarks 单源） */
function refreshCalibrationBand(): void {
  const s = getState();
  const eps = s.porosity / 100;
  const nb = matchExplNeighborhood(s.type, eps, s.cellSize);
  const pbc = formatPbcBand(s.type, eps, s.cellSize);
  const text = (nb && nb.inBand
    ? formatExplBand(nb) + '\n' + formatFluidBand()
    : formatExtrapolation(s.type, eps, s.cellSize) + '\n' + formatFluidBand())
    + (pbc ? '\n' + pbc : '');
  for (const id of ['cal-band', 'cal-band-pareto', 'cal-band-expfit']) {
    const el = document.getElementById(id);
    if (el) {
      el.textContent = text;
      const inBand = nb != null && nb.inBand;
      el.style.borderColor = inBand ? 'rgba(16,185,129,0.35)' : 'rgba(245,158,11,0.30)';
      el.style.background = inBand ? 'rgba(16,185,129,0.06)' : 'rgba(245,158,11,0.05)';
    }
  }
}

// ── 微物理分析（三向几何迂曲度 + 各向异性刚度）──────────────
// 数据源：lastIsoUsed（worker 精确等值）+ 网格实测相对密度（与导出 STL 同口径）
let lastMicroTort: string | null = null;
let lastMicroStiff: string | null = null;
let microTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleMicroPhysics(delayMs: number): void {
  if (microTimer) clearTimeout(microTimer);
  microTimer = setTimeout(runMicroPhysics, delayMs);
}

function runMicroPhysics(): void {
  const s = getState();
  if (s.hybrid.enabled) {
    lastMicroTort = '混合模式暂不支持';
    lastMicroStiff = '—';
    return;
  }
  if (lastIsoUsed === 0) { lastMicroTort = null; lastMicroStiff = null; return; }
  const relDensity = lastMeshSolidFraction ?? (1 - s.porosity / 100);
  // UI 展示用 48³（~0.3s）；审计精度场景请用 sampleN=64（micro_physics_audit 口径）
  const tort = analyzeTortuosity3D(
    {
      type: s.type, customFormula: s.customFormula, weights: s.weights,
      periods: s.cellSize, mode: s.structureMode, gradientDir: s.gradientDir,
      container: s.containerShape, isoUsed: lastIsoUsed, endplateMm: s.endplateMm,
    },
    48,
  );
  const fmtTau = (t: number) => (Number.isFinite(t) ? t.toFixed(2) : '∞(未贯通)');
  lastMicroTort = `${fmtTau(tort.tau[0])} / ${fmtTau(tort.tau[1])} / ${fmtTau(tort.tau[2])}`;

  const st = estimateAnisotropicStiffness(
    relDensity, s.type, { x: tort.tau[0], y: tort.tau[1], z: tort.tau[2] },
  );
  const baseE = BASE_MODULUS[s.material === 'auto' ? 'tc4' : s.material] || BASE_MODULUS.tc4;
  lastMicroStiff = `Zener A=${st.zener.toFixed(2)} · E=${st.E.map((e) => (e * baseE).toFixed(2)).join('/')}`;
  updateStats();   // 微物理变量就绪后刷新面板 DOM（updateStats 读取 lastMicro* 填充）
}

// ── UI 事件绑定 ─────────────────────────────────────────────
export function bindUIEvents(): void {
  bindCoreParamSliders();
  bindSliceAndSections();
  bindShareAndExport();
  bindViewerExtras();
  bindInverseCtHierStress();
  bindNeuralManifold();
  bindIsoGrad();
  void bindHybridCustom();
  bindKeyboardUndo();
}

function bindCoreParamSliders(): void { // 核心参数滑块（孔隙率/单元密度/壁厚/端板）
  // 滑块：孔隙率
  const porEl = document.getElementById('porosity') as HTMLInputElement;
  if (porEl) {
    porEl.addEventListener('input', () => {
      setState({ porosity: +porEl.value });
      const v = document.getElementById('porosity-value');
      if (v) v.textContent = `${porEl.value}%`;
      scheduleRebuild(true);
    });
    porEl.addEventListener('change', () => { checkPorosityWarning(+porEl.value); scheduleRebuild(false); scheduleHdUpgrade(); });
  }

  // 滑块：单元密度
  const cellEl = document.getElementById('cell-size') as HTMLInputElement;
  if (cellEl) {
    cellEl.addEventListener('input', () => {
      setState({ cellSize: +cellEl.value });
      const v = document.getElementById('cell-size-value');
      if (v) v.textContent = ['极低', '低', '中等', '高', '极高'][+cellEl.value - 1];
      scheduleRebuild(true);
    });
    cellEl.addEventListener('change', () => { scheduleRebuild(false); scheduleHdUpgrade(); });
  }

  // 试样总宽（批六 UI 独立尺寸）：显式 mm 覆盖 / 自动按钮。宽度进 cacheKey（SW 段），
  // 变更即整键失效重算——指标按新因子重出，几何 wc 域不变。
  {
    const swInput = document.getElementById('sw-mm') as HTMLInputElement | null;
    const swAuto = document.getElementById('sw-auto') as HTMLButtonElement | null;
    const applyWidth = (v: number | null): void => {
      setState({ specimenSizeMm: v });
      syncUI(getState());
      updateBadges(getState().type, getState().model, getState().material, getState().structureMode);
      scheduleRebuild(false);
      scheduleHdUpgrade();
    };
    swInput?.addEventListener('change', () => {
      const v = Number(swInput.value);
      if (!Number.isFinite(v) || v <= 0) { flashToast('总宽需为正数（1–200 mm）；已回退自动'); applyWidth(null); return; }
      applyWidth(Math.min(200, Math.max(1, v)));
    });
    swAuto?.addEventListener('click', () => {
      if (getState().specimenSizeMm == null) return;
      applyWidth(null);
      flashToast('试样总宽已回退自动（1 周期 = 1 mm）');
    });
  }

  // 滑块：厚度
  const thickEl = document.getElementById('thickness') as HTMLInputElement;  if (thickEl) {
    thickEl.addEventListener('input', () => {
      setState({ thickness: +thickEl.value });
      const v = document.getElementById('thickness-value');
      if (v) v.textContent = (+thickEl.value).toFixed(1);
      scheduleRebuild(true);
    });
    thickEl.addEventListener('change', () => { scheduleRebuild(false); scheduleHdUpgrade(); });
  }

  // 滑块：加载端板厚度（mm；0=关。体素场覆写实现，preview/HD 同管线）
  const epEl = document.getElementById('endplate') as HTMLInputElement;
  if (epEl) {
    const showVal = (val: number) => {
      const v = document.getElementById('endplate-value');
      if (v) v.textContent = val <= 0 ? '关' : `${val.toFixed(1)} mm`;
    };
    epEl.addEventListener('input', () => {
      setState({ endplateMm: +epEl.value });
      showVal(+epEl.value);
      scheduleRebuild(true);
    });
    epEl.addEventListener('change', () => { scheduleRebuild(false); scheduleHdUpgrade(); });
  }

  // 滑块：截面
  const sliceEl = document.getElementById('slice') as HTMLInputElement;
  if (sliceEl) {
    sliceEl.addEventListener('input', () => {
      setState({ slice: +sliceEl.value });
      const sv = document.getElementById('slice-value');
      if (sv) sv.textContent = +sliceEl.value >= 99 ? '完整' : `${Math.round((+sliceEl.value + 100) / 2)}%`;
      updateClipPlane();
      schedulePercolation(300);   // 拖动中 300ms 防抖：3D 剖切即时，连通性分析滞后
    });
    sliceEl.addEventListener('change', () => runPercolation());
  }

  // 剖切轴向 / 反向按钮
  document.querySelectorAll('[data-slice-axis]').forEach(btn => {
    btn.addEventListener('click', () => {
      const ax = btn.getAttribute('data-slice-axis');
      if (ax === 'invert') {
        setState({ sliceInvert: !getState().sliceInvert });
        syncUI(getState());
      } else {
        setState({ sliceAxis: ax as SliceAxis });
        syncUI(getState());
      }
      updateClipPlane();
      runPercolation();
    });
  });
}

function bindSliceAndSections(): void { // 剖切与分区调度

  // 权重滑块：由 refreshWeightsUI() 在每次重建权重行时绑定（见 syncUI），
  // 静态绑定会在滑块 DOM 重建后失效，故不在此处绑定。

  // 曲面类型按钮
  document.querySelectorAll('[data-type]').forEach(btn => {
    btn.addEventListener('click', () => {
      setState({ type: btn.getAttribute('data-type') as AppState['type'] });
      const s = getState();
      syncUI(s);
      updateBadges(s.type, s.model, s.material, s.structureMode);
      scheduleRebuild(false);
    });
  });

  // 渲染模式按钮
  document.querySelectorAll('[data-model]').forEach(btn => {
    btn.addEventListener('click', () => {
      setState({ model: btn.getAttribute('data-model') as AppState['model'] });
      const s = getState();
      syncUI(s);
      updateBadges(s.type, s.model, s.material, s.structureMode);
      scheduleRebuild(false);
    });
  });

  // 结构拓扑按钮
  document.querySelectorAll('[data-structure]').forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-structure') as AppState['structureMode'];
      setState({ structureMode: mode });
      updateStructureDesc(mode);
      const s = getState();
      syncUI(s);
      updateBadges(s.type, s.model, s.material, s.structureMode);
      scheduleRebuild(false);
    });
  });

  // 容器按钮
  document.querySelectorAll('[data-container]').forEach(btn => {
    btn.addEventListener('click', () => {
      setState({ containerShape: btn.getAttribute('data-container') as AppState['containerShape'] });
      syncUI(getState());
      scheduleRebuild(false);
    });
  });

  // 材质按钮
  document.querySelectorAll('[data-material]').forEach(btn => {
    btn.addEventListener('click', () => {
      setState({ material: btn.getAttribute('data-material') as AppState['material'] });
      const s = getState();
      syncUI(s);
      updateBadges(s.type, s.model, s.material, s.structureMode);
      // 统一走调度路径：完整重建会记录一次 Undo 历史，并与其它参数变更保持一致。
      scheduleRebuild(false);
    });
  });

  // 预设场景
  document.querySelectorAll('[data-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const preset = btn.getAttribute('data-preset')!;
      applyPreset(preset);
      const s = getState();
      syncUI(s);
      updateBadges(s.type, s.model, s.material, s.structureMode);
      updateStructureDesc(s.structureMode);
      updateFormulaDisplay(s.type, s.weights, 0);
      updateTips(s.type, s.porosity, s.thickness, null);
      showPresetCard(preset);
      scheduleRebuild(false);
    });
  });

  // 工具栏按钮
  document.getElementById('btn-rotate')?.addEventListener('click', () => {
    const s = getState();
    setState({ autoRotate: !s.autoRotate });
    ctx.controls.autoRotate = !s.autoRotate;
    document.getElementById('btn-rotate')?.classList.toggle('on', !s.autoRotate);
    // 按需渲染在自动旋转关闭后会停帧；重新开启时主动续上 RAF。
    requestRender();
  });
}

function bindShareAndExport(): void { // 分享链接与 URL

  const setActiveCamPreset = (view: CameraPresetView): void => {
    document.querySelectorAll<HTMLButtonElement>('.cam-preset-btn[data-cam-preset]').forEach((b) => {
      b.classList.toggle('active', b.dataset.camPreset === view);
    });
  };
  document.getElementById('btn-reset')?.addEventListener('click', () => {
    ctx.setCameraPreset('iso');
    setActiveCamPreset('iso');
  });
  document.querySelectorAll<HTMLButtonElement>('.cam-preset-btn[data-cam-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.camPreset as CameraPresetView;
      if (!view) return;
      ctx.setCameraPreset(view);
      setActiveCamPreset(view);
      requestRender();
    });
  });
  document.getElementById('btn-shortcuts')?.addEventListener('click', () => {
    toggleShortcutHelp();
  });

  // WebGPU 场计算加速开关（v3.0 阶段 I）：切换后重走完整重建以立即生效；
  // 重新开启时复位可用性探测（设备热插拔/驱动恢复场景）
  document.getElementById('btn-gpu')?.addEventListener('click', () => {
    const s = getState();
    const turningOn = !s.gpuAccelerate;
    setState({ gpuAccelerate: turningOn });
    if (turningOn) {
      gpuUsable = null;
      setGpuStatusText('探测中…');
      void probeGpuAvailability().then((ok) => {
        gpuUsable = ok;
        setGpuStatusText(ok ? 'WebGPU 可用 · 完整重建自动启用' : 'WebGPU 不可用 · CPU 管线');
      });
    }
    syncUI(getState());
    scheduleRebuild(false, true);
  });

  document.getElementById('btn-share')?.addEventListener('click', () => {
    const url = buildShareURL();
    const formulaDropped = shareFormulaDroppedLast();
    // 无 clipboard-write 权限的环境（Firefox/失焦标签/沙箱 iframe）会 reject，回退到手动复制
    navigator.clipboard.writeText(url).then(() => {
      // 分享链接不携带外部 STL 容器（原文件不进 URL / 设计文件）：提示对方需重新上传同一文件
      flashToast(meshCont ? '分享链接已复制到剪贴板（外部 STL 容器不随链接：对方需重新上传同一容器文件）' : '分享链接已复制到剪贴板');
    }).catch(() => {
      window.prompt('复制失败，请手动复制分享链接：', url);
    }).finally(() => {
      if (formulaDropped) flashToast('⚠ 公式过长（>12KB URL 上限防护），分享链接未包含自定义公式');
    });
  });

  // ── 导入设计文件（2026-10-24 审查 #8：保存→关闭→导入→重建闭环）──
  // 解析复用 parseURLParams（分享链接解析器=现成的枚举白名单+域钳制，state_url_audit
  // 17 断言背书）；formula 字段随后覆盖（设计文件不受 12KB URL 帽）。导入的 customFormula
  // 经既有方程解析沙箱求值（evaluator_check 37 门），无新增求值面。
  function applyDesignFile(text: string): void {
    let d: unknown;
    try { d = JSON.parse(text); } catch { throw new Error('非有效 JSON 文件'); }
    const file = d as { format?: unknown; shareUrl?: unknown; formula?: unknown; state?: unknown; notCaptured?: unknown };
    if (file?.format !== 'tpms-design/1.0') {
      throw new Error(`未知设计文件格式 "${String(file?.format)}"（当前支持 tpms-design/1.0）`);
    }
    // 【批十一 P1】完整状态替换语义（外部评估实证：合并式导入会把当前页面的端板/混合/
    // 渐变残留进普通设计——同一文件在不同页面恢复出不同几何）。优先 file.state 完整快照
    //（保存时全量态，形状校验+核心数值域钳制后重置默认再合并=缺省键显式回落关闭）；
    // 旧文件无 state 时退化 shareUrl 白名单（向后兼容）；两者皆无=无有效载荷，拒收且
    // 保持原状态。
    const hasState = !!file.state && typeof file.state === 'object' && !Array.isArray(file.state);
    const hasShare = typeof file.shareUrl === 'string' && !!file.shareUrl;
    if (!hasState && !hasShare) {
      throw new Error('设计文件缺少 state 快照与 shareUrl（无有效设计载荷）——已保持当前设计不变');
    }
    let patch: AppStatePatch;
    if (hasState) {
      patch = sanitizeDesignState(file.state);
    } else {
      let search = '';
      try { search = new URL(file.shareUrl as string).search; } catch { throw new Error('设计文件 shareUrl 无效（非合法 URL）'); }
      patch = parseURLParams(search);
    }
    if (typeof file.formula === 'string') patch.customFormula = file.formula;
    pushHistory();
    setState(DEFAULT_STATE); // 替换语义第一步：回落默认（缺省键=关闭），再合并校验过的快照
    setState(patch);
    // 【批十四 P1-02】外部容器不在 AppState（重置够不着）且历史上无清除路径——替换语义
    // 对"文件里没有的外部资源"同样成立：导入即清场，不静默继承另一设计的容器
    //（评估实证：先传容器再导入普通设计，容器仍激活→制造检查被拒/重存带错 notCaptured）
    if (meshCont) {
      meshCont = null;
      const mcStatus = document.getElementById('meshcont-status');
      if (mcStatus) mcStatus.textContent = '容器未启用（导入设计已清除外部 STL 容器）';
      const mcFile = document.getElementById('meshcont-file') as HTMLInputElement | null;
      if (mcFile) mcFile.value = '';
    }
    const sImp = getState();
    syncUI(sImp);
    updateBadges(sImp.type, sImp.model, sImp.material, sImp.structureMode);
    scheduleRebuild(false);
    scheduleHdUpgrade();
    const nc = Array.isArray(file.notCaptured)
      ? file.notCaptured.filter((x): x is string => typeof x === 'string' && /容器/.test(x)) : [];
    flashToast(`已导入设计（完整状态替换）：${sImp.type} @ ${sImp.porosity}% · k=${sImp.cellSize}${nc.length ? `（注意：${nc.join('；')}）` : ''}`);
  }
  {
    const btnImp = document.getElementById('btn-import');
    const fileImp = document.getElementById('import-design-file') as HTMLInputElement | null;
    if (btnImp && fileImp) {
      btnImp.addEventListener('click', () => {
        if (isDesktop()) {
          void openProject().then((r) => {
            if (r.ok && r.text != null) {
              try {
                applyDesignFile(r.text);
                markCleanAfterLoad(r.path ?? null);
                void setProjectDirty(false);
              } catch (e) {
                flashToast('导入失败：' + (e instanceof Error ? e.message : String(e)));
              }
            } else if (!r.canceled) {
              flashToast('打开失败：' + (r.error ?? '未知错误'));
            }
          });
          return;
        }
        fileImp.click();
      });
      fileImp.addEventListener('change', () => {
        const f = fileImp.files?.[0];
        if (!f) return;
        const rd = new FileReader();
        rd.onload = () => {
          try { applyDesignFile(String(rd.result ?? '')); }
          catch (e) { flashToast('导入失败：' + (e instanceof Error ? e.message : String(e))); }
          fileImp.value = '';
        };
        rd.readAsText(f);
      });
    }
  }

  // R2：拖拽 .tpmsproj 打开（仅该后缀，不抢 CSV/STL 拖放）
  bindFileDrop(applyDesignFile);

  // ── Desktop 工程闭环（M3）：保存/打开 .tpmsproj + 菜单 + 标题脏标记 ──
  {
    const saveNow = async (saveAs: boolean): Promise<void> => {
      const s = getState();
      const design = buildDesignFile(s);
      const content = JSON.stringify(design, null, 2);
      const suggested = `tpms-${s.type}-p${s.porosity}`;
      const r = await saveProject(content, suggested, { saveAs });
      if (r.ok && r.path) flashToast(`工程已保存：${r.path}`);
      else if (!r.canceled) flashToast('保存失败：' + (r.error ?? '未知错误'));
    };
    onDesktopMenuSave((mode) => { void saveNow(mode === 'saveAs'); });
    onDesktopProjectLoaded((payload) => {
      try {
        applyDesignFile(payload.text);
        markCleanAfterLoad(payload.path);
        void setProjectDirty(false);
        flashToast(`已打开工程：${payload.path}`);
      } catch (e) {
        flashToast('打开工程失败：' + (e instanceof Error ? e.message : String(e)));
      }
    });
    onDesktopNavigate((target) => {
      if (target === 'harness') {
        // 同应用内切驾驶舱（file 协议相对 harness.html）
        const url = new URL('./harness.html', location.href).href;
        location.href = url;
      } else {
        const url = new URL('./index.html', location.href).href;
        if (location.href !== url) location.href = url;
      }
    });
    // Desktop Ctrl+S = 原地保存工程（Web 保持截图语义，见 shortcuts.ts）
    if (isDesktop()) {
      window.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 's' || e.key === 'S')) {
          e.preventDefault();
          e.stopPropagation();
          void saveNow(false);
        }
      }, true);
      // 本机工具链面板（仅桌面显示）
      const tcSect = document.getElementById('sect-toolchain');
      if (tcSect) tcSect.style.display = '';
      const tcStatus = document.getElementById('toolchain-status');
      const refreshToolchain = async (): Promise<void> => {
        if (!tcStatus) return;
        tcStatus.textContent = '探测中…';
        try {
          const list = await probeLocalToolchain();
          tcStatus.textContent = list.map((t) => `${t.available ? '✓' : '✗'} ${t.label}${t.version ? '：' + t.version : t.note ? '：' + t.note : ''}`).join('　');
        } catch (e) {
          tcStatus.textContent = '探测失败：' + (e instanceof Error ? e.message : String(e));
        }
      };
      document.getElementById('btn-probe-toolchain')?.addEventListener('click', () => { void refreshToolchain(); });
      document.getElementById('btn-cae-daemon')?.addEventListener('click', () => {
        void (async () => {
          const url = await getCaeDaemonBaseUrl();
          if (url) {
            await stopCaeDaemon();
            flashToast('cae-daemon 已停止');
          } else {
            const r = await startCaeDaemon();
            flashToast(r.ok ? `cae-daemon 已启动：${r.baseUrl}` : 'cae-daemon 启动失败：' + (r.error ?? ''));
          }
          const note = document.getElementById('toolchain-note');
          if (note) {
            const u = await getCaeDaemonBaseUrl();
            note.textContent = u ? `cae-daemon 运行中：${u}` : 'cae-daemon 未运行';
          }
        })();
      });
      void refreshToolchain();
    } else {
      // Web 在线版：不隐藏入口（评审看不见能力=死胡同），改为如实标注降级原因并禁用
      const tcSect = document.getElementById('sect-toolchain');
      if (tcSect) tcSect.style.display = '';
      const tcStatus = document.getElementById('toolchain-status');
      if (tcStatus) tcStatus.textContent = '网页在线版不可用：浏览器沙箱无本机进程权限，工具链探测与 cae-daemon 仅桌面版提供。';
      const tcNote = document.getElementById('toolchain-note');
      if (tcNote) {
        tcNote.textContent = '网页端不受影响、无需本地环境的能力：26 族实时重建、多曲线对比、形态学出图、科研报告卡、'
          + '水密 STL / 3MF / G-code / VTK / Abaqus INP / OpenFOAM polyMesh / CAE 脚本导出与复现包。'
          + '需要本机 Python / Gmsh / ABAQUS / OpenFOAM / COMSOL 串联时，请改用桌面版（同一份前端，零改动）。';
      }
      for (const id of ['btn-probe-toolchain', 'btn-cae-daemon']) {
        const btn = document.getElementById(id) as HTMLButtonElement | null;
        if (!btn) continue;
        btn.disabled = true;
        btn.title = '仅桌面版可用：浏览器无本机进程权限';
      }
    }
  }

  document.getElementById('btn-snap')?.addEventListener('click', () => {
    ctx.composer.render();
    const a = document.createElement('a');
    a.href = ctx.renderer.domElement.toDataURL('image/png');
    a.download = `tpms-${getState().type}-p${getState().porosity}-${Date.now()}.png`;
    a.click();
  });

  document.getElementById('btn-stl')?.addEventListener('click', () => {
    // 统一走导出中心路径：共享 HD 锁（此前该入口无锁，拖动后 350ms 内导出 preview 网格，两入口产物不一致）
    handleExport('stl');
  });
}

function bindViewerExtras(): void { // 查看器扩展工具（对比快照/卡尺/剖切导出）

  // 导出中心：VTK / VTI / Python / MATLAB / BibTeX / JSON 统一入口
  const exportMenu = document.getElementById('export-menu');
    // G-code 工艺读数
  const gcodeSyncInfo = () => {
    const layer = (document.getElementById('gcode-layer') as HTMLInputElement | null)?.value ?? '0.2';
    const line = (document.getElementById('gcode-line') as HTMLInputElement | null)?.value ?? '0.4';
    const nozzle = (document.getElementById('gcode-nozzle') as HTMLInputElement | null)?.value ?? '210';
    const bed = (document.getElementById('gcode-bed') as HTMLInputElement | null)?.value ?? '60';
    const preset = (document.getElementById('gcode-preset') as HTMLSelectElement | null)?.value ?? 'reprap';
    const lv = document.getElementById('gcode-layer-value');
    const linev = document.getElementById('gcode-line-value');
    const tv = document.getElementById('gcode-temp-value');
    const info = document.getElementById('gcode-info');
    if (lv) lv.textContent = Number(layer).toFixed(2);
    if (linev) linev.textContent = Number(line).toFixed(2);
    if (tv) tv.textContent = nozzle + ' / ' + bed;
    if (info) info.textContent = Number(layer).toFixed(2) + 'mm · ' + preset.toUpperCase();
  };
  for (const id of ['gcode-layer', 'gcode-line', 'gcode-nozzle', 'gcode-bed', 'gcode-preset']) {
    document.getElementById(id)?.addEventListener('input', gcodeSyncInfo);
    document.getElementById(id)?.addEventListener('change', gcodeSyncInfo);
  }
  const GCODE_KEY = 'tpms-gcode-process';
  try {
    const saved = JSON.parse(localStorage.getItem(GCODE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      // 恢复即夹取：UI 显示值必须等于生效值
      const clampNum = (id: string, lo: number, hi: number) => {
        const el = document.getElementById(id) as HTMLInputElement | null;
        if (!el || saved[id] === undefined) return;
        const v = Number(saved[id]);
        el.value = Number.isFinite(v) ? String(Math.min(hi, Math.max(lo, v))) : el.value;
      };
      clampNum('gcode-layer', 0.05, 0.6);
      clampNum('gcode-line', 0.2, 1.2);
      clampNum('gcode-nozzle', 160, 320);
      clampNum('gcode-bed', 0, 150);
      const preset = document.getElementById('gcode-preset') as HTMLSelectElement | null;
      if (preset && saved['gcode-preset'] !== undefined) {
        const raw = String(saved['gcode-preset']);
        preset.value = [...preset.options].some((o) => o.value === raw) ? raw : (preset.options[0]?.value ?? '');
      }
    }
  } catch { /* ignore */ }
  const gcodePersist = () => {
    try {
      const o: Record<string, string> = {};
      for (const id of ['gcode-layer', 'gcode-line', 'gcode-nozzle', 'gcode-bed', 'gcode-preset']) {
        const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
        if (el) o[id] = el.value;
      }
      localStorage.setItem(GCODE_KEY, JSON.stringify(o));
    } catch { /* ignore */ }
  };
  gcodeSyncInfo();
  for (const id of ['gcode-layer', 'gcode-line', 'gcode-nozzle', 'gcode-bed', 'gcode-preset']) {
    document.getElementById(id)?.addEventListener('change', gcodePersist);
  }

document.getElementById('btn-export')?.addEventListener('click', (e) => {
    e.stopPropagation();
    exportMenu?.classList.toggle('show');
  });
  document.addEventListener('click', (e) => {
    if (
      exportMenu?.classList.contains('show') &&
      !(e.target as HTMLElement).closest('#export-menu, #btn-export')
    ) {
      exportMenu.classList.remove('show');
    }
  });
  document.querySelectorAll('.xm-item').forEach((item) => {
    item.addEventListener('click', () => {
      handleExport(item.getAttribute('data-export'));
      exportMenu?.classList.remove('show');
    });
  });

  document.getElementById('btn-figure')?.addEventListener('click', enterFigureMode);

  document.getElementById('btn-fullscreen')?.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen();
    } else {
      document.exitFullscreen();
    }
  });

  document.getElementById('btn-sweep')?.addEventListener('click', runSweep);
  document.getElementById('sweep-cancel')?.addEventListener('click', () => { abortSweep(); });

  // 原有 A/B 截图对比视图（多构型 Comparison Lab 使用顶栏 btn-compare）
  document.getElementById('btn-compare-legacy')?.addEventListener('click', toggleCompare);
  document.getElementById('compare-close')?.addEventListener('click', () => {
    compareVisible = false;
    document.getElementById('compare-panel')!.style.display = 'none';
  });
  document.getElementById('compare-snap-a')?.addEventListener('click', () => captureSnapshot('A'));
  document.getElementById('compare-snap-b')?.addEventListener('click', () => captureSnapshot('B'));

  // 尺寸标注开关
  document.getElementById('btn-bbox')?.addEventListener('click', () => {
    const btn = document.getElementById('btn-bbox');
    if (!bboxAnnotation) {
      bboxAnnotation = new BoundingBoxAnnotation(ctx.scene);
      if (baseGeo) bboxAnnotation.update(baseGeo, domainWidthMm(getState()));
      btn?.classList.add('on');
    } else {
      bboxAnnotation.dispose();
      bboxAnnotation = null;
      btn?.classList.remove('on');
    }
  });

  // 游标卡尺开关
  document.getElementById('btn-caliper')?.addEventListener('click', () => {
    const btn = document.getElementById('btn-caliper');
    if (!caliperTool) {
      if (meshFill) {
        caliperTool = new CaliperTool(ctx.renderer, ctx.camera, ctx.scene, meshFill, currentMmPerWc());
        caliperTool.enable();
        btn?.classList.add('on');
      }
    } else {
      caliperTool.dispose();
      caliperTool = null;
      btn?.classList.remove('on');
    }
  });

  // SVG 截面导出
  document.getElementById('btn-slice-svg')?.addEventListener('click', () => {
    if (!baseGeo) return;
    const s = getState();
    // 几何顶点存于 wc 空间（经 0.33 缩放后显示），clipPlane 为世界坐标，
    // 需将其换算到几何空间再求交，否则截面位置/方向与屏幕显示不符。
    const localPlane = ctx.clipPlane.clone();
    localPlane.constant /= DISPLAY_SCALE;
    const svg = exportSliceSVG(baseGeo, localPlane, {
      type: s.type,
      slice: s.slice,
      iso: lastIsoUsed,
    });
    if (!svg) {
      flashToast('当前截面无可视交线，请调整 Slice 滑块后再试');
      return;
    }
    downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `TPMS_${s.type}_slice_${s.slice}.svg`);
  });

  // 统计面板切换（CSS 依据 .stat-overlay.open 显示 .stat-full）
  document.getElementById('stat-toggle')?.addEventListener('click', () => {
    document.getElementById('statbox')?.classList.toggle('open');
  });
}

function bindInverseCtHierStress(): void { // 逆向设计/CT/分形/应力引导

  // 窗口大小变化
  window.addEventListener('resize', () => {
    const container = document.getElementById('canvas-container');
    if (!container || container.clientWidth <= 0 || container.clientHeight <= 0) return;
    ctx.resize(container.clientWidth, container.clientHeight);
    requestRender(); // 按需渲染：视口变化重绘
  });

  // 空间梯度按钮
  // 【v4.0 阶段 I】逆向性能求解器
  let inverseReport: InverseReport | null = null;
  const invTargets = (): DesignTargets => {
    const eV = Number((document.getElementById('inv-e') as HTMLInputElement)?.value ?? 0);
    const kV = Number((document.getElementById('inv-k') as HTMLInputElement)?.value ?? 0);
    const pV = Number((document.getElementById('inv-p') as HTMLInputElement)?.value ?? 0);
    const t: DesignTargets = {};
    if (eV > 0) t.ETarget = eV / 10;
    if (kV > 0) t.kappaTarget = kV * 1e-8;
    if (pV > 0) t.porosityTarget = pV / 100;
    return t;
  };
  document.getElementById('inv-preset')?.addEventListener('change', async (e) => {
    const key = (e.target as HTMLSelectElement).value;
    const { INVERSE_PRESETS } = await import('./physics/inverse-design');
    const preset = INVERSE_PRESETS.find((ps) => ps.key === key);
    if (!preset) return;
    const set = (id: string, v: number) => {
      const el = document.getElementById(id) as HTMLInputElement | null;
      if (el) el.value = String(v);
      const val = document.getElementById(id + '-value');
      if (val) val.textContent = (id === 'inv-e' ? (v / 10).toFixed(1) : id === 'inv-p' ? String(Math.round(v)) : String(Math.round(v)));
    };
    set('inv-e', Math.round((preset.targets.ETarget ?? 0) * 10));
    set('inv-k', Math.round((preset.targets.kappaTarget ?? 0) * 1e8));
    set('inv-p', Math.round((preset.targets.porosityTarget ?? 0) * 100));
    flashToast(preset.description);
  });
  for (const [id, fmt, scale] of [['inv-e', (v: number) => (v / 10).toFixed(1), 0.1], ['inv-k', (v: number) => String(v), 1], ['inv-p', (v: number) => String(v), 1]] as const) {
    document.getElementById(id)?.addEventListener('input', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const val = document.getElementById(id + '-value');
      if (val) val.textContent = fmt(v);
      void scale;
      const sel = document.getElementById('inv-preset') as HTMLSelectElement | null;
      if (sel) sel.value = 'custom';
    });
  }
  document.getElementById('btn-inv-solve')?.addEventListener('click', async () => {
    const { solveInverse } = await import('./physics/inverse-design');
    const targets = invTargets();
    if (!targets.ETarget && !targets.kappaTarget && !targets.porosityTarget) {
      flashToast('请至少设置一个目标指标（E*/κ/P）');
      return;
    }
    inverseReport = solveInverse(targets);
    const top = inverseReport.solutions.slice(0, 3);
    const el = document.getElementById('inverse-result');
    if (el) {
      el.textContent = top.map((so, i) =>
        `${i + 1}. ${so.type} P=${(so.params.porosity * 100).toFixed(0)}% 单胞 ${so.params.cellSize.toFixed(1)}mm α=${so.params.anisotropy.toFixed(2)} → E*=${so.prediction.EGPa.toFixed(2)}GPa κ=${(so.prediction.kappaM2 * 1e8).toFixed(2)}e-8 m²（J=${so.objective.toExponential(1)}，${inverseReport!.elapsedMs.toFixed(1)}ms）`,
      ).join(' ｜ ');
    }
    flashToast(inverseReport.converged ? '反演收敛：目标指标全部命中（≤1e-3 相对残差）' : '反演完成：目标组合超出可行包络，已给出最优折中');
  });
  document.getElementById('btn-inv-apply')?.addEventListener('click', () => {
    if (!inverseReport) { flashToast('请先执行反演寻优'); return; }
    const best = inverseReport.solutions[0];
    // 尺寸契约（批六解锁）：求解器 cellSize=单胞 mm（连续 [1,5]）。采用绑定与 CLI 推荐
    // 一致：periods=3 + 总宽=3×单胞——单胞 mm 精确还原，κ∝单胞² 预测在最终尺度兑现。
    // 口径定案（2026-09-22）：求解器保持 [0.02,0.98] 宽域，回 UI 与滑块同域 [60,90] 钳制（NL/红队 D 同策略）
    const rawP = Math.round(best.params.porosity * 100);
    const porosity = Math.max(60, Math.min(90, rawP));
    const applyWidth = +(3 * best.params.cellSize).toFixed(2);
    pushHistory();
    setState({
      type: best.type,
      porosity,
      cellSize: 3,
      specimenSizeMm: applyWidth,
    });
    // 与 NL/预设等编程式应用路径统一：setState→syncUI→updateBadges→rebuild→HD
    // （此前缺 updateBadges → 应用后 document.title/徽标滞留旧族名）
    const sNew = getState();
    syncUI(sNew);
    updateBadges(sNew.type, sNew.model, sNew.material, sNew.structureMode);
    scheduleRebuild(false);
    scheduleHdUpgrade();
    const clampNote = porosity !== rawP ? `；孔隙率 ${rawP}% 超出 UI 域 [60,90]，已钳制为 ${porosity}%` : '';
    flashToast(`已应用最优解：${best.type}（P=${porosity}% · 总宽 ${applyWidth} mm = 3 周期 × 单胞 ${best.params.cellSize.toFixed(2)} mm）${clampNote}`);
    // 【批十五 P1-04】α 兑现核对：求解器 E 预测显式乘方向因子 α（inverse-design:92），
    // 但 UI 几何无可直接对应的 α 自由度（应力场引导的 anisotropy 是壁厚-应力耦合语义，
    // 不是代理的模量放大）——应用后的真实预测须按 α=1 + 应用参数（含钳制孔隙率）代回
    // 同一代理重算，目标缺口如实披露，不冒充"已采用即达标"。
    void import('./physics/inverse-design').then(({ forwardModel }) => {
      const recheck = forwardModel(best.type, porosity / 100, best.params.cellSize, 1);
      const t = invTargets();
      const eGap = (t.ETarget ?? 0) > 0 ? (recheck.EGPa / (t.ETarget as number) - 1) * 100 : null;
      const el = document.getElementById('inverse-result');
      if (el && eGap != null && Math.abs(eGap) > 1) {
        el.textContent += `\n⚠ 应用后核对（α 不可几何化，按 α=1 重算同代理）：E*=${recheck.EGPa.toFixed(2)} GPa vs 目标 ${(t.ETarget as number).toFixed(1)} GPa（${eGap > 0 ? '+' : ''}${eGap.toFixed(1)}%）——求解器预测 ${best.prediction.EGPa.toFixed(2)} 含 α=${best.params.anisotropy.toFixed(2)} 放大，UI 几何暂无对应自由度；如需方向增益请评估「应力场引导」近似或降目标。`;
      }
    });
  });

  // 【v4.0 阶段 V】CT 重构与制造偏差
  document.getElementById('btn-ct-demo')?.addEventListener('click', async () => {
    const { generateDemoCT, sampleDeviation, deviationColors } = await loadCtRecon();
    const s = getState();
    if (!baseGeo || s.model === 'strut') { flashToast('请先生成有效曲面（线框模式无偏差语义）'); return; }
    try {
      const recon = generateDemoCT({ type: s.type, periods: s.cellSize, structureMode: s.structureMode === 'gradient_shell' ? 'shell' : s.structureMode, iso: lastIsoUsed, R: 64, widthMm: 10, biasMm: 0.25, roughness: 0.15 });
      const pos = baseGeo.attributes.position.array as Float32Array;
      const vc = baseGeo.attributes.position.count;
      const { deviations, stats } = sampleDeviation(recon, pos, vc);
      const colors = deviationColors(deviations, Math.max(0.05, Math.max(Math.abs(stats.maxPositive), Math.abs(stats.maxNegative), 0.05)));
      baseGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      const mat = getMaterial(s.material, s.model);
      mat.vertexColors = true;
      mat.needsUpdate = true;
      requestRender();
      const el = document.getElementById('ct-result');
      if (el) el.textContent = `偏差统计（vs 名义 ${s.type}）：过充 +${stats.maxPositive.toFixed(3)} mm ｜ 欠肉 ${stats.maxNegative.toFixed(3)} mm ｜ RMS ${stats.rms.toFixed(3)} mm ｜ 均值 ${stats.mean.toFixed(3)} mm（CT 64³，体素 ${(10 / 64).toFixed(2)} mm）`;
      flashToast('CT 偏差分析完成：过充红 / 欠肉蓝 / 贴合白');
    } catch (err) {
      flashToast('CT 分析失败：' + (err instanceof Error ? err.message : String(err)));
    }
  });
  document.getElementById('btn-ct-clear')?.addEventListener('click', () => {
    baseGeo?.deleteAttribute('color');
    const mat = getMaterial(getState().material, getState().model);
    mat.vertexColors = false;
    mat.needsUpdate = true;
    requestRender();
    flashToast('已清除偏差着色');
  });

  // 【v3.0 阶段 V】多级分形 TPMS：启用 + 微曲面 + 频率/幅值
  document.getElementById('hier-enabled')?.addEventListener('click', () => {
    const s = getState();
    setState({ hierarchical: { ...s.hierarchical, enabled: !s.hierarchical.enabled } });
    syncUI(getState());
    scheduleRebuild(false);
  });
  document.querySelectorAll('[data-hier-micro]').forEach(btn => {
    btn.addEventListener('click', () => {
      setState({ hierarchical: { ...getState().hierarchical, microType: btn.getAttribute('data-hier-micro') as AppState['type'] } });
      syncUI(getState());
      scheduleRebuild(false);
    });
  });
  document.getElementById('hier-frequency')?.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    setState({ hierarchical: { ...getState().hierarchical, frequency: v } });
    const el = document.getElementById('hier-frequency-value');
    if (el) el.textContent = String(v);
    scheduleRebuild(true);
  });
  document.getElementById('hier-frequency')?.addEventListener('change', () => scheduleRebuild(false));
  document.getElementById('hier-amplitude')?.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    setState({ hierarchical: { ...getState().hierarchical, amplitude: v } });
    const el = document.getElementById('hier-amplitude-value');
    if (el) el.textContent = v.toFixed(2);
    scheduleRebuild(true);
  });
  document.getElementById('hier-amplitude')?.addEventListener('change', () => scheduleRebuild(false));

  // 【v3.0 阶段 IV】应力场引导：工况预设 + 壁厚耦合 + 各向异性
  document.querySelectorAll('[data-stress]').forEach(btn => {
    btn.addEventListener('click', () => {
      setState({ stress: { ...getState().stress, preset: btn.getAttribute('data-stress') as AppState['stress']['preset'] } });
      syncUI(getState());
      scheduleRebuild(false);
    });
  });
  document.getElementById('stress-strength')?.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    setState({ stress: { ...getState().stress, strength: v } });
    const el = document.getElementById('stress-strength-value');
    if (el) el.textContent = v.toFixed(2);
    scheduleRebuild(true);
  });
  document.getElementById('stress-strength')?.addEventListener('change', () => scheduleRebuild(false));
  document.getElementById('stress-anisotropy')?.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    setState({ stress: { ...getState().stress, anisotropy: v } });
    const el = document.getElementById('stress-anisotropy-value');
    if (el) el.textContent = v.toFixed(2);
    scheduleRebuild(true);
  });
  document.getElementById('stress-anisotropy')?.addEventListener('change', () => scheduleRebuild(false));
}

function bindNeuralManifold(): void { // 神经场锚点与流形映射

  // 【v7.0 Stage I】隐式神经拓扑（SIREN）：启用 + 专家锚点 + 8 维潜在滑块
  document.getElementById('neural-enabled')?.addEventListener('click', () => {
    const s = getState();
    setState({ neural: { ...s.neural, enabled: !s.neural.enabled } });
    syncUI(getState());
    scheduleRebuild(false);
  });
  document.querySelectorAll('[data-neural-anchor]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-neural-anchor'));
      try {
        const { neuralAnchor, expertName, expertCount } = await loadNeuralField();
        setState({ neural: { enabled: true, z: neuralAnchor(idx) } });
        flashToast(`神经拓扑锚点：${expertName(idx)}（潜在空间 ${expertCount()} 专家流形）`);
      } catch { /* 锚点越界不可能触达 */ }
      syncUI(getState());
      scheduleRebuild(false);
    });
  });
  for (let zi = 0; zi < 8; zi++) {
    const el = document.getElementById(`neural-z-${zi}`) as HTMLInputElement | null;
    if (!el) continue;
    el.addEventListener('input', () => {
      const s = getState();
      const z = [...s.neural.z];
      z[zi] = Number(el.value);
      setState({ neural: { ...s.neural, z } });
      const vEl = document.getElementById(`neural-z-${zi}-value`);
      if (vEl) vEl.textContent = Number(el.value).toFixed(1);
      updateNeuralStatus();
      scheduleRebuild(true);
    });
    el.addEventListener('change', () => scheduleRebuild(false));
  }

  document.querySelectorAll('[data-gradient]').forEach(btn => {
    btn.addEventListener('click', () => {
      setState({ gradientDir: btn.getAttribute('data-gradient') as AppState['gradientDir'] });
      syncUI(getState()); // 存量缺陷修复：本仓库 setState 不刷 UI，处理器负责同步高亮
      scheduleRebuild(false);
    });
  });

  // 着色模式按钮（智能禁用：场口径需混合或梯度双壳在场，非法点击 toast 引导）
  document.querySelectorAll('[data-coloring]').forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-coloring') as AppState['coloring'];
      if (mode === 'field' && !fieldAvailable(getState())) {
        flashToast('场权重着色需先开启「异构混合」或切换到「梯度双壳」');
        return;
      }
      setState({ coloring: mode });
      syncUI(getState()); // 本仓库惯例：setState 不自动刷 UI，处理器负责同步高亮
      scheduleRebuild(false);
    });
  });

  // 异构混合启用（智能着色联动：开启推荐 Field Map，关闭时若因混合而开的 Field Map 回退单色）
  // 【阶段 IV】非欧度规空间映射接线
  const MANIFOLD_LABEL: Record<string, string> = {
    identity: '无（平面周期）', cylinder: '圆柱弯曲', torus: '环面闭合', hyperbolic: '双曲径向', metric: '应力线各向异性', poincare: '庞加莱双曲度规',
  };
  // 非欧映射几何约束守卫（提示不阻断）：口径见 manifoldFoldWarning（R3-11 起按 mm 换算到 wc 域后比较；
  // 2026-09-20 走查登记后补齐运行时提示，此前仅 field-note 文档披露）
  const warnManifoldRadius = () => {
    const msg = manifoldFoldWarning(getState());
    if (msg) flashToast(msg);
  };
  const manifoldSel = document.getElementById('manifold-kind') as HTMLSelectElement | null;
  if (manifoldSel) {
    for (const [k, v] of Object.entries(MANIFOLD_LABEL)) {
      const o = document.createElement('option');
      o.value = k; o.textContent = v;
      manifoldSel.appendChild(o);
    }
    manifoldSel.addEventListener('change', () => {
      const st = getState();
      setState({ manifold: { ...st.manifold, kind: manifoldSel.value as AppState['manifold']['kind'] } });
      syncUI(getState());
      scheduleRebuild(false);
      warnManifoldRadius();
    });
  }
  const manifoldRadius = document.getElementById('manifold-radius') as HTMLInputElement | null;
  if (manifoldRadius) {
    manifoldRadius.addEventListener('input', () => {
      const st = getState();
      setState({ manifold: { ...st.manifold, radius: +manifoldRadius.value } });
      const mv = document.getElementById('manifold-radius-value');
      if (mv) mv.textContent = (+manifoldRadius.value).toFixed(1);
      scheduleRebuild(true);
    });
    manifoldRadius.addEventListener('change', () => { scheduleRebuild(false); warnManifoldRadius(); });
  }

  const hybridEnabled = document.getElementById('hybrid-enabled') as HTMLInputElement;
  if (hybridEnabled) {
    hybridEnabled.addEventListener('change', () => {
      const turningOn = hybridEnabled.checked;
      setState({ hybrid: { ...getState().hybrid, enabled: turningOn } });
      document.getElementById('hybrid-options')!.style.display = turningOn ? 'block' : 'none';
      document.getElementById('hybrid-blend')!.style.display = turningOn ? 'block' : 'none';
      // 着色联动：开→若纯色则推荐场权重；关→若场权重则回单色（显式 setState + syncUI，非静默）
      const s0 = getState();
      if (turningOn && s0.coloring === 'none') {
        setState({ coloring: 'field' });
        flashToast('已切换为「场权重」着色，直观呈现空间过渡带');
      } else if (!turningOn && s0.coloring === 'field') {
        setState({ coloring: 'none' });
      }
      syncUI(getState());
      scheduleRebuild(false);
    });
  }

  // 混合轴向按钮（x/y/z/radial）
  document.querySelectorAll('[data-hybrid-axis]').forEach(btn => {
    btn.addEventListener('click', () => {
      setState({ hybrid: { ...getState().hybrid, axis: btn.getAttribute('data-hybrid-axis') as AppState['hybrid']['axis'] } });
      syncUI(getState());
      scheduleRebuild(false);
    });
  });
}

function bindIsoGrad(): void { // C1 渐变等值场（三平台 + 过渡带）
  const toggle = document.getElementById('iso-grad-toggle') as HTMLButtonElement;
  if (toggle) {
    toggle.addEventListener('click', () => {
      const turningOn = !getState().isoGrad.enabled;
      setState({ isoGrad: { ...getState().isoGrad, enabled: turningOn } });
      syncUI(getState());
      scheduleRebuild(false);
    });
  }
  const bindSlider = (id: string, valId: string, key: 'hard' | 'soft' | 'band', fmt: (v: number) => string) => {
    const el = document.getElementById(id) as HTMLInputElement;
    if (!el) return;
    el.addEventListener('input', () => {
      const v = +el.value / (key === 'band' ? 100 : 100);
      setState({ isoGrad: { ...getState().isoGrad, [key]: key === 'band' ? v : (id === 'ig-hard' ? -Math.abs(v) : Math.abs(v)) } });
      const lab = document.getElementById(valId);
      if (lab) lab.textContent = fmt(key === 'band' ? v : (id === 'ig-hard' ? -Math.abs(v) : Math.abs(v)));
      scheduleRebuild(true);
    });
    el.addEventListener('change', () => { scheduleRebuild(false); scheduleHdUpgrade(); });
  };
  bindSlider('ig-hard', 'ig-hard-value', 'hard', (v) => v.toFixed(2));
  bindSlider('ig-soft', 'ig-soft-value', 'soft', (v) => '+' + v.toFixed(2));
  bindSlider('ig-band', 'ig-band-value', 'band', (v) => v.toFixed(2));
}

async function bindHybridCustom(): Promise<void> { // 多相混合与自定义公式

  // 过渡中心 / 宽度滑块（拖动 preview，松手 HD）
  const centerEl = document.getElementById('hybrid-center') as HTMLInputElement;
  if (centerEl) {
    centerEl.addEventListener('input', () => {
      setState({ hybrid: { ...getState().hybrid, blendCenter: +centerEl.value } });
      const v = document.getElementById('hybrid-center-value');
      if (v) v.textContent = (+centerEl.value).toFixed(2);
      scheduleRebuild(true);
    });
    centerEl.addEventListener('change', () => { scheduleRebuild(false); scheduleHdUpgrade(); });
  }
  const widthEl = document.getElementById('hybrid-width') as HTMLInputElement;
  if (widthEl) {
    widthEl.addEventListener('input', () => {
      setState({ hybrid: { ...getState().hybrid, blendWidth: +widthEl.value } });
      const v = document.getElementById('hybrid-width-value');
      if (v) v.textContent = (+widthEl.value).toFixed(2);
      scheduleRebuild(true);
    });
    widthEl.addEventListener('change', () => { scheduleRebuild(false); scheduleHdUpgrade(); });
  }

  // 异构混合类型 B
  document.querySelectorAll('[data-hybrid-type]').forEach(btn => {
    btn.addEventListener('click', () => {
      setState({ hybrid: { ...getState().hybrid, typeB: btn.getAttribute('data-hybrid-type') as AppState['hybrid']['typeB'] } });
      syncUI(getState());  // 红队 B m8：补高亮同步（data-hybrid-type handler 曾漏调——点击后 active 滞后到下次主状态变化）
      scheduleRebuild(false);
    });
  });

  // 混合函数
  document.querySelectorAll('[data-blend]').forEach(btn => {
    btn.addEventListener('click', () => {
      setState({ hybrid: { ...getState().hybrid, blendFunction: btn.getAttribute('data-blend') as AppState['hybrid']['blendFunction'] } });
      syncUI(getState());  // 2026-10-02 审查 M1：data-hybrid-type 同型漏网（点击后 active 高亮滞留）
      scheduleRebuild(false);
    });
  });

  // 自定义隐函数启用
  const customEnabled = document.getElementById('custom-enabled') as HTMLInputElement;
  if (customEnabled) {
    customEnabled.addEventListener('change', () => {
      const field = document.getElementById('custom-formula-field')!;
      field.style.display = customEnabled.checked ? 'block' : 'none';
      let hasFormula = false;
      if (customEnabled.checked) {
        setState({ type: 'custom' });
        // 公式为空时不立即重建（worker 会因缺公式报错），等公式输入事件触发
        const cf = document.getElementById('custom-formula') as HTMLTextAreaElement | null;
        hasFormula = !!cf && cf.value.trim().length > 0;
      } else {
        setState({ type: 'gyroid', customFormula: '' });
      }
      // custom 无权重项（隐藏权重面板），恢复时切回 gyroid 重建权重行；同步类型按钮 active
      syncUI(getState());
      updateBadges(getState().type, getState().model, getState().material, getState().structureMode);
      if (!customEnabled.checked || hasFormula) scheduleRebuild(false);
    });
  }

  // ── 各向异性模量曲面（RVE 均质化，τ-调制方向张量 → E(n) 球面热力图）──
  const rveBtn = document.getElementById('btn-rve');
  if (rveBtn) {
    rveBtn.addEventListener('click', async () => {
      const { orthotropicCompliance, sampleDirectionalGrid, directionalModulus } = await loadHomogenization();
      const st = getState();
      const canvas = document.getElementById('rve-canvas') as HTMLCanvasElement | null;
      const readout = document.getElementById('rve-readout');
      if (!canvas || !readout) return;
      try {
        const st2 = estimateAnisotropicStiffness(1 - st.porosity / 100, st.type);
        const E = st2.E;
        const nu = 0.3;
        // 6×6 S：正交各向异性 E_i + 统一 ν（近似耦合；S_ij = −ν_ij/E_j 形式的对角缩放）
        const S = orthotropicCompliance(E[0], E[1], E[2], nu);
        const grid = sampleDirectionalGrid(S, 36, 72);
        // Cool-Warm 热力图
        const ctx = canvas.getContext('2d')!;
        const W = canvas.width, H = canvas.height;
        const img = ctx.createImageData(W, H);
        for (let py = 0; py < H; py++) {
          const ir = Math.min(grid.rows, Math.floor((py / H) * (grid.rows + 1)));
          for (let px2 = 0; px2 < W; px2++) {
            const ic = Math.min(grid.cols - 1, Math.floor((px2 / W) * grid.cols));
            const v = grid.E[ir * grid.cols + ic];
            const t = grid.emax > grid.emin ? (v - grid.emin) / (grid.emax - grid.emin) : 0.5;
            // 蓝→白→红
            const r8 = t < 0.5 ? 60 + 195 * (t * 2) : 255;
            const g8 = t < 0.5 ? 80 + 155 * (t * 2) : 250 - 155 * (t - 0.5) * 2;
            const b8 = t < 0.5 ? 220 : 250 - 220 * (t - 0.5) * 2;
            const o = (py * W + px2) * 4;
            img.data[o] = r8; img.data[o + 1] = g8; img.data[o + 2] = b8; img.data[o + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
        canvas.style.display = 'block';
        const baseE = BASE_MODULUS[st.material === 'auto' ? 'tc4' : st.material] || BASE_MODULUS.tc4;
        readout.textContent = `E(x/y/z) = ${E.map((e) => (e * baseE).toFixed(2)).join(' / ')} GPa · E(n)∈[${(grid.emin * baseE).toFixed(2)}, ${(grid.emax * baseE).toFixed(2)}] GPa · E(100)=${(directionalModulus(S, 1, 0, 0) * baseE).toFixed(2)} GPa`;
      } catch (err) {
        readout.textContent = '计算失败：' + (err instanceof Error ? err.message : String(err));
      }
    });
  }

  // 自定义公式输入 + 沙箱实时校验（阶段 I：错误定位高亮 + 预设样例库）
  const customFormula = document.getElementById('custom-formula') as HTMLTextAreaElement;
  const customStatus = document.getElementById('custom-formula-status');
  if (customFormula) {
    /** 校验当前输入并刷新状态条；返回是否可重建（空/非法 → false） */
    let validateEquation: ((raw: string) => ReturnType<typeof import('./core/equation-parser').validateEquation>) | null = null;
    const ensureEq = async () => {
      if (!validateEquation) {
        const m = await loadEquationParser();
        validateEquation = m.validateEquation;
        return m;
      }
      return loadEquationParser();
    };
    const updateCustomStatus = (): boolean => {
      if (!customStatus) return true;
      const raw = customFormula.value.trim();
      if (!raw) { customStatus.hidden = true; customStatus.className = 'custom-status'; return false; }
      if (!validateEquation) {
        // 首次输入前 chunk 可能未就绪：先标待校验，异步补校验
        customStatus.hidden = false;
        customStatus.className = 'custom-status';
        customStatus.textContent = '… 校验器加载中';
        void ensureEq().then(() => updateCustomStatus());
        return true;
      }
      const res = validateEquation(raw);
      customStatus.hidden = false;
      if (res.ok) {
        const used: string[] = [];
        if (res.usage.coord) used.push('r/theta/phi');
        if (res.usage.k) used.push('k');
        if (res.usage.t) used.push('t');
        if (res.usage.iso) used.push('iso');
        customStatus.className = 'custom-status ok';
        customStatus.textContent = `✓ 语法有效${used.length ? ` · 引用参数：${used.join(' / ')}` : ''}`;
        return true;
      }
      customStatus.className = 'custom-status err';
      customStatus.textContent = `✗ 位置 ${res.pos}：${res.message}`;
      return false;
    };
    customFormula.addEventListener('input', () => {
      void ensureEq();
      const valid = updateCustomStatus();
      setState({ customFormula: customFormula.value.trim() });
      // 非法/空公式不触发重建（保留旧模型 + 错误提示），与启用开关的 hasFormula 守卫一致
      if (valid) scheduleRebuild(true);
      document.querySelectorAll('#custom-presets .chip').forEach((c) => c.classList.toggle('active', (c as HTMLElement).dataset.expr === customFormula.value.trim()));
    });
    customFormula.addEventListener('change', () => { if (updateCustomStatus()) scheduleRebuild(false); });

    // 预设样例芯片（点击回填 → 校验 → 重建）
    const presetRow = document.getElementById('custom-presets');
    if (presetRow) {
      const { EQUATION_PRESETS } = await ensureEq();
      for (const p of EQUATION_PRESETS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'chip';
        b.textContent = p.name;
        b.title = `${p.desc}\n${p.expr}`;
        b.dataset.expr = p.expr;
        b.addEventListener('click', () => {
          customFormula.value = p.expr;
          setState({ customFormula: p.expr });
          if (updateCustomStatus()) scheduleRebuild(false);
          presetRow.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === b));
        });
        presetRow.appendChild(b);
      }
    }
  }

}

function bindKeyboardUndo(): void { // 键盘快捷键与撤销（委托 src/ui/shortcuts.ts）
  bindKeyboardShortcuts({
    ctx,
    syncUI,
    updateBadges: (type, model, material, structureMode) => {
      updateBadges(type, model, material, structureMode ?? getState().structureMode);
    },
    updateStructureDesc,
    scheduleRebuild,
    requestRender,
    takeScreenshot,
    onResetView: () => {
      ctx.setCameraPreset('iso');
      document.querySelectorAll<HTMLButtonElement>('.cam-preset-btn[data-cam-preset]').forEach((b) => {
        b.classList.toggle('active', b.dataset.camPreset === 'iso');
      });
    },
  });
}


/** 检查孔隙率极值并弹出警告 */
function checkPorosityWarning(porosity: number): void {
  if (porosity < 30) {
    flashToast('警告：孔隙率 <30% 可能导致营养传输受限，不利于骨组织长入');
  } else if (porosity > 95) {
    flashToast('警告：孔隙率 >95% 结构极脆弱，机械强度可能不足');
  }
}

// flashToast → ui/toast.ts

/** 对比视图：捕获当前 3D 场景快照 */
let compareVisible = false;

function toggleCompare(): void {
  const panel = document.getElementById('compare-panel')!;
  compareVisible = !compareVisible;
  panel.style.display = compareVisible ? 'block' : 'none';
}

function captureSnapshot(side: 'A' | 'B'): void {
  // 显式定位渲染 canvas（依赖文档序的第一个 canvas 会因 loader/对比面板的 DOM 变化而脆弱）
  const canvas = document.querySelector('#canvas-container canvas') as HTMLCanvasElement;
  const dataUrl = canvas.toDataURL('image/png');
  const targetCanvas = document.getElementById(side === 'A' ? 'compare-canvas-a' : 'compare-canvas-b') as HTMLCanvasElement;
  const ctx2d = targetCanvas.getContext('2d')!;
  const img = new Image();
  img.onload = () => {
    targetCanvas.width = img.width;
    targetCanvas.height = img.height;
    ctx2d.drawImage(img, 0, 0);
  };
  img.src = dataUrl;
  flashToast(`已捕获 ${side} 侧快照`);
}

/** 快速截图函数 */
function takeScreenshot(): void {
  ctx.composer.render();
  const a = document.createElement('a');
  a.href = ctx.renderer.domElement.toDataURL('image/png');
  a.download = `tpms-${getState().type}-p${getState().porosity}-${Date.now()}.png`;
  a.click();
}

// ── UI 同步 ─────────────────────────────────────────────
function syncUI(s: AppState): void {
  const setVal = (id: string, val: number) => {
    const el = document.getElementById(id) as HTMLInputElement;
    if (el) el.value = String(val);
  };
  setVal('porosity', s.porosity);
  setVal('cell-size', s.cellSize);
  setVal('thickness', s.thickness);
  setVal('slice', s.slice);

  // 同步标签文本
  const pv = document.getElementById('porosity-value');
  if (pv) pv.textContent = `${s.porosity}%`;
  const cv = document.getElementById('cell-size-value');
  if (cv) cv.textContent = ['极低', '低', '中等', '高', '极高'][s.cellSize - 1];
  // 试样总宽显示（批六）：自动 / 显式值+派生单胞
  {
    const swv = document.getElementById('sw-value');
    const swInput = document.getElementById('sw-mm') as HTMLInputElement | null;
    const swAuto = document.getElementById('sw-auto') as HTMLButtonElement | null;
    if (swv) swv.textContent = s.specimenSizeMm != null
      ? `${s.specimenSizeMm} mm（单胞 ${(s.specimenSizeMm / s.cellSize).toFixed(2)}）`
      : '自动';
    if (swInput) swInput.value = s.specimenSizeMm != null ? String(s.specimenSizeMm) : '';
    if (swAuto) swAuto.classList.toggle('active', s.specimenSizeMm == null);
  }
  const tv = document.getElementById('thickness-value');
  if (tv) tv.textContent = s.thickness.toFixed(1);
  const sv = document.getElementById('slice-value');
  if (sv) sv.textContent = s.slice >= 99 ? '完整' : `${Math.round((s.slice + 100) / 2)}%`;
  // 加载端板滑块（URL 恢复/undo/预设后必然经过 syncUI）
  const epElSync = document.getElementById('endplate') as HTMLInputElement | null;
  if (epElSync) {
    epElSync.value = String(s.endplateMm);
    const ev2 = document.getElementById('endplate-value');
    if (ev2) ev2.textContent = s.endplateMm <= 0 ? '关' : `${s.endplateMm.toFixed(1)} mm`;
  }
  // 剖切轴向/反向按钮态
  document.querySelectorAll('[data-slice-axis]').forEach(el => {
    const ax = el.getAttribute('data-slice-axis');
    el.classList.toggle('active', ax === 'invert' ? !!s.sliceInvert : s.sliceAxis === ax);
  });

  // 自动旋转按钮
  document.getElementById('btn-rotate')?.classList.toggle('on', s.autoRotate);

  // 混合启用复选框
  const he = document.getElementById('hybrid-enabled') as HTMLInputElement | null;
  if (he) he.checked = s.hybrid.enabled;

  // 自定义公式复选框与公式框显隐（2026-10-02 审查 M5：NL reset/undo 后此前不回弹）
  const ce = document.getElementById('custom-enabled') as HTMLInputElement | null;
  if (ce) {
    ce.checked = s.type === 'custom';
    const cfField = document.getElementById('custom-formula-field');
    if (cfField) cfField.style.display = ce.checked ? 'block' : 'none';
  }

  // WebGPU 加速开关态（v3.0 阶段 I）
  document.getElementById('btn-gpu')?.classList.toggle('on', s.gpuAccelerate);

  // 自定义公式文本框（仅 custom 模式回填，避免覆盖用户正在输入）
  const cf = document.getElementById('custom-formula') as HTMLTextAreaElement | null;
  if (cf && s.type === 'custom') cf.value = s.customFormula;

  // Active 状态（基础分组）
  document.querySelectorAll('[data-type], [data-model], [data-structure], [data-container], [data-material]').forEach(el => {
    const key = el.getAttribute('data-type') || el.getAttribute('data-model') || el.getAttribute('data-structure') || el.getAttribute('data-container') || el.getAttribute('data-material');
    const prop = el.hasAttribute('data-type') ? 'type' : el.hasAttribute('data-model') ? 'model' : el.hasAttribute('data-structure') ? 'structureMode' : el.hasAttribute('data-container') ? 'containerShape' : 'material';
    el.classList.toggle('active', (s as any)[prop] === key);
  });
  // C2 扩展族折叠：当前类型落在折叠区内时自动展开（URL 恢复 / 预设 / 点击均覆盖）
  {
    const C2 = new Set(['octo','karcher','fks','fky','gprime','fcks','dprime','dp','dd','dg','fcky','cdd','slotp','fs','qstar','ws']);
    const more = document.getElementById('type-more-c2') as HTMLDetailsElement | null;
    if (more && C2.has(s.type)) more.open = true;
  }

  // Active 状态（梯度 / 混合类型 / 混合函数）
  document.querySelectorAll('[data-gradient]').forEach(el => {
    el.classList.toggle('active', (s as any).gradientDir === el.getAttribute('data-gradient'));
  });
  // 【v3.0 阶段 V】多级分形 UI 同步
  {
    const he = document.getElementById('hier-enabled');
    if (he) he.classList.toggle('on', s.hierarchical.enabled);
    document.querySelectorAll('[data-hier-micro]').forEach(el => {
      el.classList.toggle('active', (s as any).hierarchical.microType === el.getAttribute('data-hier-micro'));
    });
    const hf = document.getElementById('hier-frequency') as HTMLInputElement | null;
    if (hf) hf.value = String((s as any).hierarchical.frequency);
    const hfv = document.getElementById('hier-frequency-value');
    if (hfv) hfv.textContent = String((s as any).hierarchical.frequency);
    const ha = document.getElementById('hier-amplitude') as HTMLInputElement | null;
    if (ha) ha.value = String((s as any).hierarchical.amplitude);
    const hav = document.getElementById('hier-amplitude-value');
    if (hav) hav.textContent = (s as any).hierarchical.amplitude.toFixed(2);
    const hs = document.getElementById('hier-stats');
    if (hs && !s.hierarchical.enabled) hs.textContent = '';
    if (s.hierarchical.enabled) scheduleHierarchicalStats();
  }
  // 【v3.0 阶段 IV】应力引导 UI 同步
  document.querySelectorAll('[data-stress]').forEach(el => {
    el.classList.toggle('active', (s as any).stress.preset === el.getAttribute('data-stress'));
  });
  // 【v7.0 Stage I】神经拓扑 UI 同步
  {
    const ne = document.getElementById('neural-enabled');
    if (ne) ne.classList.toggle('on', s.neural.enabled);
    const no = document.getElementById('neural-options');
    if (no) no.style.display = s.neural.enabled ? 'block' : 'none';
    for (let zi = 0; zi < 8; zi++) {
      const el = document.getElementById(`neural-z-${zi}`) as HTMLInputElement | null;
      if (el) el.value = String(s.neural.z[zi] ?? 3);
      const vEl = document.getElementById(`neural-z-${zi}-value`);
      if (vEl) vEl.textContent = (s.neural.z[zi] ?? 3).toFixed(1);
    }
    updateNeuralStatus();
  }
  {
    const ss = document.getElementById('stress-strength') as HTMLInputElement | null;
    if (ss) ss.value = String((s as any).stress.strength);
    const ssv = document.getElementById('stress-strength-value');
    if (ssv) ssv.textContent = (s as any).stress.strength.toFixed(2);
    const sa = document.getElementById('stress-anisotropy') as HTMLInputElement | null;
    if (sa) sa.value = String((s as any).stress.anisotropy);
    const sav = document.getElementById('stress-anisotropy-value');
    if (sav) sav.textContent = (s as any).stress.anisotropy.toFixed(2);
  }
  document.querySelectorAll('[data-hybrid-type]').forEach(el => {
    el.classList.toggle('active', (s as any).hybrid.typeB === el.getAttribute('data-hybrid-type'));
  });
  document.querySelectorAll('[data-blend]').forEach(el => {
    el.classList.toggle('active', (s as any).hybrid.blendFunction === el.getAttribute('data-blend'));
  });

  // C1 渐变等值场控件态同步（URL 恢复/undo 后经 syncUI）
  const igToggle = document.getElementById('iso-grad-toggle') as HTMLButtonElement | null;
  if (igToggle) igToggle.textContent = s.isoGrad.enabled ? '关闭 z 向三平台渐变' : '开启 z 向三平台渐变';
  const igHard = document.getElementById('ig-hard') as HTMLInputElement | null;
  const igSoft = document.getElementById('ig-soft') as HTMLInputElement | null;
  const igBand = document.getElementById('ig-band') as HTMLInputElement | null;
  if (igHard) igHard.value = String(Math.round(Math.abs(s.isoGrad.hard) * 100));
  if (igSoft) igSoft.value = String(Math.round(s.isoGrad.soft * 100));
  if (igBand) igBand.value = String(Math.round(s.isoGrad.band * 100));
  const igHv = document.getElementById('ig-hard-value');
  if (igHv) igHv.textContent = s.isoGrad.hard.toFixed(2);
  const igSv = document.getElementById('ig-soft-value');
  if (igSv) igSv.textContent = '+' + s.isoGrad.soft.toFixed(2);
  const igBv = document.getElementById('ig-band-value');
  if (igBv) igBv.textContent = s.isoGrad.band.toFixed(2);
  const igVal = document.getElementById('iso-grad-value');
  if (igVal) igVal.textContent = s.isoGrad.enabled ? '渐变中' : '关闭';

  // 混合轴向按钮态 + 中心/宽度滑块值同步（URL 恢复/undo 后经 syncUI）
  document.querySelectorAll('[data-hybrid-axis]').forEach(el => {
    el.classList.toggle('active', (s as any).hybrid.axis === el.getAttribute('data-hybrid-axis'));
  });
  const hybridSubOn = (s as any).hybrid.enabled;
  document.getElementById('hybrid-options')!.style.display = hybridSubOn ? 'block' : 'none';
  document.getElementById('hybrid-blend')!.style.display = hybridSubOn ? 'block' : 'none';
  const hc = document.getElementById('hybrid-center') as HTMLInputElement | null;
  if (hc) {
    hc.value = String((s as any).hybrid.blendCenter);
    const hv = document.getElementById('hybrid-center-value');
    if (hv) hv.textContent = (s as any).hybrid.blendCenter.toFixed(2);
  }
  const hw = document.getElementById('hybrid-width') as HTMLInputElement | null;
  if (hw) {
    hw.value = String((s as any).hybrid.blendWidth);
    const hv = document.getElementById('hybrid-width-value');
    if (hv) hv.textContent = (s as any).hybrid.blendWidth.toFixed(2);
  }

  // 【阶段 IV】空间映射同步
  const msel = document.getElementById('manifold-kind') as HTMLSelectElement | null;
  if (msel) msel.value = s.manifold.kind;
  const mr = document.getElementById('manifold-radius') as HTMLInputElement | null;
  if (mr) { syncManifoldRadiusBounds(s); mr.value = String(s.manifold.radius); const mv = document.getElementById('manifold-radius-value'); if (mv) mv.textContent = s.manifold.radius.toFixed(1); }

  // 着色模式：高亮 + 场口径非法时置灰禁用（状态里残留的非法 'field' 由
  // effectiveColoring 在重建参数处优雅回退，这里只负责视觉一致）
  document.querySelectorAll('[data-coloring]').forEach(el => {
    const mode = el.getAttribute('data-coloring');
    el.classList.toggle('active', (s as any).coloring === mode);
    if (mode === 'field') (el as HTMLButtonElement).disabled = !fieldAvailable(s);
  });

  // 权重滑块行按当前曲面类型整体重建（类型/预设/undo/URL 恢复后必然经过 syncUI）
  refreshWeightsUI();
}

/** 重建公式权重滑块并接线（拖动预览 / 松手正式重建） */
function refreshWeightsUI(): void {
  const s = getState();
  refreshWeightUI(
    s.type,
    [...s.weights],
    (idx, val) => {
      const w = [...getState().weights] as [number, number, number, number];
      w[idx] = val;
      setState({ weights: w });
      scheduleRebuild(true);
    },
    () => {
      scheduleRebuild(false);
      scheduleHdUpgrade();
    },
  );
}

