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
import { WorkerBridge, WorkerRequestSupersededError } from './worker/worker-bridge';
import {
  runCompressionDigitalTwinAsync,
  cancelCompressionDigitalTwin,
  runLevelSetAsync,
  cancelLevelSet,
  HeavySimCancelledError,
  isHeavySimCancelledError,
} from './worker/heavy-sim-bridge';
import TpmsWorker from './worker/tpms-worker.ts?worker';
import type { WorkerResponse, AppState, BuildParams, MaterialPreset } from './types';
import type { ColoringMode, SliceAxis } from './types';
import { computePhysicsMetrics, estimateAnisotropicStiffness, BASE_MODULUS, BASE_YIELD_STRENGTH, plateauStress } from './physics/gibson-ashby';
import { analyzeTortuosity3D } from './physics/tortuosity';
import { makeZGrad } from './core/iso-grad';
import { radialGradTransform, schwarzPPhase, radialGradThresholdAt } from './core/radial-grad';
import { regionWeight } from './core/region-grad';
import { marchingTetrahedra } from './geometry/marching-tetrahedra';
import { buildSurface } from './geometry/surface-nets';
import { computeVertexColors, sampleCoolWarmInto } from './geometry/vertex-coloring';
import { evaluateFieldGPU, probeGpuAvailability, type GpuFieldConfig } from './geometry/webgpu-evaluator';
import { analyzeSection, analyzeIslands3D, isSolidAt, analyticFieldValue, type SectionAnalysisParams } from './physics/percolation-analysis';
import { mapGeometry } from './core/manifold-mapping';
import type { PhysicsMetrics } from './types';
import { getCompiledCustomFormula, getTpmsFunction, TPMS_FUNCTIONS, getDefaultWeights } from './core/tpms-functions';
import { solveIsoAnalytic } from './core/porosity-solver';
import { analyzeHierarchical } from './core/hierarchical-functions';
import { computeCrush, computeModal } from './physics/impact-energy';
import { downloadBlob, downloadText } from './export/download';
import { baseIso, buildVtiField } from './export/vti-field';
import { hashArray } from './utils/hash-array';
import { geoCache, geoCacheSet, geoCacheTouch, cacheKey } from './geometry/geo-cache';
import { initTheme } from './ui/theme';
import { flashToast } from './ui/toast';
import { showBlockCard } from './ui/blockCard';
import { bindKeyboardShortcuts, toggleShortcutHelp } from './ui/shortcuts';
import { initGestures } from './ui/gestures';
import { DISPLAY_SCALE, RES_CAP_HD, effectiveMmFactor, hdResolution, l2Resolution } from './core/units';
import { auditMeshIndices } from './core/mesh-audit';
import { EXPORT_ESCALATE_PER_PERIOD, buildExportBlockRecommendations } from './core/export-gate-recs';
import { parseNL, type NLIntent } from './core/nl-agent';
// 方向 A（2026-11-11）：NL 助手 LLM 合流——契约单源桥 + 浏览器 provider + Agent 循环
import { runAgent, type ToolImpl, type ToolExecResult } from './core/agent-run';
import { agentListExec, agentEstimateExec, agentParetoExec, resolveScenarioPreset } from './core/agent-tools-shared';
import { serveBridge, type BridgeResult } from './core/iframe-bridge';
import {
  createBrowserProvider, loadAgentCfg, saveAgentCfg, getByoKey, setByoKey,
  BrowserLlmError, DEFAULT_ENDPOINTS, DEFAULT_MODELS, type AgentCfg,
} from './core/llm-provider-browser';
import type { YieldCriterionKind } from './physics/yield-surface';
import type { YieldViewer } from './viewers/yield-viewer';
import type { PhononicResult } from './physics/phononic-bandgap';
import type { TissueResult } from './physics/tissue-growth';
import type { InverseReport, DesignTargets } from './physics/inverse-design';
import { forwardModel, forwardModelHybrid } from './physics/inverse-design';
import { paretoFront, nearestFrontCandidates } from './physics/ml-surrogate';
import { DEFAULT_STATE } from './types';
import { BoundingBoxAnnotation } from './measure/bounding-box-annotation';
import { CaliperTool } from './measure/caliper';
import { exportSliceSVG } from './measure/svg-slice-exporter';
import { bindWizard, bindTierChrome } from './ui/wizard-controller';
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
  LABEL,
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
let baseGeo: THREE.BufferGeometry | null = null;
let meshFill: THREE.Mesh | null = null;
let meshStrut: THREE.LineSegments | null = null;
let lastPorosityEstimate = 0;
/** exact 路径一次性网格割线：解析 iso* 后若网格实测偏差大，用斜率再调一档（防环：forceExactIso 只消费一次） */
let pendingExactFix: { target: number; slope: number; iso: number; band?: [number, number]; stateSig?: string } | null = null;
let forceExactIso: { iso: number; stateKey: string } | null = null;
/** 同状态最后一次 exact 完成帧 iso（含割线）——导出侧复用，避免只拿解析根与屏幕不一致 */
let lastExactIso: { iso: number; stateSig: string } | null = null;
/** 当前 in-flight 构建是否走 exact（preview/legacy 二分不得写入 lastExactIso） */
let lastBuildUsedExact = false;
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
let activeBuild: { id: number; requestKey: string; generation: number } | null = null;
/** 请求指纹对应当前画面中的几何；用于导出前识别“同分辨率但旧状态”。 */
let lastAppliedGeometryKey: string | null = null;
/** 水平集“应用”是有意保留的低分辨率派生几何，需单独允许导出。 */
let levelsetOverrideStateKey: string | null = null;

function gpuConfigOf(params: BuildParams): GpuFieldConfig {
  return {
    type: params.type,
    weights: params.weights,
    periods: params.periods,
    thickness: params.thickness,
    iso: params.iso,
    customFormula: params.customFormula,
    hybrid: { ...params.hybrid, axis: params.hybrid.axis ?? 'x' },
  };
}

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
function meshContTag(): string {
  return meshCont ? `|MC${meshCont.tris}:${meshCont.name}:${meshCont.scale}:${meshCont.blend}` : '';
}

function buildRequestKey(s: Readonly<AppState>, resolution: number): string {
  return `${cacheKey(s, resolution)}${meshContTag()}|C${effectiveColoring(s)}`;
}

/** 几何本身的状态指纹：材质/着色等渲染偏好不应使派生网格失效。 */
function geometryStateKey(s: Readonly<AppState>): string {
  return cacheKey(s, 0) + meshContTag();
}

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

/** 生效 wc→mm 因子（批六）：显式总宽优先，null=自动（1 period=1mm）。 */
function effMm(s: Readonly<AppState>): number {
  return effectiveMmFactor(s.cellSize, s.specimenSizeMm);
}

/** 显式总宽 mm（INP/尺寸契约等以"总宽"为入参的消费点）；null=自动（=周期数 mm）。 */
function effWidthMm(s: Readonly<AppState>): number {
  return s.specimenSizeMm ?? s.cellSize;
}

const SWEEP_BUILD_TIMEOUT_MS = 60_000;

/**
 * 完整重建派发（rebuild 非 preview 路径与 HD 升级共用）：GPU 可用则预计算场后入队。
 * `waitForResult` 仅供需要严格请求生命周期的调用方（当前为参数扫描）使用；
 * 普通交互仍保持 fire-and-forget，避免把 UI 事件链改成 Promise。
 */
function dispatchFullBuild(
  params: BuildParams,
  stateKey: string,
  waitForResult = false,
): Promise<WorkerResponse> | undefined {
  const s = getState();
  const generation = ++buildGeneration;
  const seq = ++gpuSeq;
  // 先使旧 Worker id 失效，再进行可能耗时的 GPU 预计算；这样旧响应
  // 不能在新请求尚未 postMessage 的窗口内唤醒参数扫描。
  bridge.invalidate();
  activeBuild = null;
  levelsetOverrideStateKey = null;
  const isCurrent = (): boolean =>
    generation === buildGeneration && seq === gpuSeq
      && buildRequestKey(getState(), params.resolution) === stateKey;
  const submit = (buildParams: BuildParams): Promise<WorkerResponse> | undefined => {
    if (!isCurrent()) throw new WorkerRequestSupersededError();
    if (waitForResult) {
      const completion = bridge.buildAndWait(buildParams, SWEEP_BUILD_TIMEOUT_MS);
      activeBuild = { id: bridge.latestRequestId, requestKey: stateKey, generation };
      return completion;
    }
    const id = bridge.build(buildParams);
    activeBuild = { id, requestKey: stateKey, generation };
    return undefined;
  };
  // 神经场走 SIREN 前向（WebGPU 指令 IR 不感知）——enabled 时强制 CPU 管线
  if (!s.gpuAccelerate || gpuUsable === false || params.resolution < 48 || params.neural?.enabled
    || (params.stress?.preset !== undefined && params.stress.preset !== 'none')
    || params.hierarchical?.enabled) {
    return submit(params);
  }

  // GPU 预计算失败时回退到 CPU；若参数已变化，则以“被更新请求淘汰”结束
  // 等待者，避免旧任务在扫描中悄悄挂起。
  const task = (async (): Promise<WorkerResponse | undefined> => {
    let gpuParams: BuildParams = params;
    try {
      const res = await evaluateFieldGPU(gpuConfigOf(params), params.resolution);
      if (!isCurrent()) throw new WorkerRequestSupersededError();
      if (!res) {
        gpuUsable = false;
        setGpuStatusText('WebGPU 不可用 · CPU 管线回退');
      } else {
        gpuUsable = true;
        setGpuStatusText(`WebGPU V 场 ${res.gpuMs.toFixed(1)} ms · ${params.resolution}³`);
        gpuParams = { ...params, gpuVField: res.v };
      }
    } catch (err) {
      if (err instanceof WorkerRequestSupersededError) throw err;
      if (!isCurrent()) throw new WorkerRequestSupersededError();
      gpuUsable = false;
      setGpuStatusText('WebGPU 计算失败 · CPU 管线回退');
    }

    return submit(gpuParams);
  })();

  if (waitForResult) return task as Promise<WorkerResponse>;
  // No Promise is exposed to ordinary UI callers. Keep the fallback catch here
  // so a GPU adapter/runtime rejection cannot become an unhandled rejection.
  void task.catch((err: unknown) => {
    if (err instanceof WorkerRequestSupersededError) return;
    if (!isCurrent()) return;
    onWorkerError(err instanceof Error ? err.message : String(err));
  });
  return undefined;
}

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
});

// ── 按需渲染（P2-3，对齐单文件版方案）──────────────────────
// 空闲（无自动旋转、阻尼已静止、无交互）时彻底停止 RAF，省 GPU；
// controls.update() 返回 true（阻尼/自动旋转仍在推进）则自动续帧。
let rafScheduled = false;
function requestRender(): void {
  if (rafScheduled) return;
  rafScheduled = true;
  animId = requestAnimationFrame(renderFrame);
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

// ── WebGPU 弹塑性压溃仿真（v6.0 阶段 I）──────────────────────
// 体素化当前 TPMS（与 surface-nets 同约定：场排序二分到目标固相率），
// 位移加载压至 4%，von Mises 逐帧映射顶点色（Cool-Warm 同源 LUT）。
let plasRunning = false;

function voxelizeCurrentTPMS(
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
        // 解析族优先用与 isSolidAt 同源的解析场（单一语义源）：查表版插值噪声会翻转
        // 边界格、劣化细长骨架的顶底承载路径（2026-09-20 探针实证：同参数解析掩码
        // 收敛至 ε=2%、查表掩码步 2 即败）；非解析族回退查表
        const av = analyticFieldValue(st.type, wx, wy, wz, st.weights);
        V[ix + iy * R + iz * R * R] = av !== null ? av : fn(wx, wy, wz, st.weights);
      }
    }
  }
  const sorted = Float64Array.from(V).sort();
  const targetSolid = Math.max(0.02, Math.min(0.98, 1 - st.porosity / 100));
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round(targetSolid * sorted.length)));
  const iso = sorted[idx];
  // 容器裁剪（与 surface-nets boundAt 同域：cylinder px²+py²<1 且 |pz|<1）
  // 端板融合（mm→wc 域换算，镜像 surface-nets 端板语义）——曾缺失导致圆柱/端板模型被按立方无端板模拟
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
  // 承载主干滤波（Q2 修复①生产化 2026-11-04，参考实现=probe_dt_q2_diag.mjs --prune v2）：
  // 6-连通 z 贯通主分量 + 递归死端（悬臂链）剥离——替代旧「触任意边界」剪除。
  // 机构学依据（Gemini 五轮核准）：棱邻接体素对=圆柱铰 N_mech=1，不贯通/悬臂体素
  // 是 consistent 切线失 SPD 与 PCG 零空间死循环的机构零空间源；单轴压缩下本就
  // 无承载路径，剔除物理正当，剔除量在结果文案如实分项披露。
  // 旧口径下 R=6 粗网格 × 高孔隙支化几何天然产生悬浮碎片致 K 奇异（2026-09-20
  // 走查实证默认档 k=2/k=3 均 100% 失败）——门 27/28 喂合成连通掩码测不到该路径
  const { islands, dangling } = prune(solid, R);
  return { solid, pruned: islands + dangling, prunedDetail: `孤岛 ${islands} + 悬臂 ${dangling}` };
}

function drawPlasticityCurve(res: { curve: { strain: number; reaction: number }[] }): void {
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

function setSimProgress(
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

function runPlasticityDemo(): boolean {
  if (plasRunning) return false;
  const btn = document.getElementById('btn-plasticity') as HTMLButtonElement | null;
  const out = document.getElementById('plas-result');
  const st0 = getState();
  if (st0.structureMode !== 'solid_network') {
    // 诚实守卫：壳类模式的固相定义是 |V−bias|<t/2（双壁），体素化口径仅支持 solid_network——
    // 曾静默按错误几何求解（2026-08-29 对抗审查定案）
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
  // 让 toast 与进度条先绘制
  plasTimer = setTimeout(async () => {
    plasTimer = null;
    try {
      if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消弹塑性压溃仿真');
      const { pruneUnloadedVoxels } = await loadDigitalTwin();
      if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消弹塑性压溃仿真');
      const { mapElementFieldToVertexColors } = await loadPlasticityColor();
      if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消弹塑性压溃仿真');
      const st0 = getState();
      // R=6（216 体素）实测：75% 孔隙率剪除孤岛后骨架不跨上下承载面，首步即发散
      // （坍塌 @ε=null、PEEQ 0、DT/GA 全空读数）——R=8（512 体素）为默认档可解分辨率
      const R = 8;
      const { solid, pruned, prunedDetail } = voxelizeCurrentTPMS(R, pruneUnloadedVoxels);
      if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消弹塑性压溃仿真');
      const mat = st0.material === 'auto' ? 'tc4' : st0.material;
      // 单位坑：BASE_YIELD_STRENGTH 为 MPa、BASE_MODULUS 为 GPa——σy/E 须 ×1e-3 换算
      const syRel = (BASE_YIELD_STRENGTH[mat] ?? 880) / ((BASE_MODULUS[mat] ?? 110) * 1000);
      const t0 = performance.now();
      const res = await runCompressionDigitalTwinAsync(
        {
          R, solid, porosity: st0.porosity / 100, sigmaYRatio: syRel, failureStrain: 0.02,
          hardening: 0.05, steps: 8, maxStrain: 0.04, tol: 1e-5, type: st0.type,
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
      const last = { maxPEEQ: res.peeq.length ? res.peeq.reduce((a, b) => Math.max(a, b), 0) : 0 };
      // ── 视口动画：von Mises → Cool-Warm 顶点色 ──
      const geo = baseGeo;
      const pos = geo?.getAttribute('position')?.array as Float32Array | undefined;
      const colorAttr = geo?.getAttribute('color') as THREE.BufferAttribute | undefined;
      const origColors = colorAttr ? (colorAttr.array as Float32Array).slice() : null;
      if (geo && pos) {
        let vmMaxAll = 0;
        for (let i = 0; i < res.vonMises.length; i++) vmMaxAll = Math.max(vmMaxAll, res.vonMises[i]);
        // 无 color 属性时补一个（着色管线会在下次重建时自然接管）
        if (!geo.getAttribute('color')) {
          geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pos.length), 3));
        }
        const colors = mapElementFieldToVertexColors(pos, R, res.vonMises, 0, vmMaxAll || 1, sampleCoolWarmInto);
        (geo.getAttribute('color').array as Float32Array).set(colors);
        geo.getAttribute('color').needsUpdate = true;
        requestRender();
        // 4s 后恢复原着色（期间任意参数变更触发的重建会自然覆盖）
        setTimeout(() => {
          if (origColors && colorAttr && geo.getAttribute('color')) {
            (colorAttr.array as Float32Array).set(origColors);
            colorAttr.needsUpdate = true;
            requestRender();
          }
        }, 4000);
      }
      drawPlasticityCurve(res);
      if (out) {
        out.textContent = `数字孪生压溃 R=${R} · ${res.allConverged ? '全步收敛 ✓' : `⚠ ${res.collapsed ? `坍塌 @ε=${res.collapseStrain != null ? res.collapseStrain.toFixed(3) : '首步'}` : '未收敛步'}`} · ${dt}s · `
          + `σ_pl/E=${Number.isFinite(res.plateauStress) ? res.plateauStress.toExponential(2) : '—'} · 解析参照比 ${res.gaPrediction.toFixed(3)}（DT/参照=${Number.isFinite(res.calibrationRatio) ? res.calibrationRatio.toFixed(2) : '—'}）`
          + ` · 断裂死亡 ${res.totalDead} 单元 · PEEQ ${last.maxPEEQ.toExponential(2)}（材料 ${mat}：σy/E=${syRel.toFixed(4)}）`
          + (pruned > 0 ? ` · 已剔除 ${pruned} 个不承载体素（${prunedDetail}，粗网格碎片）` : '');
        if (!res.allConverged) out.textContent += '——高孔隙粗掩码鲁棒性有限（实测可解域：cellSize=1，坍塌检测属正常物理输出，后台 Worker 异步求解）';
      }
    } catch (err) {
      if (isHeavySimCancelledError(err) || ac.signal.aborted) {
        if (out) out.textContent = '弹塑性压溃仿真已取消';
        flashToast('已取消弹塑性压溃仿真');
      } else {
        if (out) out.textContent = `求解失败：${err instanceof Error ? err.message : String(err)}`;
        flashToast(`弹塑性压溃失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      if (plasAbort === ac) plasAbort = null;
      plasRunning = false;
      if (btn) btn.disabled = false;
      setSimProgress('plas', false);
    }
  }, 40);
  return true;
}

document.getElementById('btn-plasticity')?.addEventListener('click', runPlasticityDemo);
document.getElementById('btn-plas-cancel')?.addEventListener('click', () => {
  plasAbort?.abort('用户已取消弹塑性压溃仿真');
  cancelCompressionDigitalTwin('用户已取消弹塑性压溃仿真');
  if (plasTimer !== null) {
    clearTimeout(plasTimer);
    plasTimer = null;
    plasAbort = null;
    plasRunning = false;
    const btn = document.getElementById('btn-plasticity') as HTMLButtonElement | null;
    const out = document.getElementById('plas-result');
    if (btn) btn.disabled = false;
    setSimProgress('plas', false);
    if (out) { out.style.display = 'block'; out.textContent = '弹塑性压溃仿真已取消'; }
    flashToast('已取消弹塑性压溃仿真');
  }
});

// ── v9.0 试验曲线反演（experimental-fit UI 接线）──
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

// ── 批五 任务流卡（审查"以任务组织入口"首档）：设计→候选→制造检查→导出→试验分析连续入口 ──
// 状态口径：③制造检查/④导出记录完成时的设计指纹（geometryStateKey=cacheKey+meshContTag），
// 显示时与当前指纹比对，设计变更即转 stale（!）——不静默冒充结果仍对当前设计有效；
// ②Pareto 是全域扫描、⑤试验反演的输入是外部试验数据，均不随当前设计参数失效，不挂指纹。
const taskFlow = { mfgSig: null as string | null, exportSig: null as string | null, paretoDone: false, expfitDone: false };

function refreshTaskFlow(): void {
  const sig = geometryStateKey(getState());
  const badge = (name: string, state: 'done' | 'stale' | 'none', title = ''): void => {
    const el = document.querySelector<HTMLElement>(`[data-badge="${name}"]`);
    if (!el) return;
    el.className = 'tf-badge' + (state === 'none' ? '' : ' ' + state);
    el.textContent = state === 'done' ? '✓' : state === 'stale' ? '!' : '';
    el.title = title;
  };
  badge('design', 'done');
  badge('candidate', taskFlow.paretoDone ? 'done' : 'none');
  badge('mfg', taskFlow.mfgSig == null ? 'none' : taskFlow.mfgSig === sig ? 'done' : 'stale',
    taskFlow.mfgSig != null && taskFlow.mfgSig !== sig ? '设计已变更，制造检查结果过期——请重跑第③步' : '');
  badge('export', taskFlow.exportSig == null ? 'none' : taskFlow.exportSig === sig ? 'done' : 'stale',
    taskFlow.exportSig != null && taskFlow.exportSig !== sig ? '设计已变更，已导出文件不再对应当前设计' : '');
  badge('analyze', taskFlow.expfitDone ? 'done' : 'none');
}

function refreshGroupMoreButtons(): void {
  const rail = document.querySelector<HTMLElement>('.panel.controls');
  if (!rail) return;
  const compact = rail.classList.contains('mode-compact');
  rail.querySelectorAll<HTMLButtonElement>('.group-more-btn[data-reveal-group]').forEach((btn) => {
    const grpId = btn.dataset.revealGroup;
    const grp = grpId ? document.getElementById(grpId) : null;
    if (!grp) return;
    const hiddenCount = compact
      ? [...grp.querySelectorAll<HTMLElement>('.sect:not([data-tier="core"])')].filter(
          (s) => !s.classList.contains('sect-revealed'),
        ).length
      : 0;
    btn.classList.toggle('has-hidden', hiddenCount > 0);
    if (hiddenCount > 0) {
      const label = grpId === 'grp-optimize'
        ? `显示主动优化面板 (+${hiddenCount})`
        : grpId === 'grp-view'
          ? `显示本组高阶工具面板 (+${hiddenCount})`
          : grpId === 'grp-sim'
            ? `显示本组高阶仿真面板 (+${hiddenCount})`
            : `显示本组高阶研究面板 (+${hiddenCount})`;
      btn.textContent = label;
    }
  });
}

function revealTargetForNavigation(target: HTMLElement | null): void {
  if (!target) return;
  const rail = document.querySelector<HTMLElement>('.panel.controls');
  if (!rail || !rail.classList.contains('mode-compact')) return;
  if (target.classList.contains('sect')) {
    if (target.dataset.tier !== 'core') target.classList.add('sect-revealed');
  } else if (target.classList.contains('sgroup')) {
    const hasVisible = [...target.querySelectorAll<HTMLElement>('.sect')].some(
      (s) => s.dataset.tier === 'core' || s.classList.contains('sect-revealed'),
    );
    if (!hasVisible) {
      target.querySelectorAll<HTMLElement>('.sect').forEach((s) => s.classList.add('sect-revealed'));
    }
  }
  refreshGroupMoreButtons();
}

function bindTaskFlowCard(): void {
  const card = document.getElementById('taskflow');
  if (!card) return;
  const rail = document.querySelector<HTMLElement>('.panel.controls');
  const jumpTo = (id: string): void => {
    const sect = document.getElementById(id);
    if (!sect || !rail) return;
    revealTargetForNavigation(sect);
    if (sect instanceof HTMLDetailsElement) sect.open = true;
    rail.scrollTo({ top: sect.offsetTop - 6, behavior: 'smooth' });
  };
  card.querySelectorAll<HTMLButtonElement>('.tf-step').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const step = btn.dataset.step;
      if (step === 'design') {
        const g = document.getElementById('grp-geometry');
        revealTargetForNavigation(g);
        if (g && rail) rail.scrollTo({ top: g.offsetTop - 6, behavior: 'smooth' });
      } else if (step === 'candidate') jumpTo('sect-pareto');
      else if (step === 'mfg') jumpTo('sect-mfg');
      else if (step === 'analyze') jumpTo('sect-expfit');
      else if (step === 'export') {
        document.getElementById('btn-export')?.click();
        // tf-step 点击若继续冒泡到 document，会被导出菜单的外点关闭逻辑当成
        // "菜单外点击"而立即收起（btn-export 的 stopPropagation 只保护它自己的合成事件）
        e.stopPropagation();
      }
    });
  });
  refreshTaskFlow();
}
bindTaskFlowCard();
bindWizard({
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
  flashToast,
});
bindTierChrome();

// ── 侧栏精简/完整模式切换 + 快速检索过滤 ──
function bindSidebarSearchAndMode(): void {
  const rail = document.querySelector<HTMLElement>('.panel.controls');
  const modeSwitch = document.getElementById('sidebar-mode-switch');
  const searchInput = document.getElementById('sidebar-search') as HTMLInputElement | null;
  const clearBtn = document.getElementById('sidebar-search-clear');
  const countEl = document.getElementById('sidebar-search-count');
  const emptyEl = document.getElementById('sidebar-search-empty');
  if (!rail) return;

  const MODE_KEY = 'tpms-sidebar-mode';
  const sects = [...rail.querySelectorAll<HTMLDetailsElement>('.sect')];
  const groups = [...rail.querySelectorAll<HTMLElement>('.sgroup')];
  let savedOpen: boolean[] | null = null;

  const applyViewMode = (mode: 'compact' | 'full', persist = true): void => {
    const isCompact = mode === 'compact';
    rail.classList.toggle('mode-compact', isCompact);
    if (!isCompact) {
      sects.forEach((s) => s.classList.remove('sect-revealed'));
    }
    modeSwitch?.querySelectorAll<HTMLButtonElement>('.mode-opt[data-view-mode]').forEach((btn) => {
      const on = btn.dataset.viewMode === mode;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (persist) {
      try { localStorage.setItem(MODE_KEY, mode); } catch { /* ignore */ }
    }
    refreshGroupMoreButtons();
  };

  let initialMode: 'compact' | 'full' = 'full';
  try {
    const saved = localStorage.getItem(MODE_KEY);
    if (saved === 'compact' || saved === 'full') initialMode = saved;
  } catch { /* ignore */ }
  applyViewMode(initialMode, false);

  modeSwitch?.querySelectorAll<HTMLButtonElement>('.mode-opt[data-view-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.viewMode === 'compact' ? 'compact' : 'full';
      applyViewMode(m, true);
    });
  });

  rail.querySelectorAll<HTMLButtonElement>('.group-more-btn[data-reveal-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const grpId = btn.dataset.revealGroup;
      const grp = grpId ? document.getElementById(grpId) : null;
      if (!grp) return;
      grp.querySelectorAll<HTMLElement>('.sect').forEach((s) => s.classList.add('sect-revealed'));
      refreshGroupMoreButtons();
    });
  });

  const runFilter = (): void => {
    const raw = (searchInput?.value ?? '').trim();
    const terms = raw.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) {
      rail.classList.remove('searching');
      sects.forEach((s, i) => {
        s.classList.remove('sect-hidden', 'sect-match');
        if (savedOpen && i < savedOpen.length) s.open = savedOpen[i];
      });
      savedOpen = null;
      groups.forEach((g) => g.classList.remove('sgroup-empty'));
      if (countEl) countEl.textContent = '';
      clearBtn?.classList.remove('show');
      emptyEl?.classList.remove('show');
      refreshGroupMoreButtons();
      return;
    }

    if (!savedOpen) savedOpen = sects.map((s) => s.open);
    rail.classList.add('searching');
    let hits = 0;
    sects.forEach((s) => {
      const hay = (s.textContent || '').toLowerCase();
      const matched = terms.every((t) => hay.includes(t));
      s.classList.toggle('sect-hidden', !matched);
      s.classList.toggle('sect-match', matched);
      if (matched) {
        s.classList.add('sect-revealed');
        s.open = true;
        hits++;
      }
    });
    groups.forEach((g) => {
      const anyVisible = [...g.querySelectorAll<HTMLElement>('.sect')].some(
        (s) => !s.classList.contains('sect-hidden'),
      );
      g.classList.toggle('sgroup-empty', !anyVisible);
    });
    if (countEl) countEl.textContent = `${hits}/${sects.length}`;
    clearBtn?.classList.add('show');
    emptyEl?.classList.toggle('show', hits === 0);
  };

  searchInput?.addEventListener('input', runFilter);
  searchInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && searchInput.value) {
      e.preventDefault();
      searchInput.value = '';
      runFilter();
    }
  });
  clearBtn?.addEventListener('click', () => {
    if (!searchInput) return;
    searchInput.value = '';
    runFilter();
    searchInput.focus();
  });
}
bindSidebarSearchAndMode();

// ── 批二十 CAE 仿真工作台（静态命令生成器）：设计参数→sim 管线命令链，四点共识见
//    plans/2026-10-29_批二十-仿真工作台一期.md（显式双列映射不黑盒 / 一期仅 gyroid 诚实降级）──
function refreshSimBench(): void {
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

function bindSimBenchCard(): void {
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
bindSimBenchCard();

function bindExperimentalFit(): void {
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
      const { fitExperimentalCurve } = await loadExperimentalFit();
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
      taskFlow.expfitDone = true;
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
}
bindExperimentalFit();

// ── 制造几何检查卡（2026-10-24 审查「补齐制造检查」首档：壁厚/孔喉/封闭腔/连通性）──
// 体素化走 INP 导出同款主线程 buildVoxelModel；mm 尺度=effMm（显式总宽优先，自动=1 period=1mm）。
function bindManufacturingCard(): void {
  const btn = document.getElementById('btn-mfg');
  const outEl = document.getElementById('mfg-result');
  if (!btn || !outEl) return;
  btn.addEventListener('click', async () => {
    const s = getState();
    if (s.model === 'strut') { flashToast('制造检查暂支持曲面族（线框模式无壁厚语义）'); return; }
    // 【批十一 P1】体素口径守卫：混合/渐变/端板等配置开启时体素化结果不对应交付几何
    //（外部评估实证：配置切换而体素 SHA 恒同）——fail-closed 拒绝，不再静默审计均匀几何
    const voxUnsupported = voxelUnsupportedReasons(s);
    if (voxUnsupported.length) {
      flashToast('制造检查暂不支持：' + voxUnsupported.join('、') + '（体素口径为基础均匀多孔段，检查结果将不对应交付几何）——请关闭相关配置后重跑');
      return;
    }
    const num = (id: string, def: number, lo: number, hi: number) => {
      const v = Number((document.getElementById(id) as HTMLInputElement | null)?.value ?? def);
      return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;
    };
    const Rmfg = Math.round(num('mfg-res', 48, 24, 96));
    const minWall = num('mfg-minwall', 0.4, 0.05, 5);
    btn.textContent = '体素化中…';
    await new Promise((r) => setTimeout(r, 40));
    try {
      const exp = await loadExport();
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
      const { auditManufacturing } = await import('./physics/manufacturing-audit');
      const rep = auditManufacturing(vox, hMm, { minWallMm: minWall });
      const f2 = (v: number | undefined) => (v != null && Number.isFinite(v) ? v.toFixed(3) : '—');
      const warnTxt = rep.warnings.length
        ? '\n⚠ ' + rep.warnings.join('\n⚠ ')
        : '\n✓ 未触发阈值告警（阈值仅几何比对，工艺结论以实际设备/材料为准）';
      outEl.style.display = 'block';
      outEl.textContent =
        '最小壁厚（medial 旋转不变）：' + f2(rep.minWallMm.medial) + ' mm（轴向 x/y/z：'
          + rep.minWallMm.axial.map((v) => f2(v)).join(' / ') + '，上界口径）\n'
        + '主域孔喉：medial ' + f2(rep.minThroatMm.medial) + ' mm · 轴向 ' + f2(rep.minThroatMm.axialMin) + ' mm\n'
        + '封闭孔腔：' + rep.closedDomains + ' 个域 · 占孔隙 ' + (rep.closedPoreFraction * 100).toFixed(2) + '%\n'
        + '孔隙连通：主域占 ' + (rep.mainPoreFraction * 100).toFixed(1) + '%\n'
        + '体素 R=' + rep.R + '（h=' + rep.voxelSizeMm.toFixed(4) + ' mm，量化误差量级=h）'
        + warnTxt;
      taskFlow.mfgSig = geometryStateKey(s);
      refreshTaskFlow();
    } catch (err) {
      flashToast('制造检查失败：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      btn.textContent = '运行制造检查';
    }
  });
}
bindManufacturingCard();

// ── 多目标 Pareto 前沿探索器（2026-10-04 第二十四批）：解析代理扫 26 族 × 参数域 →
//    非支配前沿（E 力学 × κ 传质 × Sv 生物活性）→ 点击前沿点写回设计参数。
//    内核复用：paretoFront（ml-surrogate）+ forwardModel（inverse-design，与逆向求解器
//    同源公式——代理一致性由同一数学来源保证，无需独立校准）。
function bindParetoCard(): void {
  const btnGen = document.getElementById('btn-pareto-gen') as HTMLButtonElement | null;
  const btnClear = document.getElementById('btn-pareto-clear') as HTMLButtonElement | null;
  const canvas = document.getElementById('pareto-canvas') as HTMLCanvasElement | null;
  const note = document.getElementById('pareto-note');
  if (!btnGen || !btnClear || !canvas || !note) return;
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) return;
  type P = { E: number; kappa: number; sea: number; type: import('./types').TpmType; porosity: number; cellSize: number };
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
      taskFlow.paretoDone = true;
      refreshTaskFlow();
    // 域适配（log）
    const es = points.map((p) => Math.log10(p.E));
    const ks = points.map((p) => Math.log10(p.kappa));
    xDom = [Math.floor(Math.min(...es)) - 0.1, Math.ceil(Math.max(...es)) + 0.1];
    yDom = [Math.floor(Math.min(...ks)) - 0.1, Math.ceil(Math.max(...ks)) + 0.1];
    draw();
    note!.textContent = `扫描完成：${points.length} 设计点 → 非支配前沿 ${front.length} 点（三目标：E↑ 力学 · κ↑ 传质 · Sv↑ 生物活性；解析代理与逆向求解器同源）。点击前沿点写回参数；hover 显示读数。`;
  });
  btnClear.addEventListener('click', () => { points = []; front = []; hoverIdx = -1; targetStar = null; targetTop = []; draw(); taskFlow.paretoDone = false; refreshTaskFlow(); });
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
    syncUI(getState());
    // 徽标/title 与族按钮路径对齐（第十九批 NL 同型教训：漏 updateBadges → title 滞留旧族名）
    { const sb = getState(); updateBadges(sb.type, sb.model, sb.material, sb.structureMode); }
    scheduleRebuild(false);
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
bindParetoCard();

// ── 26 族画廊（同参数对比缩略 + 点击切族）──
// 口径：26 族统一零等值面 iso=0 + 各族默认权重（教科书形态）；桁架杆径由其默认
// 权重 w[0]=0.25 承载。逐族 buildSurface R24 同步提取 + rAF 让步分帧；
// three 离屏 128px 渲染缩略。
function bindGalleryCard(): void {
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
    const types = Object.keys(TPMS_FUNCTIONS) as import('./types').TpmType[];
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
            syncUI(getState());
            // 徽标/title 与族按钮路径对齐（漏 updateBadges → title 滞留旧族名，同 Pareto 写回同型缺）
            const sb = getState();
            updateBadges(sb.type, sb.model, sb.material, sb.structureMode);
            scheduleRebuild(false);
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
bindGalleryCard();

// ── C5 v9.0 外部 STL 保形容器（UI 摄入：文件 → SDF → buildParams 注入）──
let meshCont: { ab: ArrayBuffer; sdfCache: Map<number, Float32Array>; blend: number; name: string; scale: number; tris: number; volumePhys: number } | null = null;
/** B+ 专项（2026-09-13）：惰性档 SDF 一律走 Worker 异步预热——此前缓存 miss 在主线程
 * 同步 computeMeshSDF（分辨率切换/HD 升级触发新 R 档时 UI 冻结数秒，Release Notes
 * 「唯一算力边界」的残余半边）。同档并发共享一个 Promise；完成即 scheduleRebuild 重入。 */
let meshSdfSeq = 0;
const sdfEnsureJobs = new Map<number, Promise<void>>();
function meshSdfStatus(): HTMLElement | null {
  return document.getElementById('meshcont-status');
}
function meshSdfEnsure(R: number): Promise<void> {
  const n = R + 1;
  if (!meshCont || meshCont.sdfCache.has(n)) return Promise.resolve();
  let job = sdfEnsureJobs.get(n);
  if (job) return job;
  job = new Promise<void>((resolve, reject) => {
    const ab = meshCont!.ab.slice(0); // 原始 buffer 不转移（后续档位仍可拷贝）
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
    w.onmessage = (ev: MessageEvent) => {
      const d = ev.data as { ok?: boolean; id?: number; progress?: number; sdf?: Float32Array; domain?: { scale: number }; volumePhys?: number; error?: string };
      if (d.id !== id) return;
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
  sdfEnsureJobs.set(n, job);
  return job;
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
      .catch((e) => flashToast('失败：' + (e instanceof Error ? e.message : String(e))));
    return null;
  }
  return sdf;
}
function meshContParams(R: number): { containerMeshSdf?: Float32Array; containerBlend?: number; containerVolumePhys?: number } {
  if (!meshCont) return {};
  const sdf = meshSdfFor(R);
  return sdf ? { containerMeshSdf: sdf, containerBlend: meshCont!.blend, containerVolumePhys: meshCont!.volumePhys } : {};
}
function bindMeshContainer(): void {
  const fileInput = document.getElementById('meshcont-file') as HTMLInputElement | null;
  const status = document.getElementById('meshcont-status') as HTMLElement | null;
  const blendEl = document.getElementById('meshcont-blend') as HTMLInputElement | null;
  const blendVal = document.getElementById('meshcont-blend-value') as HTMLElement | null;
  if (!fileInput || !status || !blendEl || !blendVal) return;
  // 【SDF Worker 化】上传路径 HD 档预热移入 Worker（主线程曾同步 61s@12k 三角——大 STL 分钟级冻结）；
  // 成功后 Transferable 回传零拷贝入缓存并触发重建；非水密等 fail-closed 经 worker 协议结构化回传。
  let meshcontW: Worker | null = null;
  let meshcontWId = 0;
  // 快速连续选文件：FileReader 完成序 ≠ 选择序——用 seq 保证「后选的赢」
  let meshcontLoadSeq = 0;
  const load = (f: File): void => {
    const myLoad = ++meshcontLoadSeq;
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
        status.textContent = '✗ ' + f.name + ' SDF 计算超时（进度停更 180s，已终止 Worker）';
      }, 180_000);
      const feedWatchdog = () => { clearTimeout(upWatchdog); upWatchdog = setTimeout(() => {
        if (myLoad !== meshcontLoadSeq) return;
        meshcontW?.terminate(); meshcontW = null;
        status.textContent = '✗ ' + f.name + ' SDF 计算超时（进度停更 180s，已终止 Worker）';
      }, 180_000); };
      meshcontW.onmessage = (ev: MessageEvent) => {
        const d = ev.data as { ok: boolean; id: number; progress?: number; sdf?: Float32Array; domain?: { scale: number }; check?: { tris: number }; volumePhys?: number; error?: string };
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
          return;
        }
        meshCont = { ab, sdfCache: new Map([[R0 + 1, d.sdf]]), blend: meshCont?.blend ?? 0, name: f.name, scale: d.domain.scale, tris: d.check?.tris ?? 0, volumePhys: d.volumePhys ?? NaN };
        status.textContent = '✓ ' + f.name + '（' + (d.check?.tris ?? 0).toLocaleString() + ' 三角，归一化域' + (d.domain.scale * 2).toFixed(1) + 'mm 全宽）已启用 —— 重建中';
        if (getState().endplateMm > 0) { setState({ endplateMm: 0 }); flashToast('STL 容器与端板互斥：端板已禁用'); }
        scheduleRebuild(false);
      };
      meshcontW.onerror = (e) => {
        clearTimeout(upWatchdog);
        meshcontW?.terminate(); meshcontW = null;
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
        const res = directSlice(vox, 120, s.cellSize, {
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

// ── 【径向双族分区构型】bimodal 分区预览与导出（MT 提取器管线，2026-09-17）──
// 与 CLI `mesh --region-inner` 完全同源：两族场 smoothstep 凸组合（过渡带无额外零面）+
// 立方域裁剪（|X|,|Y|,|Z|−rb 半格内移）+ Marching Tetrahedra + δ=1e-6 焊接 + 自环过滤。
// surface-nets 在两族零面拓扑重组处结构性非流形（CLI 实测 nm 20~52 与 blend 无关）——
// 预览/导出均走 MT（radial-grad 先例同机理）。一次性预览卡：不进 rebuild 状态机、不写 URL/缓存。
function runRegionPipeline(outerType: string, innerType: string, rSplit: number, blend: number, cellSize: number, R: number): RadialGradBuild {
  const k = cellSize, invKP = 1 / (k * Math.PI);
  const rb = 1 - 0.5 / R;                    // clip 半格内移（CLI 同款：边界 corner 恒负防贴角退化）
  const fA = getTpmsFunction(outerType as Parameters<typeof getTpmsFunction>[0]);
  const fB = getTpmsFunction(innerType as Parameters<typeof getTpmsFunction>[0]);
  const w: Parameters<typeof fA>[3] = [1, 1, 1, 1];
  const field = (X: number, Y: number, Z: number) => {
    const s = regionWeight(Math.hypot(X, Y), rSplit, blend);
    const mx = X / invKP, my = Y / invKP, mz = Z / invKP;   // 归一化物理 → 度规 mx=wc·k（CLI 同款）
    const v = s * fA(mx, my, mz, w) + (1 - s) * fB(mx, my, mz, w);
    return Math.max(v, Math.abs(X) - rb, Math.abs(Y) - rb, Math.abs(Z) - rb);
  };
  const mt = marchingTetrahedra(field, R);
  // δ=1e-6 顶点量化焊接 + 自环过滤（CLI mesh 同款）
  {
    const Pm = mt.positions, D = 1e6;
    const weldMap = new Map<string, number>();
    const remap = new Int32Array(Pm.length / 3);
    let wCount = 0;
    for (let v = 0; v < remap.length; v++) {
      const key = Math.round(Pm[v * 3] * D) + ',' + Math.round(Pm[v * 3 + 1] * D) + ',' + Math.round(Pm[v * 3 + 2] * D);
      let id = weldMap.get(key);
      if (id === undefined) { id = wCount++; weldMap.set(key, id); }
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
    porosity: Math.max(0, Math.min(1, 1 - volN / 8)),   // 立方包络（归一域 [-1,1]³ 体积 8）
    scaleMm: cellSize / 2,                              // 归一域 [-1,1] 全宽 = cellSize
  };
}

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
        buildGeneration++;
        const res = runRegionPipeline(s.type, innerSel.value, Number(rS.value), Number(bS.value), s.cellSize, 48);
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
        const res = runRegionPipeline(s.type, innerSel.value, Number(rS.value), Number(bS.value), s.cellSize, 96);
        const audit = auditRadialMeshInline(res.indices);
        if (audit.open > 0 || audit.nm > 0) {
          status.textContent = `✗ 水密审计拒绝（open=${audit.open} nm=${audit.nm}）——STL 不导出，与 CLI 水密门同标准`;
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
// ── AI 设计助手（v6.0 阶段 V）──────────────────────
let nlPendingExport: { fmt: 'stl' | '3mf'; name?: string } | null = null;  // name=Agent out 槽位指定文件名（规则版路径不带）
let nlRebuildPending = false;  // NL 改参触发的重建进行中（完成时回执）

const NL_LOG_KEY = 'tpms.nl.log';

// ── A3：Agent mesh 导出等待器——重建完成点（runPendingNLExport 入口）唤醒 ──
// 浏览器 M4 信号面补全：带 out 的 mesh 调用同步等到重建完成后过水密门再导出，
// 水密失败以 verifyFail 回流修复循环（对齐 CLI verify 含水密门的语义）。
let nlRebuildWaiters: Array<() => void> = [];
function notifyRebuildDone(): void { const w = nlRebuildWaiters; nlRebuildWaiters = []; for (const r of w) r(); }
function awaitNextRebuild(timeoutMs = 120_000): Promise<boolean> {
  return new Promise((resolve) => {
    const t = window.setTimeout(() => { nlRebuildWaiters = nlRebuildWaiters.filter((r) => r !== wake); resolve(false); }, timeoutMs);
    const wake = () => { window.clearTimeout(t); resolve(true); };
    nlRebuildWaiters.push(wake);
  });
}
function nlAppend(text: string): void {
  const log = document.getElementById('nl-log');
  if (!log) return;
  const isUser = text.startsWith('你：');
  const div = document.createElement('div');
  div.className = 'nl-msg ' + (isUser ? 'nl-user' : 'nl-assistant');
  div.textContent = isUser ? text.slice(2) : text;  // textContent 转义用户原文（防注入）
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
  try { sessionStorage.setItem(NL_LOG_KEY, log.innerHTML); } catch { /* 静默 */ }
}

// ── NL 气泡内嵌重建指示（批次二 §1「重建进度条内嵌气泡」诚实版）──
// 主管线无 progress 流（worker 单发请求）——elapsed 计时 + 完成原地替换耗时徽章，不造伪百分比
let nlBuildTicker: ReturnType<typeof setInterval> | null = null;
let nlBuildEl: HTMLElement | null = null;
let nlBuildT0 = 0;
function nlBuildStart(): void {
  nlBuildStop();
  const log = document.getElementById('nl-log');
  if (!log) return;
  const bar = document.createElement('div');
  bar.className = 'nl-build';
  bar.innerHTML = '<span class="nl-build-dot"></span><span class="nl-build-txt">重建中</span>';
  log.appendChild(bar);
  log.scrollTop = log.scrollHeight;
  nlBuildEl = bar;
  nlBuildT0 = performance.now();
  nlBuildTicker = window.setInterval(() => {
    const s = (performance.now() - nlBuildT0) / 1000;
    const txt = bar.querySelector('.nl-build-txt') as HTMLElement | null;
    if (txt) txt.textContent = '重建中 ' + s.toFixed(1) + 's';
  }, 100);
  try { sessionStorage.setItem(NL_LOG_KEY, log.innerHTML); } catch { /* 静默 */ }
}
function nlBuildStop(): void {
  if (nlBuildTicker) { clearInterval(nlBuildTicker); nlBuildTicker = null; }
}
function nlBuildDone(ok: boolean): void {
  nlBuildStop();
  if (!nlBuildEl) return;
  const s = (performance.now() - nlBuildT0) / 1000;
  nlBuildEl.classList.add(ok ? 'nl-build-ok' : 'nl-build-bad');
  const txt = nlBuildEl.querySelector('.nl-build-txt') as HTMLElement | null;
  if (txt) txt.textContent = ok ? '重建完成 · ' + s.toFixed(1) + 's' : '重建失败';
  const log = document.getElementById('nl-log');
  if (log) { try { sessionStorage.setItem(NL_LOG_KEY, log.innerHTML); } catch { /* 静默 */ } }
  nlBuildEl = null;
}

/** 解析结果结构化 mini 卡（字段→值键值网格+置信度徽标，Gemini UI 裁决 §1） */
function nlCard(items: Array<{ field: string; to: string | number }>, confidence: number): void {
  const log = document.getElementById('nl-log');
  if (!log || !items.length) return;
  const card = document.createElement('div');
  card.className = 'nl-card';
  card.innerHTML = items.map((it) =>
    `<span class="nl-k">${it.field}</span><span class="nl-v">${String(it.to)}</span>`).join('')
    + `<span class="nl-k">置信度</span><span class="nl-v">${Math.round(confidence * 100)}%</span>`;
  log.appendChild(card);
  log.scrollTop = log.scrollHeight;
  try { sessionStorage.setItem(NL_LOG_KEY, log.innerHTML); } catch { /* 静默 */ }
}

async function nlDoExport(fmt: 'stl' | '3mf', nameOverride?: string): Promise<void> {
  const { exportBinarySTL, export3MF } = await loadExport();
  const sNow = getState();
  const base = nameOverride?.replace(/\.(stl|3mf)$/i, '') ?? `tpms-${sNow.type}-p${sNow.porosity}`;
  if (!baseGeo) throw new Error('几何尚未就绪');
  // 网格交付门（2026-10-24 审查 #7 连带）：NL 助手导出与导出中心同口径——非水密不交付
  const aNL = auditMeshIndices(baseGeo.attributes.position.array as Float32Array, baseGeo.index!.array as Uint32Array);
  if (aNL.openEdges !== 0 || aNL.nonManifoldEdges !== 0 || aNL.degenTris !== 0) {
    throw new Error(`网格未通过水密审计（开放边=${aNL.openEdges} 非流形边=${aNL.nonManifoldEdges} 退化面=${aNL.degenTris}）——不导出（与 CLI/导出中心同口径）。建议：预览档分辨率有限，可提高分辨率后重试，或降低周期数/孔隙率后重试`);
  }
  const pos = baseGeo.attributes.position.array as Float32Array;
  const idx = baseGeo.index!.array as Uint32Array;
  const scale = meshCont ? meshCont.scale : effMm(sNow);
  if (fmt === 'stl') exportBinarySTL(pos, idx, `${base}.stl`, scale);
  else export3MF(pos, idx, `${base}.3mf`, scale, { configName: base, porosity: sNow.porosity, endplateMm: sNow.endplateMm, structureMode: sNow.structureMode });
  nlAppend(`助手：已导出 ${base}.${fmt} ✓`);
}

/** 重建完成后若挂起 NL 导出则执行（缓存路径与 worker 路径都会调用） */
function runPendingNLExport(): void {
  nlBuildDone(true);
  notifyRebuildDone();  // Agent mesh 工具的 awaitNextRebuild 等待者（A3：导出水密门回流修复循环）
  if (!nlPendingExport) return;
  const { fmt, name } = nlPendingExport;
  nlPendingExport = null;
  nlDoExport(fmt, name).catch((err) => nlAppend(`助手：导出失败——${err instanceof Error ? err.message : String(err)}`));
}

function applyNLIntent(intent: NLIntent): void {
  nlAppend('你：' + (document.getElementById('nl-input') as HTMLInputElement).value);
  if (intent.kind === 'help' || intent.kind === 'unknown') { nlAppend('助手：' + intent.reply); return; }
  const p = intent.patches;
  const patches: Partial<AppState> = {};
  if (p.type) patches.type = p.type as AppState['type'];
  if (p.porosity !== undefined) patches.porosity = p.porosity;
  if (p.cellSize !== undefined) patches.cellSize = p.cellSize;
  if (p.thickness !== undefined) patches.thickness = p.thickness;
  if (p.material) patches.material = p.material as AppState['material'];
  if (p.structureMode) patches.structureMode = p.structureMode as AppState['structureMode'];
  if (p.endplateMm !== undefined) patches.endplateMm = p.endplateMm;
  if (p.containerShape) patches.containerShape = p.containerShape as AppState['containerShape'];
  // 骨支架预设只补缺省项，不覆盖用户显式指定的参数（曾强制 tc4 覆盖显式 polymer，2026-08-29 定案）
  const bonePreset = intent.actions.includes('preset-bone');
  if (bonePreset) {
    if (patches.material === undefined) patches.material = 'tc4';
    if (patches.structureMode === undefined) patches.structureMode = 'solid_network';
  }
  const stateChanged = intent.actions.includes('reset') || Object.keys(patches).length > 0;
  if (intent.actions.includes('reset')) {
    setState({ ...DEFAULT_STATE });
    const sNew = getState();
    // 真机自体验抓漏：NL 路径此前不同步面板 UI（滑块滞留旧值，如状态 85% 面板仍显示 75%）——
    // 与族按钮/滑块等路径的 setState→syncUI→updateBadges 统一模式对齐
    syncUI(sNew);
    updateBadges(sNew.type, sNew.model, sNew.material, sNew.structureMode);
    scheduleRebuild(false);
    nlBuildStart();          // restore 路径同挂重建指示（与 patches 路径对称；缓存命中时 Done 为 no-op）
    scheduleHdUpgrade();
    nlAppend('助手：已恢复默认参数 ✓');
  } else if (Object.keys(patches).length > 0) {
    setState(patches);
    const sNew = getState();
    syncUI(sNew);
    updateBadges(sNew.type, sNew.model, sNew.material, sNew.structureMode);
    scheduleRebuild(false);   // 关键：NL 改参必须触发重建（曾缺失 → 视图不更新、导出旧几何）
    nlRebuildPending = true;
    nlBuildStart();
    scheduleHdUpgrade();      // 与滑块 change 路径同参：松手/应用后升级全高清
    nlAppend('助手：已应用');
    if (intent.log.length) nlCard(intent.log, intent.confidence);
  } else {
    nlAppend('助手：' + intent.reply);
  }
  for (const a of intent.actions) {
    if (a === 'export-stl' || a === 'export-3mf') {
      if (stateChanged) {
        // 参数变了 → 几何是旧的（worker 异步重建），挂起到重建完成自动导出
        nlPendingExport = { fmt: a === 'export-stl' ? 'stl' : '3mf' };
        nlAppend('助手：参数已应用，几何重建完成后自动导出 ' + (a === 'export-stl' ? 'STL' : '3MF') + '…');
      } else {
        nlDoExport(a === 'export-stl' ? 'stl' : '3mf')
          .catch((err) => nlAppend(`助手：导出失败——${err instanceof Error ? err.message : String(err)}`));
      }
    } else if (a === 'run-simulation') {
      const started = runPlasticityDemo();
      nlAppend(started
        ? '助手：已触发数字孪生压溃仿真（主线程求解约 1–2 分钟，期间界面无响应）'
        : '助手：仿真未启动（需实体网络模式，或已有仿真在运行）');
    } else if (bonePreset && a === 'preset-bone') {
      nlAppend('助手：已套用骨支架口径（Ti-6Al-4V · 实体网络，仅补缺省项）');
    }
  }
}

// ── 方向 A（2026-11-11）：LLM Agent 合流——工具注册表 + 设置 UI + 运行时 ──
// 契约/拦截器/预算/冲突语义与 CLI 同源（agent-contract → tpms/agent/schema-core.mjs）；
// 无 key 时 send() 走原 parseNL 同步路径（nl_agent 门 45 断言 + card_smoke 流零回归基线）。

/** schema 双口径孔隙率 → 面板百分数域 [60,90]（钳制须披露——规则版同域纪律，门31-C） */
function agentClampPorosity(p: number): { pct: number; clamped: boolean } {
  const pct = p > 1 ? p : p * 100;
  const c = Math.min(90, Math.max(60, pct));
  return { pct: c, clamped: Math.abs(c - pct) > 1e-9 };
}

/** Agent 写/桥共用的规范状态快照（单源构建，避免双处手写飘移） */
function agentStateSnapshot(s: Readonly<AppState>): Record<string, unknown> {
  return {
    type: s.type,
    porosity: s.porosity,
    periods: s.cellSize,
    specimenSizeMm: s.specimenSizeMm,
    structureMode: s.structureMode,
    containerShape: s.containerShape,
    material: s.material,
    model: s.model,
  };
}

/** Agent 写态工具执行体（主壳直接执行；harness 壳经 iframe-bridge 驱动同一对函数——双壳单源） */
/** 解析 agent `hybrid` 规格：支持 schema 形式 `typeB[:blend[:center[:width[:axis]]]]` 或简写 `A+B@center` / `B@center` */
function parseAgentHybridSpec(raw: string): AppState['hybrid'] | null {
  let str = raw.trim();
  if (!str) return null;
  let typeBRaw = '';
  let blendRaw = '';
  let centerRaw = '';
  let widthRaw = '';
  let axisRaw = '';
  if (str.includes('@') && !str.includes(':')) {
    const [left, cPart] = str.split('@', 2);
    typeBRaw = left.includes('+') ? left.split('+')[1].trim() : left.trim();
    centerRaw = (cPart ?? '').trim();
  } else {
    const parts = str.split(':');
    typeBRaw = (parts[0] ?? '').trim();
    if (typeBRaw.includes('+')) typeBRaw = typeBRaw.split('+')[1].trim();
    blendRaw = (parts[1] ?? '').trim();
    centerRaw = (parts[2] ?? '').trim();
    widthRaw = (parts[3] ?? '').trim();
    axisRaw = (parts[4] ?? '').trim();
  }
  if (!typeBRaw || typeBRaw === 'custom' || !VALID.type.includes(typeBRaw as AppState['type'])) return null;
  const blendFunction: 'linear' | 'sigmoid' = blendRaw === 'linear' ? 'linear' : blendRaw === 'sigmoid' ? 'sigmoid' : (blendRaw ? 'sigmoid' : 'linear');
  const cNum = centerRaw !== '' ? Number(centerRaw) : 0;
  const wNum = widthRaw !== '' ? Number(widthRaw) : 0.5;
  const blendCenter = Number.isFinite(cNum) ? Math.max(-1, Math.min(1, cNum)) : 0;
  const blendWidth = Number.isFinite(wNum) ? Math.max(0.1, Math.min(2.0, wNum)) : 0.5;
  const axis: AppState['hybrid']['axis'] =
    axisRaw === 'x' || axisRaw === 'y' || axisRaw === 'z' || axisRaw === 'radial' ? axisRaw : 'x';
  return { enabled: true, typeB: typeBRaw as AppState['type'], blendFunction, blendCenter, blendWidth, axis };
}

async function agentMeshExec(args: Record<string, unknown>): Promise<ToolExecResult> {
  const patches: Partial<AppState> = {};
  const notes: string[] = [];
  // 批廿一对抗审查 M-3：执行体不再裸信任调用方枚举（URL/JSON 面有 VALID 白名单，桥面同口径）——
  // 非法值回落默认+notes 披露，与 sanitizeDesignState dropIfBad 语义一致（防同源注入流入 innerHTML）
  const pickEnum = (v: unknown, list: readonly string[], dflt: string, label: string, note: (s: string) => void): string => {
    if (typeof v !== 'string' || !list.includes(v)) { if (v !== undefined) note(`${label} 非法值已回落默认 ${dflt}`); return dflt; }
    return v;
  };
  if (args.type !== undefined) patches.type = pickEnum(args.type, VALID.type, 'gyroid', 'type', (s) => notes.push(s)) as AppState['type'];
  if (typeof args.porosity === 'number') {
    const { pct, clamped } = agentClampPorosity(args.porosity);
    patches.porosity = pct;
    if (clamped) notes.push(`孔隙率 ${args.porosity} 已钳制到面板域 ${pct}%`);
  }
  if (typeof args.periods === 'number') {
    const k = Math.min(5, Math.max(1, Math.round(args.periods)));
    patches.cellSize = k;
    if (k !== args.periods) notes.push(`周期数 ${args.periods} 已钳制到面板域 ${k}`);
  }
  if (args.material !== undefined) patches.material = pickEnum(args.material, VALID.material, 'auto', 'material', (s) => notes.push(s)) as AppState['material'];
  if (args.mode !== undefined) patches.structureMode = pickEnum(args.mode, VALID.structure, 'solid_network', 'mode', (s) => notes.push(s)) as AppState['structureMode'];
  if (typeof args.container === 'string') patches.containerShape = args.container as AppState['containerShape'];
  if (typeof args.specimen_size_mm === 'number' && Number.isFinite(args.specimen_size_mm)) {
    patches.specimenSizeMm = args.specimen_size_mm;
  }
  if (args.isoGrad === null || args.isoGrad === false) {
    patches.isoGrad = { ...DEFAULT_STATE.isoGrad, enabled: false };
    notes.push('isoGrad 已关闭');
  } else if (args.isoGrad && typeof args.isoGrad === 'object' && !Array.isArray(args.isoGrad)) {
    const ig = args.isoGrad as { values?: unknown; band?: unknown };
    const vals = Array.isArray(ig.values)
      ? ig.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      : [];
    if (vals.length >= 2) {
      const clampIso = (v: number) => Math.max(-1.5, Math.min(1.5, v));
      const hard = clampIso(vals[0]);
      const soft = clampIso(vals[vals.length - 1]);
      const band = typeof ig.band === 'number' && Number.isFinite(ig.band) ? Math.max(0, Math.min(2, ig.band)) : 0.4;
      patches.isoGrad = { enabled: true, hard, soft, band };
      if (!patches.structureMode && getState().structureMode !== 'solid_network') {
        patches.structureMode = 'solid_network';
        notes.push('isoGrad 仅支持 solid_network，已自动切换');
      }
      if (args.hybrid === undefined && getState().hybrid.enabled) {
        patches.hybrid = { ...DEFAULT_STATE.hybrid, enabled: false };
        notes.push('isoGrad 与 hybrid 互斥，已自动关闭 hybrid');
      }
      notes.push(`isoGrad=[${hard.toFixed(2)}, 0, ${soft.toFixed(2)}] band=${band.toFixed(2)}`);
    } else {
      notes.push('isoGrad.values 需至少 2 个有限数字，已忽略');
    }
  }
  if (args.hybrid === null || args.hybrid === false) {
    patches.hybrid = { ...DEFAULT_STATE.hybrid, enabled: false };
    notes.push('hybrid 已关闭');
  } else if (typeof args.hybrid === 'string' && args.hybrid.trim()) {
    const hy = parseAgentHybridSpec(args.hybrid);
    if (hy) {
      patches.hybrid = hy;
      if (!patches.structureMode && getState().structureMode !== 'solid_network') {
        patches.structureMode = 'solid_network';
        notes.push('hybrid 仅支持 solid_network，已自动切换');
      }
      if (args.isoGrad === undefined && getState().isoGrad.enabled) {
        patches.isoGrad = { ...DEFAULT_STATE.isoGrad, enabled: false };
        notes.push('hybrid 与 isoGrad 互斥，已自动关闭 isoGrad');
      }
      notes.push(`hybrid=${hy.typeB}:${hy.blendFunction}:${hy.blendCenter}:${hy.blendWidth}:${hy.axis}`);
    } else {
      notes.push(`hybrid 规格未识别 (${args.hybrid})，已忽略`);
    }
  } else if (args.hybrid && typeof args.hybrid === 'object' && !Array.isArray(args.hybrid)) {
    const ho = args.hybrid as Record<string, unknown>;
    const rawTypeB = typeof ho.typeB === 'string' ? ho.typeB : '';
    if (ho.enabled === false) {
      patches.hybrid = { ...DEFAULT_STATE.hybrid, enabled: false };
      notes.push('hybrid 已关闭');
    } else if (rawTypeB && rawTypeB !== 'custom' && VALID.type.includes(rawTypeB as AppState['type'])) {
      const bf = ho.blendFunction === 'linear' ? 'linear' : 'sigmoid';
      const bc = typeof ho.blendCenter === 'number' && Number.isFinite(ho.blendCenter) ? Math.max(-1, Math.min(1, ho.blendCenter)) : 0;
      const bw = typeof ho.blendWidth === 'number' && Number.isFinite(ho.blendWidth) ? Math.max(0.1, Math.min(2.0, ho.blendWidth)) : 1.0;
      const ax = (ho.axis === 'x' || ho.axis === 'y' || ho.axis === 'z' || ho.axis === 'radial') ? ho.axis : 'x';
      patches.hybrid = { enabled: true, typeB: rawTypeB as AppState['type'], blendFunction: bf, blendCenter: bc, blendWidth: bw, axis: ax };
      if (!patches.structureMode && getState().structureMode !== 'solid_network') {
        patches.structureMode = 'solid_network';
        notes.push('hybrid 仅支持 solid_network，已自动切换');
      }
      if (args.isoGrad === undefined && getState().isoGrad.enabled) {
        patches.isoGrad = { ...DEFAULT_STATE.isoGrad, enabled: false };
        notes.push('hybrid 与 isoGrad 互斥，已自动关闭 isoGrad');
      }
      notes.push(`hybrid=${rawTypeB}:${bf}:${bc}:${bw}:${ax}`);
    }
  }
  setState(patches);
  const sNew = getState();
  syncUI(sNew);
  updateBadges(sNew.type, sNew.model, sNew.material, sNew.structureMode);
  const fastScreen = args.fastScreen === true;
  scheduleRebuild(fastScreen);
  nlRebuildPending = true;
  if (!fastScreen) scheduleHdUpgrade();
  const sizeNote = sNew.specimenSizeMm != null ? ` L=${sNew.specimenSizeMm}mm` : '';
  let outNote = '';
  if (typeof args.out === 'string' && args.out) {
    // A3：同步等重建→水密门→导出（失败以 verifyFail 回流修复菜单）；超时兜底=挂起后台导出
    const rebuilt = await awaitNextRebuild();
    if (!rebuilt) {
      nlPendingExport = { fmt: 'stl', name: args.out };
      outNote = `；重建超时，已挂起后台导出 ${args.out}`;
    } else {
      const baseSummary = `${sNew.type} p=${sNew.porosity}% k=${sNew.cellSize}${sizeNote}${notes.length ? '；' + notes.join('；') : ''}`;
      try {
        await nlDoExport('stl', args.out);
        return { ok: true, summary: `已导出 ${args.out}（水密门通过）——${baseSummary}`, state: agentStateSnapshot(sNew) };
      } catch (e) {
        return {
          ok: false,
          verifyFail: true,   // 触发下一轮 apply_repair（降 periods/换族/调孔隙率）
          summary: `导出被水密门拒绝——${e instanceof Error ? e.message : String(e)}。当前设计：${baseSummary}。请在修复菜单中选择补丁后重试`,
          state: agentStateSnapshot(sNew),
        };
      }
    }
  }
  return {
    ok: true,
    summary: `已更新设计：${sNew.type} p=${sNew.porosity}% k=${sNew.cellSize}${sizeNote} ${sNew.structureMode} ${sNew.containerShape}（几何重建中）${notes.length ? '；' + notes.join('；') : ''}${outNote}`,
    state: agentStateSnapshot(sNew),
  };
}

// bugs.md 2026-11-11 登记：薄壁端 medial EDT 无局部极大点 → rep.minWallMm.medial=NaN → Number(NaN.toFixed(3)) 被 JSON.stringify 序列化为 null，
// LLM/驾驶舱消费方读到 null 与「未测量」不可区分——按登记处置归一为披露字符串（harness 消费端 typeof 守卫兼容，见 harness-main.ts 显示位同步收窄）。
const fmtMedialMm = (v: number) => Number.isFinite(v)
  ? Number(v.toFixed(3))
  : 'n/a（薄壁无中面采样点）';

async function agentVerifyExec(args: Record<string, unknown>): Promise<ToolExecResult> {
  // design_verify 与 mesh 同槽位：先应用设计参数（无 out），再从新状态直接体素审计
  const fastScreen = args.resolution !== undefined && Number(args.resolution) <= 36;
  await agentMeshExec({ type: args.type, porosity: args.porosity, periods: args.periods, material: args.material, mode: args.mode, container: args.container, specimen_size_mm: args.specimen_size_mm, isoGrad: args.isoGrad, hybrid: args.hybrid, fastScreen });
  const s = getState();
  if (s.model === 'strut') return { ok: false, summary: '线框模式无壁厚语义——制造检查仅支持曲面族' };
  const unsupported = voxelUnsupportedReasons(s);
  if (unsupported.length) return { ok: false, summary: `体素口径守卫拒绝：${unsupported.join('、')}（审计结果将不对应交付几何）` };
  const Rmfg = Math.min(96, Math.max(24, Math.round(Number(args.resolution ?? 48))));
  const exp = await loadExport();
  const vox = exp.buildVoxelModel({
    type: s.type, periods: s.cellSize, weights: s.weights,
    structureMode: s.structureMode, containerShape: s.containerShape,
    thickness: s.thickness, targetPorosity: s.porosity / 100, iso: 0,
    customFormula: s.customFormula, stress: s.stress,
  }, Rmfg);
  const hMm = vox.hWc * effMm(s);
  const { auditManufacturing } = await import('./physics/manufacturing-audit');
  const rep = auditManufacturing(vox, hMm, { minWallMm: 0.4 });
  const tort = analyzeTortuosity3D(
    {
      type: s.type, customFormula: s.customFormula, weights: s.weights,
      periods: s.cellSize, mode: s.structureMode, gradientDir: s.gradientDir,
      container: s.containerShape, isoUsed: vox.isoUsed, endplateMm: s.endplateMm,
    },
    Math.min(40, Rmfg),
  );
  const fmtTau = (v: number) => (Number.isFinite(v) ? Number(v.toFixed(3)) : null);
  const suggestions: string[] = [];
  if (rep.warnings.length) suggestions.push('壁厚不足：优先降 periods 或换低谐波曲面族后重调 tpms_mesh；升 resolution 次之');
  if (rep.mainPoreFraction < 0.999) suggestions.push(`孔隙未全连通（主域 ${(rep.mainPoreFraction * 100).toFixed(1)}%）——换族或降孔隙率`);
  const verdict = rep.warnings.length === 0 ? 'pass' : 'fail';
  return {
    ok: true,
    verifyFail: verdict === 'fail',   // A3-M4：触发下一轮有界修复菜单注入
    summary: JSON.stringify({
      verdict, stage: 'manufacturing-audit',
      minWallMm: fmtMedialMm(rep.minWallMm.medial), minThroatMm: fmtMedialMm(rep.minThroatMm.medial),
      closedDomains: rep.closedDomains, closedPoreFraction: Number((rep.closedPoreFraction * 100).toFixed(2)),
      mainPoreFraction: Number((rep.mainPoreFraction * 100).toFixed(1)),
      tortuosity: { tau: tort.tau.map(fmtTau), percolating: tort.percolating, gridN: tort.gridN },
      warnings: rep.warnings, suggestions, R: rep.R, minWallThresholdMm: 0.4,
    }),
  };
}

async function agentScenarioExec(args: Record<string, unknown>): Promise<ToolExecResult & { data?: Record<string, unknown> }> {
  const resolved = resolveScenarioPreset(String(args.design ?? ''));
  if (!resolved.ok) return { ok: false, summary: resolved.error };
  const preset = resolved.preset;
  if (preset) {
    if (rebuildTimer) { clearTimeout(rebuildTimer); rebuildTimer = null; }
    if (hdUpgradeTimer) { clearTimeout(hdUpgradeTimer); hdUpgradeTimer = null; }
    const { pct } = agentClampPorosity(preset.porosity);
    const k = Math.min(5, Math.max(1, Math.round(preset.periods)));
    setState({
      type: preset.type as AppState['type'],
      porosity: pct,
      cellSize: k,
      material: preset.material as AppState['material'],
      structureMode: preset.mode as AppState['structureMode'],
      containerShape: preset.container as AppState['containerShape'],
      specimenSizeMm: preset.specimenSizeMm,
    });
    const sApplied = getState();
    syncUI(sApplied);
    updateBadges(sApplied.type, sApplied.model, sApplied.material, sApplied.structureMode);
  }
  const s = getState();
  if (!baseGeo || !baseGeo.index) {
    scheduleRebuild(false);
    await awaitNextRebuild(15_000);
  }
  const baseR = hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize);
  const startR = (s.type === 'gyroid' || s.type === 'diamond')
    ? Math.min(96, Math.max(baseR, s.cellSize * 22))
    : baseR;
  const hdOk = baseGeo && baseGeo.index ? await ensureExportGradeGeometry(s, startR) : false;
  if (!hdOk || !baseGeo || !baseGeo.index) {
    return { ok: false, summary: `场景 ${resolved.design} 几何构建未就绪`, state: agentStateSnapshot(s) };
  }
  let pos = baseGeo.attributes.position.array as Float32Array;
  let idx = baseGeo.index.array as Uint32Array;
  let a7 = auditMeshIndices(pos, idx);
  if (a7.openEdges !== 0 || a7.nonManifoldEdges !== 0 || a7.degenTris !== 0) {
    const escR = Math.min(128, Math.max(startR + 8, s.cellSize * 32));
    if (escR > lastBuildResolution && await ensureExportGradeGeometry(s, escR)) {
      pos = baseGeo.attributes.position.array as Float32Array;
      idx = baseGeo.index.array as Uint32Array;
      a7 = auditMeshIndices(pos, idx);
    }
  }
  const watertight = a7.openEdges === 0 && a7.nonManifoldEdges === 0 && a7.degenTris === 0;
  const estRes = await agentEstimateExec({
    type: s.type,
    porosity: s.porosity / 100,
    material: s.material === 'auto' ? 'tc4' : s.material,
    cellSize: effWidthMm(s) / Math.max(1, s.cellSize),
  });
  const estimate = estRes.ok ? (JSON.parse(estRes.summary) as Record<string, unknown>) : {};
  let voxReport: Record<string, unknown> | null = null;
  const unsupported = voxelUnsupportedReasons(s);
  if (s.model !== 'strut' && unsupported.length === 0) {
    const Rmfg = 32;
    const exp = await loadExport();
    const vox = exp.buildVoxelModel({
      type: s.type,
      periods: s.cellSize,
      weights: s.weights,
      structureMode: s.structureMode,
      containerShape: s.containerShape,
      thickness: s.thickness,
      targetPorosity: s.porosity / 100,
      iso: 0,
      customFormula: s.customFormula,
      stress: s.stress,
    }, Rmfg);
    const { auditManufacturing } = await import('./physics/manufacturing-audit');
    const rep = auditManufacturing(vox, vox.hWc * effMm(s), { minWallMm: 0.4 });
    voxReport = {
      R: Rmfg,
      solidElems: vox.solidCount,
      voxelPorosity: Number((1 - vox.solidCount / (Rmfg ** 3)).toFixed(4)),
      minWallMm: fmtMedialMm(rep.minWallMm.medial),
      minThroatMm: fmtMedialMm(rep.minThroatMm.medial),
      mainPoreFractionPct: Number((rep.mainPoreFraction * 100).toFixed(1)),
      warnings: rep.warnings,
    };
  }
  let overhangCriticalPct: number | null = null;
  if (watertight) {
    try {
      const { auditOverhang } = await import('./physics/printability-audit');
      const oh = auditOverhang(pos, idx, [0, 0, 1], 45);
      overhangCriticalPct = Number((oh.criticalAreaRatio * 100).toFixed(2));
    } catch { /* 开放或退化体积跳过悬垂角 */ }
  }
  const meshPorosity = lastMeshSolidFraction != null ? Number((1 - lastMeshSolidFraction).toFixed(4)) : null;
  const triCount = (idx.length / 3) | 0;
  const baseName = `tpms-${s.type}-p${s.porosity}-${s.structureMode}`;
  const payload: Record<string, unknown> = {
    command: 'scenario',
    design: resolved.design,
    source: preset ? 'builtin-preset' : 'viewport-state',
    label: preset?.label ?? `当前视口场景 (${s.type} p=${s.porosity}%)`,
    watertight,
    meshAudit: { openEdges: a7.openEdges, nonManifoldEdges: a7.nonManifoldEdges, degenTris: a7.degenTris, tris: triCount },
    meshPorosity,
    voxel: voxReport,
    overhang45CriticalPct: overhangCriticalPct,
    estimate,
    deliverables: [`${baseName}.stl`, `${baseName}-voxel.inp`, `${baseName}-polymesh.zip`],
    caliber: 'M5 场景端到端验证（精确网格水密门 + C3D8 体素双口径核验 + 45° 悬垂审计 + 解析力学/CFD 估标）',
  };
  return {
    ok: watertight,
    summary: JSON.stringify(payload),
    state: agentStateSnapshot(s),
    data: payload,
  };
}

async function agentSimulateExec(args: Record<string, unknown>): Promise<BridgeResult> {
  const pArgs = (args.params && typeof args.params === 'object' ? args.params : args) as Record<string, unknown>;
  const pickNum = (key: string, fallback: number): number => {
    const v = pArgs[key] ?? args[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  const mode = String(args.mode ?? 'all-fast') as
    | 'compression'
    | 'homogenization'
    | 'yield-impact'
    | 'printability'
    | 'lpbf'
    | 'tissue'
    | 'levelset'
    | 'phononic'
    | 'all-fast';
  const s = getState();
  const rho = Math.max(0.02, Math.min(0.95, lastMeshSolidFraction ?? (1 - s.porosity / 100)));
  const matKey = s.material === 'auto' ? 'tc4' : s.material;
  const baseE = BASE_MODULUS[matKey] ?? BASE_MODULUS.tc4;
  const sigmaYs = BASE_YIELD_STRENGTH[matKey] ?? BASE_YIELD_STRENGTH.tc4;
  const result: Record<string, unknown> = {
    mode,
    type: s.type,
    porosityPct: s.porosity,
    periods: s.cellSize,
    material: matKey,
    structureMode: s.structureMode,
  };

  if (mode === 'homogenization' || mode === 'all-fast') {
    const { orthotropicCompliance, sampleDirectionalGrid, directionalModulus } = await loadHomogenization();
    const anis = estimateAnisotropicStiffness(rho, s.type);
    const S = orthotropicCompliance(anis.E[0], anis.E[1], anis.E[2], 0.3);
    const grid = sampleDirectionalGrid(S, 24, 48);
    const eMinGPa = Number((grid.emin * baseE).toFixed(3));
    const eMaxGPa = Number((grid.emax * baseE).toFixed(3));
    result.homogenization = {
      Ex_GPa: Number((anis.E[0] * baseE).toFixed(3)),
      Ey_GPa: Number((anis.E[1] * baseE).toFixed(3)),
      Ez_GPa: Number((anis.E[2] * baseE).toFixed(3)),
      Emin_GPa: eMinGPa,
      Emax_GPa: eMaxGPa,
      E100_GPa: Number((directionalModulus(S, 1, 0, 0) * baseE).toFixed(3)),
      anisotropyRatio: Number((eMaxGPa / Math.max(1e-6, eMinGPa)).toFixed(2)),
    };
  }

  if (mode === 'yield-impact' || mode === 'all-fast') {
    const ys = await loadYieldSurface();
    const d = ys.deriveScaffoldYieldConfigs(rho, s.type, s.porosity / 100, matKey);
    const rawSig = Array.isArray(args.sigma0) && args.sigma0.length === 3 ? args.sigma0.map(Number) : [-10, 0, 0];
    const sigma0: [number, number, number] = [
      Number.isFinite(rawSig[0]) && Math.hypot(rawSig[0], rawSig[1], rawSig[2]) > 1e-6 ? rawSig[0] : -10,
      Number.isFinite(rawSig[1]) ? rawSig[1] : 0,
      Number.isFinite(rawSig[2]) ? rawSig[2] : 0,
    ];
    const crit = ys.criticalMode([
      { kind: 'hill48', config: d.hill },
      { kind: 'tsaiwu', config: d.tsaiwu },
      { kind: 'gurson', config: d.gurson },
      { kind: 'drucker-prager', config: d.dp },
    ], sigma0);
    const cr = computeCrush(rho, s.type, sigmaYs);
    const md = computeModal(rho, s.type, s.cellSize);
    result.yieldImpact = {
      sigma0_MPa: sigma0,
      sigmaPlRef_MPa: Number(d.sigmaPl.toFixed(2)),
      criticalCriterion: crit ? ys.YIELD_CRITERIA_LABEL[crit.kind] : 'n/a',
      safetyFactor: crit ? Number(Math.min(999, crit.result.sf).toFixed(2)) : null,
      envelopeRadius_MPa: crit ? Number(crit.result.envelopeRadius.toFixed(2)) : null,
      sea_J_per_g: Number(cr.seaJPerG.toFixed(2)),
      epsilonD_pct: Number((cr.epsilonD * 100).toFixed(1)),
      f1_Hz: Number(md.f1.toFixed(1)),
    };
  }

  if (mode === 'printability' || mode === 'all-fast') {
    if (!baseGeo || !baseGeo.index) await awaitNextRebuild(15_000);
    const fastPrintR = mode === 'all-fast'
      ? Math.min(32, hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize))
      : undefined;
    if (baseGeo && baseGeo.index && (await ensureExportGradeGeometry(s, fastPrintR))) {
      try {
        const { auditOverhang, searchBuildOrientation } = await import('./physics/printability-audit');
        const pos = baseGeo.attributes.position.array as Float32Array;
        const idx = baseGeo.index.array as Uint32Array;
        const oh = auditOverhang(pos, idx, [0, 0, 1], 45);
        const opt = searchBuildOrientation(pos, idx, 45, 96);
        result.printability = {
          tris: oh.tris,
          criticalDeg: oh.criticalDeg,
          downFacingPct: Number(((oh.downFacingArea / Math.max(1e-12, oh.totalArea)) * 100).toFixed(1)),
          criticalAreaPct: Number((oh.criticalAreaRatio * 100).toFixed(2)),
          bestDir: opt.bestDir.map((v) => Number(v.toFixed(3))),
          bestCriticalAreaPct: Number((opt.bestCriticalRatio * 100).toFixed(2)),
        };
      } catch (err) {
        result.printabilityError = err instanceof Error ? err.message : String(err);
      }
    } else {
      result.printabilityError = '网格未就绪，无法审计悬垂角';
    }
  }

  if (mode === 'compression' || mode === 'all-fast') {
    if (s.structureMode !== 'solid_network') {
      const msg = `弹塑性压缩数字孪生目前仅支持 solid_network 模式（当前为 ${s.structureMode}）`;
      if (mode === 'compression') {
        return { ok: false, summary: msg, state: agentStateSnapshot(s) };
      }
      result.compressionError = msg;
    } else {
    const { pruneUnloadedVoxels } = await loadDigitalTwin();
    const { mapElementFieldToVertexColors } = await loadPlasticityColor();
    const R = 8;
    const solvePeriods = 1;
    const { solid, pruned, prunedDetail } = voxelizeCurrentTPMS(R, pruneUnloadedVoxels, solvePeriods);
    const syRel = sigmaYs / (baseE * 1000);
    const res = await runCompressionDigitalTwinAsync({
      R,
      solid,
      porosity: s.porosity / 100,
      sigmaYRatio: syRel,
      failureStrain: 0.025,
      hardening: 0.05,
      steps: 7,
      maxStrain: 0.035,
      tol: mode === 'all-fast' ? 1.5e-4 : 1e-4,
      maxIter: mode === 'all-fast' ? 24 : 28,
      pcgTol: mode === 'all-fast' ? 1.5e-4 : 1e-4,
      pcgMaxIter: mode === 'all-fast' ? 200 : 350,
      maxSubsteps: mode === 'all-fast' ? 8 : 20,
      minSubstepFrac: mode === 'all-fast' ? 1 / 8 : 1 / 32,
      type: s.type,
    });
    const geo = baseGeo;
    const pos = geo?.getAttribute('position')?.array as Float32Array | undefined;
    if (geo && pos) {
      let vmMaxAll = 0;
      for (let i = 0; i < res.vonMises.length; i++) vmMaxAll = Math.max(vmMaxAll, res.vonMises[i]);
      const normPos = new Float32Array(pos.length);
      const kPer = Math.max(1, s.cellSize);
      for (let i = 0; i < pos.length; i++) {
        const u = Math.max(-1, Math.min(1, pos[i] / Math.PI));
        if (kPer > 1) {
          const frac = ((u + 1) * 0.5 * kPer) % 1;
          normPos[i] = (frac < 0 ? frac + 1 : frac) * 2 - 1;
        } else {
          normPos[i] = u;
        }
      }
      if (!geo.getAttribute('color')) {
        geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pos.length), 3));
      }
      const colors = mapElementFieldToVertexColors(normPos, R, res.vonMises, 0, vmMaxAll || 1, sampleCoolWarmInto);
      (geo.getAttribute('color').array as Float32Array).set(colors);
      geo.getAttribute('color').needsUpdate = true;
      if (meshFill && meshFill.material instanceof THREE.Material) {
        (meshFill.material as THREE.MeshPhysicalMaterial).vertexColors = true;
        meshFill.material.needsUpdate = true;
      }
      requestRender();
    }
    const eMPa = baseE * 1000;
    const curveMPa = res.curve.map((c) => ({
      strain: Number(c.strain.toFixed(5)),
      stressMPa: Number((c.stress * eMPa).toFixed(3)),
      peeq: Number(c.peeq.toExponential(2)),
      activeElems: c.activeElems,
    }));
    const effModGPa = curveMPa.length >= 2 && curveMPa[1].strain > 0
      ? Number(((curveMPa[1].stressMPa / curveMPa[1].strain) / 1000).toFixed(3))
      : null;
    let maxStressMPa = 0;
    for (const pt of curveMPa) if (pt.stressMPa > maxStressMPa) maxStressMPa = pt.stressMPa;
    result.compression = {
      R,
      solveScope: s.cellSize > 1 ? `1-cell RVE 周期代理 (R=${R}→${s.cellSize}³ 视口云图)` : `全试样 (R=${R})`,
      allConverged: res.allConverged,
      collapsed: res.collapsed,
      collapseStrain: res.collapseStrain != null ? Number(res.collapseStrain.toFixed(4)) : null,
      effectiveModulusGPa: effModGPa,
      maxStressMPa: Number(maxStressMPa.toFixed(2)),
      plateauStressMPa: Number.isFinite(res.plateauStress) ? Number((res.plateauStress * eMPa).toFixed(2)) : null,
      dtVsRefRatio: Number.isFinite(res.calibrationRatio) ? Number(res.calibrationRatio.toFixed(2)) : null,
      totalDead: res.totalDead,
      maxPEEQ: Number((res.peeq.length ? res.peeq.reduce((a, b) => Math.max(a, b), 0) : 0).toExponential(2)),
      pruned,
      prunedDetail,
      elapsedMs: Math.round(res.elapsedMs),
      curve: curveMPa,
      vertexColored: Boolean(geo && pos),
    };
    }
  }

  if (mode === 'lpbf') {
    const { simulateLPBF } = await loadLpbf();
    const power = Math.min(600, Math.max(50, pickNum('power', 200)));
    const speed = Math.min(3.0, Math.max(0.1, pickNum('speed', 1.0)));
    const totalTime = Math.min(5e-3, Math.max(1e-4, pickNum('totalTime', 1.2e-3)));
    const res = simulateLPBF({ N: 32, dx: 25e-6, power, speed, totalTime });
    result.lpbf = {
      N: 32,
      dxUm: 25,
      powerW: power,
      speedMs: speed,
      window: res.window,
      peakTemperatureK: Math.round(res.peakTemperature),
      meltPoolVoxels: res.meltPoolVoxels,
      coolingRateKs: Math.round(res.coolingRate),
      thermalGradientKm: Math.round(res.thermalGradient),
      gR: Number(res.gR.toExponential(3)),
      residualStressMPa: Number((res.residualStress / 1e6).toFixed(1)),
      distortionUm: Number((res.distortion * 1e6).toFixed(2)),
      energyDensityJm3: Number(res.energyDensity.toExponential(3)),
      energyBalancePct: Number((res.energyBalance * 100).toFixed(3)),
      stabilityOk: res.stability.ok,
      elapsedMs: Math.round(res.elapsedMs),
    };
  }

  if (mode === 'tissue' || mode === 'levelset' || mode === 'phononic') {
    const analyticSupported = analyticFieldValue(s.type, 0, 0, 0, s.weights) !== null;
    if (s.type === 'custom' || s.hybrid.enabled || s.isoGrad.enabled || (s.structureMode !== 'solid_network' && !analyticSupported)) {
      return {
        ok: false,
        summary: `${mode} 体素求解暂不支持 custom/hybrid/isoGrad 或非解析族 shell 模式（当前 type=${s.type}, mode=${s.structureMode}）`,
        state: agentStateSnapshot(s),
      };
    }

    const buildVoxelMask = (R: number, overridePeriods?: number, forceCube = false): Uint8Array => {
      const kk = overridePeriods ?? s.cellSize;
      if (s.structureMode === 'solid_network' && !forceCube) {
        return voxelizeCurrentTPMS(R, () => ({ islands: 0, dangling: 0 }), overridePeriods).solid;
      }
      if (s.structureMode === 'solid_network' && forceCube) {
        const fn = getTpmsFunction(s.type, s.customFormula);
        const V = new Float64Array(R * R * R);
        for (let iz = 0; iz < R; iz++) {
          const wz = kk * (-Math.PI + (2 * Math.PI * (iz + 0.5)) / R);
          for (let iy = 0; iy < R; iy++) {
            const wy = kk * (-Math.PI + (2 * Math.PI * (iy + 0.5)) / R);
            for (let ix = 0; ix < R; ix++) {
              const wx = kk * (-Math.PI + (2 * Math.PI * (ix + 0.5)) / R);
              const av = analyticFieldValue(s.type, wx, wy, wz, s.weights);
              V[ix + iy * R + iz * R * R] = av !== null ? av : fn(wx, wy, wz, s.weights);
            }
          }
        }
        const sorted = Float64Array.from(V).sort();
        const targetSolid = Math.max(0.02, Math.min(0.98, 1 - s.porosity / 100));
        const idx = Math.min(sorted.length - 1, Math.max(0, Math.round(targetSolid * sorted.length)));
        const iso = sorted[idx];
        const out = new Uint8Array(R * R * R);
        for (let i = 0; i < out.length; i++) out[i] = V[i] < iso ? 1 : 0;
        return out;
      }
      const sp: SectionAnalysisParams = {
        type: s.type,
        customFormula: s.customFormula,
        weights: [...s.weights] as [number, number, number, number],
        periods: kk,
        mode: s.structureMode,
        gradientDir: s.gradientDir,
        container: forceCube ? 'cube' : s.containerShape,
        isoUsed: overridePeriods == null && lastIsoUsed ? lastIsoUsed : baseIso(s) || Math.max(0.05, s.thickness * 0.75),
        endplateMm: forceCube || overridePeriods != null ? 0 : s.endplateMm,
      };
      const out = new Uint8Array(R * R * R);
      for (let iz = 0; iz < R; iz++) {
        const pz = -1 + (2 * (iz + 0.5)) / R;
        for (let iy = 0; iy < R; iy++) {
          const py = -1 + (2 * (iy + 0.5)) / R;
          for (let ix = 0; ix < R; ix++) {
            const px = -1 + (2 * (ix + 0.5)) / R;
            out[ix + iy * R + iz * R * R] = isSolidAt(sp, px, py, pz) ? 1 : 0;
          }
        }
      }
      return out;
    };

    if (mode === 'tissue') {
      const { simulateTissueGrowth } = await loadTissue();
      const R = Math.min(24, Math.max(16, Math.round(pickNum('R', 20))));
      const days = Math.min(42, Math.max(7, Math.round(pickNum('days', 28))));
      const solid = buildVoxelMask(R);
      const res = simulateTissueGrowth({ R, solid, days });
      const lastO2 = res.o2Frames[res.o2Frames.length - 1];
      if (!baseGeo || !baseGeo.index) await awaitNextRebuild(10_000);
      const geo = baseGeo;
      const pos = geo?.attributes.position?.array as Float32Array | undefined;
      let vertexColored = false;
      if (geo && pos && lastO2) {
        const { mapElementFieldToVertexColors } = await loadPlasticityColor();
        const normPos = new Float32Array(pos.length);
        for (let i = 0; i < pos.length; i++) {
          normPos[i] = Math.max(-1, Math.min(1, pos[i] / Math.PI));
        }
        const colors = mapElementFieldToVertexColors(normPos, R, lastO2, 0, 1, sampleCoolWarmInto);
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geo.attributes.color.needsUpdate = true;
        if (meshFill && meshFill.material instanceof THREE.MeshPhysicalMaterial) {
          meshFill.material.vertexColors = true;
          meshFill.material.needsUpdate = true;
        }
        vertexColored = true;
      }
      const lastStat = res.stats[res.stats.length - 1];
      result.tissue = {
        R,
        days,
        finalMeanO2: Number((lastStat?.meanO2 ?? 0).toFixed(4)),
        finalViabilityPct: Number(((lastStat?.viability ?? 0) * 100).toFixed(1)),
        finalNecrosisPct: Number((lastStat?.necrosisPct ?? 0).toFixed(1)),
        finalMineralPct: Number((lastStat?.mineralPct ?? 0).toFixed(1)),
        meanO2Core: Number(res.meanO2Core.toFixed(4)),
        meanO2Shell: Number(res.meanO2Shell.toFixed(4)),
        coreToShellO2Ratio: Number((res.meanO2Shell > 1e-6 ? res.meanO2Core / res.meanO2Shell : 0).toFixed(3)),
        massBalancePct: Number((res.massBalance * 100).toFixed(3)),
        curve: res.stats,
        vertexColored,
        elapsedMs: Math.round(res.elapsedMs),
      };
    }

    if (mode === 'levelset') {
      const { phiToVField } = await loadLevelSet();
      const R = Math.min(20, Math.max(12, Math.round(pickNum('R', 16))));
      const steps = Math.min(16, Math.max(2, Math.round(pickNum('steps', 4))));
      const wStiff = pickNum('wStiff', 1);
      const wFlow = pickNum('wFlow', 0.25);
      const solid = buildVoxelMask(R);
      const phi0 = new Float64Array(R * R * R);
      for (let i = 0; i < phi0.length; i++) phi0[i] = solid[i] ? 1 : -1;
      const res = await runLevelSetAsync({ R, phi0, steps, wStiff, wFlow });
      const c0 = res.compliance[0] ?? 0;
      const cEnd = res.compliance[res.compliance.length - 1] ?? c0;
      const complianceDropPct = c0 > 1e-12 ? ((c0 - cEnd) / c0) * 100 : 0;
      const f0 = res.flowProxy[0] ?? 0;
      const fEnd = res.flowProxy[res.flowProxy.length - 1] ?? f0;
      const sfEnd = res.solidFraction[res.solidFraction.length - 1] ?? (res.solidFraction[0] ?? 0);
      const applyToViewport = pArgs.applyToViewport !== false && args.applyToViewport !== false;
      let appliedToViewport = false;
      let vertCount = 0;
      let triCount = 0;
      if (applyToViewport) {
        const vField = phiToVField(res.phi, R, 0);
        if (rebuildTimer) { clearTimeout(rebuildTimer); rebuildTimer = null; }
        if (hdUpgradeTimer) { clearTimeout(hdUpgradeTimer); hdUpgradeTimer = null; }
        bridge.invalidate();
        const surf = buildSurface({
          type: s.type,
          iso: 0,
          periods: s.cellSize,
          resolution: R,
          targetPorosity: undefined as unknown as number,
          weights: [...s.weights] as [number, number, number, number],
          structureMode: 'solid_network',
          containerShape: s.containerShape,
          thickness: s.thickness,
          gradientDir: s.gradientDir,
          hybrid: s.hybrid,
          customFormula: s.customFormula,
          preview: true,
          endplateMm: s.endplateMm,
          mmPerWc: effMm(s),
          gpuVField: vField,
        });
        if (surf.type === 'result' && surf.positions && surf.normals && surf.indices && surf.vertCount > 0 && surf.triCount > 0) {
          lastPorosityEstimate = surf.porosityEstimate;
          lastMeshSolidFraction = surf.meshSolidFraction ?? null;
          lastIsoUsed = surf.isoUsed;
          lastBuildResolution = R;
          lastAppliedGeometryKey = buildRequestKey(s, R);
          levelsetOverrideStateKey = geometryStateKey(s);
          if (surf.surfaceArea != null && surf.envelopeVolume != null) {
            lastPhysicsMetrics = computePhysicsMetrics(
              s.type,
              surf.porosityEstimate,
              surf.surfaceArea,
              surf.envelopeVolume,
              s.material,
              s.structureMode,
            );
          }
          if (microTimer) { clearTimeout(microTimer); microTimer = null; }
          lastMicroTort = '水平集派生结果暂不支持';
          lastMicroStiff = '—';
          applyGeometry(surf.positions, surf.normals, surf.indices, surf.vertCount, surf.triCount);
          appliedToViewport = true;
          vertCount = surf.vertCount;
          triCount = surf.triCount;
        }
      }
      result.levelset = {
        R,
        steps,
        wStiff,
        wFlow,
        initialCompliance: Number(c0.toFixed(4)),
        finalCompliance: Number(cEnd.toFixed(4)),
        complianceDropPct: Number(complianceDropPct.toFixed(2)),
        initialFlowProxy: Number(f0.toFixed(4)),
        finalFlowProxy: Number(fEnd.toFixed(4)),
        finalSolidPct: Number((sfEnd * 100).toFixed(1)),
        gradNormMean: Number(res.gradNormMean.toFixed(3)),
        appliedToViewport,
        vertCount,
        triCount,
        elapsedMs: Math.round(res.elapsedMs),
      };
    }

    if (mode === 'phononic') {
      const { solvePhononicBands } = await loadPhononic();
      const rawN = Math.round(pickNum('N', 7));
      const N = Math.min(11, Math.max(5, rawN % 2 === 0 ? rawN + 1 : rawN));
      const solid = buildVoxelMask(N, 1, true);
      const rhoS = matKey === 'polymer' ? 1250 : matKey === 'thermal' ? 2700 : 4430;
      const matrixEPa = baseE * 1e9;
      const unitMm = (s.specimenSizeMm ?? s.cellSize) / Math.max(1, s.cellSize);
      const cellSizeM = pickNum('cellSizeM', unitMm * 1e-3);
      try {
        const res = solvePhononicBands({
          N,
          solid,
          rhoS,
          matrixEPa,
          cellSizeM,
          numBands: 8,
          kPointsPerSeg: 4,
          maxIter: 100,
        });
        const hzOf = (w: number) => w / (2 * Math.PI);
        const waveSpeedRatio = res.cTargetMs > 0 ? res.cMeasuredMs / res.cTargetMs : 0;
        result.phononic = {
          N,
          rhoS,
          matrixEGPa: baseE,
          cellSizeMm: Number((cellSizeM * 1000).toFixed(3)),
          zeroModesAtGamma: res.zeroModesAtGamma,
          waveSpeedRatio: Number(waveSpeedRatio.toFixed(3)),
          relativeDensity: Number(res.solidFraction.toFixed(3)),
          bandgaps: res.bandgaps.map((g) => ({
            lowerHz: Math.round(hzOf(g.lower)),
            upperHz: Math.round(hzOf(g.upper)),
            bgPct: Number(g.bgPct.toFixed(2)),
            between: g.between,
          })),
          pathX: res.pathX,
          ticks: pathTicks(res),
          bandsHz: res.bands.map((b) => b.map((w) => Number(hzOf(w).toFixed(1)))),
          elapsedMs: Math.round(res.elapsedMs),
        };
      } catch (err) {
        return {
          ok: false,
          summary: `声子能带求解失败：${err instanceof Error ? err.message : String(err)}`,
          state: agentStateSnapshot(s),
        };
      }
    }
  }

  return { ok: true, summary: JSON.stringify(result), state: agentStateSnapshot(s), data: result };
}

async function agentExportCaeExec(args: Record<string, unknown>): Promise<BridgeResult> {
  const fmt = String(args.fmt ?? 'pkg').toLowerCase();
  const allowed = ['pkg', 'inp', 'ofmesh', 'rvestl', 'caesuite', 'stl', '3mf', 'gcode', 'py', 'm', 'bibtex', 'design'];
  if (!allowed.includes(fmt)) {
    return {
      ok: false,
      summary: `不支持的 CAE 导出格式 "${fmt}"（支持 ${allowed.join('/')}）`,
      state: agentStateSnapshot(getState()),
    };
  }
  if (!baseGeo || !baseGeo.index) {
    await awaitNextRebuild(15_000);
  }
  const out = await handleExportInner(fmt);
  const sNow = getState();
  return {
    ok: out.ok,
    verifyFail: out.verifyFail,
    summary: out.summary,
    state: agentStateSnapshot(sNow),
    data: { fmt, filename: out.filename ?? `tpms-${sNow.type}-p${sNow.porosity}.${fmt}` },
  };
}

function buildAgentTools(): ToolImpl[] {
  return [
    { name: 'tpms_list', write: false, exec: () => agentListExec() },
    { name: 'tpms_estimate', write: false, exec: (args) => agentEstimateExec(args) },
    { name: 'tpms_mesh', write: true, exec: agentMeshExec },
    { name: 'tpms_scenario', write: true, exec: agentScenarioExec },
    { name: 'tpms_design_verify', write: false, exec: agentVerifyExec },
    { name: 'tpms_pareto', write: false, exec: (args) => agentParetoExec(args) },
  ];
}

let caeOverlayGroup: THREE.Group | null = null;

function disposeCaeOverlay(): void {
  if (!caeOverlayGroup) return;
  caeOverlayGroup.traverse((obj) => {
    const anyObj = obj as THREE.Mesh | THREE.LineSegments;
    if (anyObj.geometry) anyObj.geometry.dispose();
    if (anyObj.material) {
      if (Array.isArray(anyObj.material)) anyObj.material.forEach((m) => m.dispose());
      else anyObj.material.dispose();
    }
  });
  ctx?.scene.remove(caeOverlayGroup);
  caeOverlayGroup = null;
}

function parseStlTriangles(buf: Uint8Array, textFallback?: string): Float32Array {
  const headText = textFallback ?? new TextDecoder('ascii').decode(buf.subarray(0, Math.min(256, buf.length)));
  if (headText.trimStart().startsWith('solid') && headText.includes('facet')) {
    const txt = textFallback ?? new TextDecoder('utf-8').decode(buf);
    const coords: number[] = [];
    const re = /vertex\s+([+\-0-9.eE]+)\s+([+\-0-9.eE]+)\s+([+\-0-9.eE]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt)) !== null) {
      coords.push(Number(m[1]), Number(m[2]), Number(m[3]));
    }
    return new Float32Array(coords);
  }
  if (buf.byteLength < 84) return new Float32Array(0);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const nTri = dv.getUint32(80, true);
  const safeTri = Math.min(nTri, Math.floor((buf.byteLength - 84) / 50));
  const out = new Float32Array(safeTri * 9);
  for (let i = 0; i < safeTri; i++) {
    const base = 84 + i * 50 + 12;
    for (let k = 0; k < 9; k++) {
      out[i * 9 + k] = dv.getFloat32(base + k * 4, true);
    }
  }
  return out;
}

async function agentOverlayStlExec(args: Record<string, unknown>): Promise<BridgeResult> {
  if (args.clear === true) {
    disposeCaeOverlay();
    if (meshFill && meshFill.material instanceof THREE.MeshPhysicalMaterial) {
      meshFill.material.opacity = 1;
      meshFill.material.transparent = false;
      meshFill.material.needsUpdate = true;
    }
    return { ok: true, summary: '已清除 3D 视口 STL 流体域叠加层' };
  }
  let rawBytes = new Uint8Array(0);
  const stlText = typeof args.stlText === 'string' ? args.stlText : undefined;
  if (typeof args.stlBase64 === 'string' && args.stlBase64.length > 0) {
    const bin = atob(args.stlBase64);
    rawBytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) rawBytes[i] = bin.charCodeAt(i);
  } else if (stlText) {
    rawBytes = new TextEncoder().encode(stlText);
  }
  const positions = parseStlTriangles(rawBytes, stlText);
  if (positions.length < 9) {
    return { ok: false, summary: 'STL 叠加解析异常：未包含有效三角面片' };
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = 0.5 * (minX + maxX), cy = 0.5 * (minY + maxY), cz = 0.5 * (minZ + maxZ);
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-6);
  const sc = (2 * Math.PI * DISPLAY_SCALE) / span;
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = (positions[i] - cx) * sc;
    positions[i + 1] = (positions[i + 1] - cy) * sc;
    positions[i + 2] = (positions[i + 2] - cz) * sc;
  }

  disposeCaeOverlay();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.computeVertexNormals();

  const grp = new THREE.Group();
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0x22d3ee,
    roughness: 0.25,
    metalness: 0.05,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  grp.add(new THREE.Mesh(geo, mat));
  const wf = new THREE.LineSegments(
    new THREE.WireframeGeometry(geo),
    new THREE.LineBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.28 }),
  );
  grp.add(wf);
  ctx?.scene.add(grp);
  caeOverlayGroup = grp;

  if (meshFill && meshFill.material instanceof THREE.MeshPhysicalMaterial) {
    meshFill.material.transparent = true;
    meshFill.material.opacity = 0.22;
    meshFill.material.needsUpdate = true;
  }

  const label = typeof args.label === 'string' && args.label ? args.label : 'CFD STL';
  const nTri = Math.round(positions.length / 9);
  return {
    ok: true,
    summary: `已叠加 3D STL 网格预览：${label}（${nTri.toLocaleString()} 三角面）`,
    data: { label, triangles: nTri },
  };
}

/** 双壳桥（方向 B1）：被嵌入时开桥——harness 壳经桥驱动同一套执行体（同源校验+重活滑动窗 cap 自守） */
function wireHarnessBridge(): void {
  if (window.parent === window) return;
  serveBridge({
    apply: agentMeshExec,
    verify: agentVerifyExec,
    scenario: agentScenarioExec,
    simulate: agentSimulateExec,
    'export-cae': agentExportCaeExec,
    'overlay-stl': agentOverlayStlExec,
    'get-state': () => {
      const s = getState();
      const sizeTxt = s.specimenSizeMm != null ? ` L=${s.specimenSizeMm}mm` : '';
      return {
        ok: true,
        summary: `${s.type} p=${s.porosity}% k=${s.cellSize}${sizeTxt} ${s.structureMode} ${s.containerShape}`,
        state: agentStateSnapshot(s),
      };
    },
  });
}
wireHarnessBridge();

/** Agent 设置 UI（provider/端点/模型/Key）+ 运行秒表/停止 */
function wireAgentCfgUi(): void {
  const providerSel = document.getElementById('nl-provider') as HTMLSelectElement | null;
  const cfgBtn = document.getElementById('nl-cfg-btn');
  const cfgRow = document.getElementById('nl-cfgrow');
  const baseurlEl = document.getElementById('nl-baseurl') as HTMLInputElement | null;
  const modelEl = document.getElementById('nl-model') as HTMLInputElement | null;
  const keyEl = document.getElementById('nl-key-input') as HTMLInputElement | null;
  const rememberEl = document.getElementById('nl-key-remember') as HTMLInputElement | null;
  const saveBtn = document.getElementById('nl-cfg-save');
  if (!providerSel) return;
  const cfg0 = loadAgentCfg();
  providerSel.value = cfg0.kind;
  if (baseurlEl && cfg0.baseUrl) baseurlEl.value = cfg0.baseUrl;
  if (modelEl && cfg0.model) modelEl.value = cfg0.model;
  if (rememberEl) rememberEl.checked = cfg0.rememberKey;
  const endpointHint = () => {
    if (!baseurlEl || !modelEl) return;
    const kind = providerSel.value as AgentCfg['kind'];
    if (kind === 'rules') { baseurlEl.placeholder = '—（本地规则模式）'; modelEl.placeholder = '—'; return; }
    const k = kind === 'openai' ? 'openai' : 'ollama';
    baseurlEl.placeholder = `Base URL（默认 ${DEFAULT_ENDPOINTS[k]}）`;
    modelEl.placeholder = `模型（默认 ${DEFAULT_MODELS[k]}）`;
  };
  endpointHint();
  providerSel.addEventListener('change', () => { endpointHint(); saveAgentCfg({ ...loadAgentCfg(), kind: providerSel.value as AgentCfg['kind'] }); });
  cfgBtn?.addEventListener('click', () => { if (cfgRow) cfgRow.style.display = cfgRow.style.display === 'none' ? 'flex' : 'none'; });
  saveBtn?.addEventListener('click', () => {
    const kind = providerSel.value as AgentCfg['kind'];
    const cfg: AgentCfg = {
      kind,
      baseUrl: baseurlEl?.value.trim() || undefined,
      model: modelEl?.value.trim() || undefined,
      rememberKey: rememberEl?.checked ?? false,
    };
    saveAgentCfg(cfg);
    if (keyEl) setByoKey(keyEl.value.trim(), cfg.rememberKey);
    nlAppend('助手：Agent 设置已保存（Key 仅存本浏览器，不进分享链接/导出件；勾选「记住」=localStorage 持久存于本站源，取消勾选再保存即清除持久副本）');
  });
}

/** LLM Agent 异步运行（含秒表/停止/错误回退规则版） */
async function runAgentUi(text: string, cfg: AgentCfg): Promise<void> {
  const stat = document.getElementById('nl-run-stat');
  const stopBtn = document.getElementById('nl-stop');
  let stopped = false;
  let elapsed = 0;
  const timer = window.setInterval(() => {
    elapsed++;
    if (stat) stat.textContent = `${elapsed}s`;
  }, 1000);
  const cleanup = () => {
    window.clearInterval(timer);
    if (stat) stat.textContent = '';
    if (stopBtn) stopBtn.style.display = 'none';
  };
  const fallbackRules = (why: string) => {
    nlAppend('助手：' + why + '——已回退本地规则解析本次指令');
    const input = document.getElementById('nl-input') as HTMLInputElement | null;
    if (input) { input.value = text; applyNLIntent(parseNL(text)); input.value = ''; }
  };
  const onStop = () => { stopped = true; };
  stopBtn?.addEventListener('click', onStop, { once: true });
  if (stopBtn) stopBtn.style.display = '';
  try {
    const provider = createBrowserProvider(cfg, getByoKey());
    await runAgent(text, {
      complete: (m, t) => provider.complete(m as never, t as never),
      toolImpls: new Map(buildAgentTools().map((t) => [t.name, t])),
      repairExec: async (patches) => {
        // M4 修复补丁 → 与 tpms_mesh 同映射的确定性应用（REPAIR patches.porosity=0-1 小数口径，
        // agentClampPorosity 双口径兼容）
        const meshTool = buildAgentTools().find((t) => t.name === 'tpms_mesh')!;
        return meshTool.exec(patches);
      },
      onEvent: (e) => {
        if (e.type === 'round') nlAppend(`…推理中（第 ${e.round} 轮${e.repairMode ? ' · 修复菜单' : ''}）`);
        else if (e.type === 'tool-start') nlAppend(`→ ${e.name} ${e.digest}`);
        else if (e.type === 'repair-applied') nlAppend(`✎ 有界修复已应用：${JSON.stringify(e.patches)} — ${e.reason}`);
        else if (e.type === 'tool-end') nlAppend(`${e.result.ok ? '✓' : '✗'} ${e.name}: ${e.result.summary.slice(0, 300)}`);
        else if (e.type === 'rejected') fallbackRules(`指令被契约拦截器拒绝（${e.errors.slice(0, 2).join('；')}）`);
        else if (e.type === 'budget-stop') nlAppend(`助手：本次指令算力预算熔断（Σ=${e.used}/${e.limit}，E5 联合预算）——请减小周期数或分步下达`);
        else if (e.type === 'stopped') nlAppend('助手：已手动停止');
      },
      isStopped: () => stopped,
    });
  } catch (e) {
    if (e instanceof BrowserLlmError) {
      const hint = e.code === 'ERR_CORS_OR_NETWORK'
        ? `端点不可达/CORS 拦截（${e.message}）——智谱开放平台为自域白名单不支持浏览器直连，可用 DeepSeek/OpenRouter 或本地 Ollama`
        : e.message;
      fallbackRules(`LLM 通道错误 [${e.code}] ${hint}`);
    } else {
      fallbackRules(`Agent 异常：${e instanceof Error ? e.message : String(e)}`);
    }
  } finally {
    cleanup();
    stopBtn?.removeEventListener('click', onStop);
  }
}

/** send 路径决策：无 key/规则模式 → 原同步路径（零回归基线）；否则 Agent 异步 */
function nlSendDecided(input: HTMLInputElement): void {
  const text = input.value;
  if (!text.trim()) return;
  const cfg = loadAgentCfg();
  const needKey = cfg.kind === 'openai';
  if (cfg.kind === 'rules' || (needKey && !getByoKey())) {
    if (needKey && !getByoKey()) nlAppend('助手：未配置 API Key（设置里填写），本次走本地规则解析');
    applyNLIntent(parseNL(text));   // 原路径：内部自带「你：」回显
    input.value = '';
    return;
  }
  nlAppend('你：' + text);
  input.value = '';
  void runAgentUi(text, cfg);
}

function wireNLChat(): void {
  const fab = document.getElementById('nl-fab');
  const panel = document.getElementById('nl-panel');
  const input = document.getElementById('nl-input') as HTMLInputElement | null;
  const log = document.getElementById('nl-log');
  const send = () => {
    if (!input || !input.value.trim()) return;
    nlSendDecided(input);
  };
  document.getElementById('nl-clear')?.addEventListener('click', () => {
    if (log) log.textContent = '';
    try { sessionStorage.removeItem('tpms.nl.log'); } catch { /* 忽略 */ }
  });
  fab?.addEventListener('click', () => { if (panel) panel.style.display = panel.style.display === 'none' ? 'flex' : 'none'; });
  document.getElementById('nl-send')?.addEventListener('click', send);
  // 批次三 §3：NL 抽屉 45↔85vh 展开切换（移动端 ≤980px；桌面按钮隐藏不影响浮动面板）
  document.getElementById('nl-expand')?.addEventListener('click', () => {
    document.getElementById('nl-panel')?.classList.toggle('nl-expanded');
  });
  input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
  try { const saved = sessionStorage.getItem('tpms.nl.log'); if (saved && log) log.innerHTML = saved; } catch { /* 忽略 */ }
  document.querySelectorAll('.nl-chip').forEach((chip) => {
    if (chip.id === 'nl-clear') return;
    chip.addEventListener('click', () => {
      if (input) input.value = (chip as HTMLElement).dataset.q ?? '';
      send();
    });
  });
}
wireNLChat();
wireAgentCfgUi();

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
document.getElementById('btn-phonon')?.addEventListener('click', async () => {
  const { solvePhononicBands } = await loadPhononic();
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
      container: 'cube', isoUsed: lastIsoUsed, endplateMm: 0,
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

// ── 【v7.0 Stage IV】组织长入 0~28 天：模拟 + 时序云图播放 ──
let tissueResult: TissueResult | null = null;
let tissueDayIdx = 0;

let plasticityColorMod: typeof import('./physics/gpu-plasticity-webgpu') | null = null;
function tissueApplyFrame(): void {
  if (!tissueResult || !baseGeo || !plasticityColorMod) return;
  const fr = Math.min(tissueDayIdx, tissueResult.o2Frames.length - 1);
  const field = tissueResult.o2Frames[fr];
  const pos = baseGeo.attributes.position.array as Float32Array;
  const colored = plasticityColorMod.mapElementFieldToVertexColors(pos, tissueResult.R, field, 0, 1, sampleCoolWarmInto);
  baseGeo.setAttribute('color', new THREE.BufferAttribute(colored, 3));
  const mat = getMaterial(getState().material, getState().model);
  mat.vertexColors = true;
  mat.needsUpdate = true;
  requestRender();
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

document.getElementById('btn-tissue')?.addEventListener('click', async () => {
  const { simulateTissueGrowth } = await loadTissue();
  plasticityColorMod = await loadPlasticityColor();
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
      container: 'cube', isoUsed: lastIsoUsed, endplateMm: 0,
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

// ── 【v7.0 Stage V】水平集主动拓扑优化 ──
let lsPhi: Float64Array | null = null;
let lsR = 0;
let lsIso = 0;
let lsAccumSteps = 0;
let lsRunning = false;
/** 水平集初始场对应的几何状态；防止改参后把旧 phi 当成新设计应用。 */
let lsSourceStateKey: string | null = null;
let lsAbort: AbortController | null = null;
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
    if (btnApply) btnApply.style.display = 'none';
  }
  const unsupported = s.type === 'custom' || s.type === 'lidinoid' || s.type === 'splitp' || s.type === 'octo' || s.type === 'karcher' || s.type === 'fks' || s.type === 'fky' || s.type === 'gprime' || s.type === 'fcks' || s.type === 'dprime' || s.type === 'dp' || s.type === 'dd' || s.type === 'dg' || s.type === 'fcky' || s.type === 'cdd' || s.type === 'slotp' || s.type === 'fs' || s.type === 'qstar' || s.type === 'ws' || s.type === 'strutbcc' || s.type === 'strutoctet' || s.hybrid.enabled || s.isoGrad.enabled || s.structureMode !== 'solid_network';
  if (unsupported && !lsPhi) {
    if (out) { out.style.display = 'block'; out.textContent = '水平集演化需 solid_network + 内置曲面类型（custom/lidinoid/splitp/混合/壳模式不支持的语义源限制）'; }
    return;
  }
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
      // 初始 Φ：当前结构体素场（solid = V < isoUsed）
      const params: SectionAnalysisParams = {
        type: s.type, customFormula: s.customFormula, weights: s.weights,
        periods: s.cellSize, mode: s.structureMode, gradientDir: s.gradientDir,
        container: 'cube', isoUsed: lastIsoUsed, endplateMm: 0,
      };
      lsR = R;
      lsIso = lastIsoUsed;
      lsPhi = new Float64Array(R * R * R);
      for (let iz = 0; iz < R; iz++) for (let iy = 0; iy < R; iy++) for (let ix = 0; ix < R; ix++) {
        const i = ix + iy * R + iz * R * R;
        const x = ((ix + 0.5) / R) * 2 - 1, y = ((iy + 0.5) / R) * 2 - 1, z = ((iz + 0.5) / R) * 2 - 1;
        lsPhi[i] = isSolidAt(params, x, y, z) ? 0.05 : -0.05;
      }
      lsAccumSteps = 0;
      lsSourceStateKey = sourceKey;
    }
    if (ac.signal.aborted) throw new HeavySimCancelledError('用户已取消水平集演化');
    const res = await runLevelSetAsync(
      { R: lsR, phi0: lsPhi, steps: 10, wStiff: 1, wFlow, reinitEvery: 10 },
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
    buildGeneration++;
    gpuSeq++;
    const { phiToVField } = await loadLevelSet();
    const vField = phiToVField(lsPhi, lsR, lsIso);
    // 经 gpuVField 注入既有 Surface Nets 管线（水密提取，分辨率 = lsR）
    const params: BuildParams = {
      type: s.type, iso: lsIso, periods: s.cellSize,
      resolution: lsR, targetPorosity: undefined as unknown as number,
      weights: s.weights, structureMode: 'solid_network',
      containerShape: 'cube', thickness: s.thickness,
      gradientDir: s.gradientDir, hybrid: s.hybrid,
      customFormula: '', preview: false,
      gpuVField: vField,
      mmPerWc: effMm(s),
    };
    const res = buildSurface(params);
    if (res.type !== 'result' || !res.positions || !res.normals || !res.indices) {
      throw new Error(res.error || '水平集结果为空');
    }
    if (!Number.isFinite(res.vertCount) || res.vertCount <= 0
      || !Number.isFinite(res.triCount) || res.triCount <= 0) {
      throw new Error('水平集结果为空网格');
    }
    // 先更新派生网格的完整元数据，再挂载几何；applyGeometry() 会立即刷新统计面板。
    lastPorosityEstimate = res.porosityEstimate;
    lastMeshSolidFraction = res.meshSolidFraction ?? null;
    lastIsoUsed = res.isoUsed;
    lastBuildResolution = lsR;
    lastAppliedGeometryKey = buildRequestKey(s, lsR);
    levelsetOverrideStateKey = geometryStateKey(s);
    if (res.surfaceArea != null && res.envelopeVolume != null) {
      lastPhysicsMetrics = computePhysicsMetrics(
        s.type,
        res.porosityEstimate,
        res.surfaceArea,
        res.envelopeVolume,
        s.material,
        s.structureMode,
      );
    } else {
      lastPhysicsMetrics = null;
    }
    // 该结果来自离散 phi，而不是当前隐函数；清除可能属于旧网格的异步分析，
    // 并在面板中明确标记不可用，避免把旧迂曲度/刚度误报为优化后结果。
    if (microTimer) {
      clearTimeout(microTimer);
      microTimer = null;
    }
    lastMicroTort = '水平集派生结果暂不支持';
    lastMicroStiff = '—';
    applyGeometry(res.positions!, res.normals!, res.indices!, res.vertCount, res.triCount);
    updateFormulaDisplay(s.type, s.weights, res.isoUsed ?? 0);
    updateTips(s.type, s.porosity, s.thickness, res.porosityEstimate ?? null);
    if (s.slice < 100) schedulePercolation(80);
    flashToast(`已应用 ${lsAccumSteps} 步演化结果（${res.vertCount} 顶点）`);
  } catch (err) {
    flashToast('应用失败：' + (err instanceof Error ? err.message : String(err)));
  }
});

/** 能带图高对称点刻度（Γ-X-M-R-Γ，坐标 = 实际累计路径比） */
function pathTicks(res: PhononicResult): { label: string; x: number }[] {
  const xMax = res.pathX[res.pathX.length - 1] || 1;
  return res.ticks.map((t) => ({ label: t.label, x: t.x / xMax }));
}

// ── 重建调度 ─────────────────────────────────────────────
interface RebuildOutcome {
  /** true = 缓存命中并已同步应用（不发 worker 请求） */
  fromCache: boolean;
  /** waitForResult=true 时，构建结果/错误/淘汰/超时均由此 Promise 结束 */
  completion?: Promise<WorkerResponse>;
}

/** 重建；默认保持原有 fire-and-forget 行为，参数扫描可请求可等待结果。 */
function rebuild(preview: boolean, waitForResult = false): RebuildOutcome {
  const s = getState();
  // 三级 LOD：preview 低分辨率 → 中等过渡 → 全高清
  let R: number;
  if (preview) {
    R = 28;  // Level 1: 极低分辨率，拖动时丝滑跟手
  } else if (isFirstBuild) {
    R = hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize);  // Level 3: 首屏直接高清
  } else {
    R = l2Resolution(s.type, s.structureMode, s.gradientDir, s.cellSize);  // Level 2: 中等分辨率
    // 【2026-10-03 升档单 job】l2 档大于已缓存最大档（升档态）时 l2 让位 HD：否则
    // rebuild(l2) 与 scheduleHdUpgrade(HD) 双 Worker 全量并行互拖（5120 三角实测
    // R69/R89 交错抢核）。HD 就绪后 l2 由降采样瞬时供给，不损失任何档位。
    if (meshCont) {
      let maxTier = 0;
      for (const k of meshCont.sdfCache.keys()) if (k > maxTier) maxTier = k;
      if (R + 1 > maxTier) R = hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize);
    }
  }

  // 缓存检查
  const key = cacheKey(s, R) + meshContTag();
  const cached = geoCache.get(key);
  if (cached) {
    // A cache hit can happen while an older GPU precompute/Worker request is
    // still in flight (for example when the user returns to a prior slider
    // value). Invalidate that request before applying the cached frame so its
    // late response cannot settle a sweep or leave `activeBuild` stale.
    bridge.invalidate();
    activeBuild = null;
    buildGeneration++;
    gpuSeq++;
    // 缓存命中：瞬间恢复（注意：此路径不派发 worker 结果——调用方若在等待结果需以此返回值区分）
    // 颜色不入缓存：由 applyGeometry 内部按当前着色状态现场补算
    // 命中后移动到队尾，避免“LRU”退化成 FIFO。
    geoCacheTouch(key);
    // Restore all result metadata together with the canonical arrays. Without
    // this, a material-only change (which intentionally reuses geometry) keeps
    // the previous material's modulus/yield values and stale micro-physics.
    lastPorosityEstimate = cached.porosityEstimate;
    lastMeshSolidFraction = cached.meshSolidFraction;
    lastIsoUsed = cached.isoUsed;
    lastBuildResolution = R;
    if (cached.surfaceArea != null && cached.envelopeVolume != null) {
      lastPhysicsMetrics = computePhysicsMetrics(
        s.type,
        cached.porosityEstimate,
        cached.surfaceArea,
        cached.envelopeVolume,
        s.material,
        s.structureMode,
      );
    } else {
      lastPhysicsMetrics = null;
    }
    lastAppliedGeometryKey = buildRequestKey(s, R);
    levelsetOverrideStateKey = null;
    applyGeometry(cached.positions, cached.normals, cached.indices, cached.vertCount, cached.faceCount);
    if (s.slice < 100) schedulePercolation(80);
    scheduleMicroPhysics(250);
    updateFormulaDisplay(s.type, s.weights, cached.isoUsed);
    updateTips(s.type, s.porosity, s.thickness, cached.porosityEstimate);
    if (nlRebuildPending) { nlAppend('助手：几何重建完成 ✓'); nlRebuildPending = false; }
    runPendingNLExport();
    return { fromCache: true };
  }

  // B+ 专项：mesh 容器 SDF 该 R 档未就绪时，meshSdfFor 内部先尝试降采样（有更大缓存档
  // 即时供给）并触发异步预热——绝不主线程同步算 SDF（冻结源），也绝不无 SDF 降级 cube
  // 裁剪重建（红队 A C-3 竞态先例：屏幕保形/静默 cube 是 CRITICAL 形态）。
  // 【2026-10-03 修】降采样命中则本轮继续正常重建：原实现无条件 return 把降采样结果
  // 丢弃——升档拖动期间 preview/l2/HD 全部 no-op，屏幕定格旧帧直至全量就绪
  // （5120 三角实测 167s 零视觉反馈）。仅真无档（如上传中）才跳过，预热完成后重入。
  if (meshCont && !meshCont.sdfCache.has(R + 1)) {
    if (!meshSdfFor(R)) return { fromCache: false };
  }

  // A2 exact 求解器（与 CLI 默认同源）：纯 solid_network + 无修饰时用解析 iso*，
  // 避免 UI 导出与 CLI mesh 同参数 iso 不一致。shell/hybrid/neural/… 仍走体素二分。
  const exactCapable =
    s.structureMode === 'solid_network'
    && !s.isoGrad.enabled
    && !s.hybrid.enabled
    && !s.neural.enabled
    && !s.hierarchical.enabled
    && (s.stress?.preset === undefined || s.stress.preset === 'none')
    && s.type !== 'custom'
    && !meshCont;
  // 批十一 P1：iso/目标孔隙率/渐变 spec 三元组单源（resolveBuildTrio）——此前 HD 升档
  // 与导出级重建经 resolveExportPorosity 二分回退丢 isoGrad（渐变帧/导出变均匀几何）。
  // 渐变口径=主重建原语（iso=baseIso+二分关闭+makeZGrad 场内偏置），非渐变路径三元组
  // 恒等于 resolveExportPorosity（字节级不变）。
  const buildTrio = resolveBuildTrio(s);
  let isoOut = buildTrio.iso;
  let targetPorosity: number | undefined = buildTrio.targetPorosity;
  pendingExactFix = null;
  lastBuildUsedExact = false;
  if (exactCapable && !preview) {
    lastBuildUsedExact = true;
    try {
      const fExact = getTpmsFunction(s.type, s.customFormula || undefined);
      // 仅当状态指纹未变时才消费割线 iso——用户改参后残留的 forceExactIso 必须作废
      const wantKey = buildRequestKey(s, R);
      if (forceExactIso && forceExactIso.stateKey === wantKey) {
        isoOut = forceExactIso.iso;
        forceExactIso = null;
        targetPorosity = undefined;
      } else {
        forceExactIso = null;
        const { iso: isoStar, slope, band } = solveIsoAnalytic(fExact as (x: number, y: number, z: number, w: number[] | readonly number[]) => number, s.porosity / 100, s.weights, undefined, `ui:${s.type}:${s.customFormula || ''}`);
        isoOut = isoStar;
        targetPorosity = undefined;
        // stateSig 供结果处理器校验：in-flight 响应到达时用户已改参则弃用旧 fix
        //（复审 L-3：与 forceExactIso 的 stateKey 防护对称）
        pendingExactFix = { target: s.porosity / 100, slope, iso: isoStar, band, stateSig: geometryStateKey(s) };
      }
    } catch {
      // 解析求根失败回退体素二分（保持可构建）
    }
  }

  const params: BuildParams = {
    type: s.type,
    iso: isoOut,
    periods: s.cellSize,
    resolution: R,
    targetPorosity: targetPorosity as number,
    weights: s.weights,
    structureMode: s.structureMode,
    containerShape: s.containerShape,
    thickness: s.thickness,
    gradientDir: s.gradientDir,
    hybrid: s.hybrid,
    customFormula: s.customFormula,
    preview,
    coloring: effectiveColoring(s),
    mmPerWc: effMm(s),
    endplateMm: meshCont ? 0 : s.endplateMm,
    stress: s.stress,
    hierarchical: s.hierarchical,
    neural: s.neural,
    // C1 渐变等值场（批十一：spec 由 resolveBuildTrio 单源供给，与 HD/导出重建同口径）：
    // 开启时 targetPorosity 二分必须停用（surface-nets 互斥守卫），
    // iso 采用 baseIso 基准 + z 向三平台偏移（底 hard / 基准 0 / 顶 soft）。
    isoGrad: buildTrio.isoGrad,
    ...(meshCont ? meshContParams(R) : {}),
  };

  const completion = dispatchFullBuild(params, buildRequestKey(s, R), waitForResult);
  if (s.hierarchical.enabled) scheduleHierarchicalStats();
  return { fromCache: false, completion };
}

function scheduleRebuild(preview: boolean, skipHistory = false): void {
  // Any normal rebuild request supersedes a manually applied level-set result.
  levelsetOverrideStateKey = null;
  // B5：常规重建接管一次性 MT 预览时显式告知（不再静默冲掉）
  if (oneShotPreview) {
    flashToast(oneShotPreview === 'region' ? '已退出「双族分区 region」一次性预览：常规重建已接管视图' : '已退出「径向梯度 radial-grad」一次性预览：常规重建已接管视图');
    oneShotPreview = null;
  }
  // 仅完整重建时记录历史；undo/redo 恢复后的重建跳过（否则会把恢复态压栈、丢弃 redo 分支）
  if (!preview && !skipHistory) pushHistory();
  if (rebuildTimer) clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => {
    rebuildTimer = null;
    refreshTaskFlow(); // 设计变更后③④按指纹比对转 stale（幂等：指纹未变不翻转）
    { // 批二十：设计变更时若工作台卡展开则同步刷新命令（T6-P1：程序赋值 open 不触发 toggle）
      const sb = document.getElementById('sect-simbench') as HTMLDetailsElement | null;
      if (sb?.open) refreshSimBench();
    }
    rebuild(preview);
  }, preview ? 16 : 150);
}

/** 松手后先渲染中等分辨率，再自动升级到全高清 */
function scheduleHdUpgrade(): void {
  if (hdUpgradeTimer) clearTimeout(hdUpgradeTimer);
  hdUpgradeTimer = setTimeout(() => {
    hdUpgradeTimer = null;
    const s = getState();
    const fullR = hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize);
    // B+ 专项：HD 档 SDF 未就绪时本轮跳过（异步预热完成后 scheduleRebuild 会再到此）
    if (meshCont && !meshCont.sdfCache.has(fullR + 1)) {
      meshSdfFor(fullR);
      return;
    }
    // 【2026-10-02 审查 M3】与主重建/导出同一 exact 口径（resolveExportPorosity）：
    // 此前走 baseIso+legacy 体素二分，HD 帧 iso 与 l2 exact 帧口径漂移，且其 isoUsed
    // 会被 worker 结果处理器登记为 lastExactIso（lastBuildUsedExact 未重置）。
    // 【批十一 P1】iso/targetPorosity/isoGrad 三元组改 resolveBuildTrio 单源——此前经
    // resolveExportPorosity 二分回退丢 isoGrad（渐变设计 HD 帧变均匀几何）。
    const buildTrio = resolveBuildTrio(s);
    lastBuildUsedExact = buildTrio.targetPorosity === undefined && !s.isoGrad.enabled;
    const params: BuildParams = {
      type: s.type,
      iso: buildTrio.iso,
      periods: s.cellSize,
      resolution: fullR,
      targetPorosity: buildTrio.targetPorosity as number,
      weights: s.weights,
      structureMode: s.structureMode,
      containerShape: s.containerShape,
      thickness: s.thickness,
      gradientDir: s.gradientDir,
      hybrid: s.hybrid,
      mmPerWc: effMm(s),
      customFormula: s.customFormula,
      preview: false,
      coloring: effectiveColoring(s),
      endplateMm: meshCont ? 0 : s.endplateMm,
      stress: s.stress,
      hierarchical: s.hierarchical,
      neural: s.neural,
      isoGrad: buildTrio.isoGrad,
      ...(meshCont ? meshContParams(fullR) : {}),
    };
    dispatchFullBuild(params, buildRequestKey(s, fullR));
    if (s.hierarchical.enabled) scheduleHierarchicalStats();
  }, 350);
}

// ── 着色模式 ─────────────────────────────────────────────
/** field 口径的可用性：需异构混合开启或梯度双壳在场 */
function fieldAvailable(s: AppState): boolean {
  return s.hybrid.enabled || s.structureMode === 'gradient_shell';
}

/** UI 选择到 Worker 参数的有效着色模式（非法选择优雅回退，不静默丢色彩语义） */
function effectiveColoring(s: AppState): ColoringMode {
  if (s.coloring === 'field' && !fieldAvailable(s)) return 'elevation';
  if (s.coloring === 'stress_vm' && s.stress.preset === 'none') return 'elevation';
  return s.coloring;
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
  const manifold = s0.manifold ?? { kind: 'identity', radius: 15, scale: 1.4, axis: 'z' };
  if (manifold.kind !== 'identity' && manifold.kind !== undefined) {
    renderPositions = positions.slice();
    renderNormals = normals.slice();
    mapGeometry(manifold.kind, manifold, { half: Math.PI * s0.cellSize }, renderPositions);
    const tmpGeo = new THREE.BufferGeometry();
    tmpGeo.setAttribute('position', new THREE.Float32BufferAttribute(renderPositions, 3));
    tmpGeo.setIndex(new THREE.BufferAttribute(indices.slice(), 1));
    tmpGeo.computeVertexNormals();
    const nn = tmpGeo.getAttribute('normal').array as Float32Array;
    renderNormals.set(nn.subarray(0, Math.min(renderNormals.length, nn.length)));
    tmpGeo.dispose();
  }

  baseGeo = new THREE.BufferGeometry();
  baseGeo.setAttribute('position', new THREE.Float32BufferAttribute(renderPositions, 3));
  baseGeo.setAttribute('normal', new THREE.Float32BufferAttribute(renderNormals, 3));
  if (cols) {
    baseGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }
  baseGeo.setIndex(new THREE.BufferAttribute(indices, 1));
  baseGeo.computeBoundingSphere();

  const mat = getMaterial(s0.material, s0.model);
  // 顶点色开关打在共享材质上：color attribute 缺失时必须关掉，
  // 否则 Three.js 以未定义 attribute 参与 shader 输出（渲染黑面）
  const wantVertexColors = !!cols && s0.model !== 'strut'; // LineBasicMaterial 无顶点色通道，线框保持纯色
  mat.vertexColors = wantVertexColors;
  mat.needsUpdate = true;

  const s = s0;

  if (s.model === 'strut') {
    // 线框模式
    const edges = new THREE.EdgesGeometry(baseGeo, 15);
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
    meshFill = new THREE.Mesh(baseGeo, mat);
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
    bboxAnnotation.update(baseGeo, effWidthMm(getState()));
  }
  if (caliperTool) {
    caliperTool.dispose();
    caliperTool = meshFill ? new CaliperTool(ctx.renderer, ctx.camera, ctx.scene, meshFill, getState().cellSize) : null;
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

// ── Worker 回调 ─────────────────────────────────────────────
function onWorkerResult(res: WorkerResponse): void {
  if (res.type !== 'result') return;
  const active = activeBuild;
  const current = getState();
  // WorkerBridge 会丢弃旧 id，但状态可能已在防抖窗口内变化、尚未发出
  // 新请求。再次校验世代和参数指纹，阻止旧几何/旧顶点色覆盖新状态。
  if (!active
    || res.id !== active.id
    || active.generation !== buildGeneration
    || buildRequestKey(current, res.resolution) !== active.requestKey) {
    return;
  }
  if (!res.positions || !res.normals || !res.indices
    || !Number.isFinite(res.vertCount) || res.vertCount <= 0
    || !Number.isFinite(res.triCount) || res.triCount <= 0) {
    onWorkerError(res.error || 'Worker 返回空网格');
    return;
  }
  activeBuild = null;
  lastAppliedGeometryKey = buildRequestKey(current, res.resolution);
  levelsetOverrideStateKey = null;
  if (import.meta.env?.DEV) {
    console.debug('[Main] Worker result:', {
      vertCount: res.vertCount,
      triCount: res.triCount,
      porosityEstimate: res.porosityEstimate,
      isoUsed: res.isoUsed,
      buildTimeMs: res.buildTimeMs,
    });
  }

  // exact 一次性割线校正（CLI solveExactPorosity 同策略）：网格实测偏离目标时
  // 用斜率调 iso 再建一档；变差或已够准则不重入（forceExactIso 单次消费）。
  // stateSig 守卫（复审 L-3）：响应到达时若几何状态指纹已变（防抖窗内改参），
  // 旧 fix 与新状态错配——弃用本轮校正，与 forceExactIso 的防护对称。
  if (pendingExactFix) {
    const fix = pendingExactFix;
    pendingExactFix = null;
    if (fix.stateSig !== undefined && fix.stateSig !== geometryStateKey(current)) {
      // 状态已变：跳过校正（新状态的 rebuild 自带新 fix）
    } else {
    const err = res.porosityEstimate - fix.target;
    if (Math.abs(err) > 0.005 && Number.isFinite(fix.slope) && Math.abs(fix.slope) > 1e-6) {
      let next = fix.iso + (fix.target - res.porosityEstimate) / fix.slope;
      // 钳制域与求根域同源（C1：族场值域自适应，非硬编码 ±1.6）
      const bLo = fix.band ? fix.band[0] : -1.6;
      const bHi = fix.band ? fix.band[1] : 1.6;
      next = Math.max(bLo, Math.min(bHi, next - fix.iso > 0.35 ? fix.iso + 0.35 : next < fix.iso - 0.35 ? fix.iso - 0.35 : next));
      if (Math.abs(next - fix.iso) > 1e-4) {
        // 失效未校正缓存，防二次 rebuild 命中旧 iso 帧
        geoCache.delete(cacheKey(current, res.resolution) + meshContTag());
        forceExactIso = { iso: next, stateKey: buildRequestKey(current, res.resolution) };
        // 先落当前帧再校正，避免空白；校正完成后 scheduleRebuild 覆盖
        queueMicrotask(() => scheduleRebuild(false, true));
      }
    }
    }
  }

  if (lastBuildUsedExact && res.isoUsed != null && Number.isFinite(res.isoUsed)) {
    lastExactIso = { iso: res.isoUsed, stateSig: geometryStateKey(current) };
  }
  lastPorosityEstimate = res.porosityEstimate;
  lastMeshSolidFraction = res.meshSolidFraction ?? null;
  // 红队 V-3a：混叠公式（如 sin(x*40)…）的非流形边占比可达 7%——采样定理警示
  {
    const nmRatio = res.nmEdgeCount != null && res.triCount > 0 ? res.nmEdgeCount / (res.triCount * 3) : 0;
    if (nmRatio > 0.02 && !nmWarned) {
      nmWarned = true;
      flashToast('提示：公式变化太快，超出网格采样能力，导出质量会下降。建议降低公式里的频率（如 x*40 改成 x*20），或提高分辨率');
    } else if (nmRatio <= 0.02) {
      nmWarned = false;
    }
  }
  if (res.isoUsed != null) lastIsoUsed = res.isoUsed;
  lastBuildResolution = res.resolution;
  if (current.slice < 100) schedulePercolation(80);   // 重建完成后刷新连通性预检
  scheduleMicroPhysics(250);                              // 三向迂曲度 + 各向异性刚度（重建后自动刷新）

  // 物理指标
  if (res.surfaceArea != null && res.envelopeVolume != null) {
    lastPhysicsMetrics = computePhysicsMetrics(
      current.type,
      res.porosityEstimate,
      res.surfaceArea,
      res.envelopeVolume,
      current.material,
      current.structureMode
    );
  } else {
    lastPhysicsMetrics = null;
  }

  // 应用几何
  applyGeometry(res.positions, res.normals, res.indices, res.vertCount, res.triCount, res.colors ?? null);
  if (nlRebuildPending) { nlAppend('助手：几何重建完成 ✓'); nlRebuildPending = false; }
  runPendingNLExport();

  // 缓存结果：Worker 已 transfer 独占，直接存引用（不再 new 拷一份）。
  // applyGeometry 对恒等映射零拷贝挂 BufferAttribute；非恒等映射先 slice 再 warp，
  // 不会原地改规范几何。导出/测量路径只读 position/normal/index。
  const cKey = cacheKey(current, res.resolution) + meshContTag();
  geoCacheSet(cKey, {
    positions: res.positions!,
    normals: res.normals!,
    indices: res.indices!,
    vertCount: res.vertCount,
    faceCount: res.triCount,
    porosityEstimate: res.porosityEstimate,
    meshSolidFraction: res.meshSolidFraction ?? null,
    isoUsed: res.isoUsed,
    surfaceArea: res.surfaceArea,
    envelopeVolume: res.envelopeVolume,
  });

  // 同步公式、提示栏
  const st = current;
  updateFormulaDisplay(st.type, st.weights, res.isoUsed ?? 0);
  updateTips(st.type, st.porosity, st.thickness, res.porosityEstimate ?? null);
}

function onWorkerError(err: string): void {
  // A protocol/runtime error invalidates the active frame. Even if a broken
  // worker emits a late result with the same id, it must not overwrite the
  // last known-good geometry or resolve a newer asynchronous build.
  activeBuild = null;
  levelsetOverrideStateKey = null;
  buildGeneration++;
  gpuSeq++;
  console.error('[Main] Worker error:', err);
  // 红队 V-2：静默失败通道——公式 NaN/退化权重/超容量等构建错误必须让用户看见
  flashToast(`构建失败：${err}`);
  // 究极对抗审查：toast 仅 1.5s——经分享链接恢复坏公式等场景下，用户面对的是
  // 永久空白画布且无任何解释。错误持久化到空态文案（下次成功重建由 showEmpty(false) 隐藏，
  // 再度 showEmpty(true) 时恢复默认引导文案）。
  showEmpty(true, `构建失败：${err}——请调整参数或曲面后重试`);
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
    baseGeo = null;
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
      flashToast('分享链接已复制到剪贴板');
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
      btnImp.addEventListener('click', () => fileImp.click());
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
  document.getElementById('sweep-cancel')?.addEventListener('click', () => { sweepAbort = true; });

  // 对比视图
  document.getElementById('btn-compare')?.addEventListener('click', toggleCompare);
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
      if (baseGeo) bboxAnnotation.update(baseGeo, effWidthMm(getState()));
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
        caliperTool = new CaliperTool(ctx.renderer, ctx.camera, ctx.scene, meshFill, getState().cellSize);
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
  // 非欧映射几何约束守卫（提示不阻断——manifold-mapping.ts 注释口径：圆柱需 R>域半宽，
  // 环面需 R₂=R×0.4>域半宽 且 R>R₂+域半宽；域半宽=π×单元尺寸。此前仅 field-note 文档
  // 披露无运行时提示，2026-09-20 走查登记后补齐）
  const warnManifoldRadius = () => {
    const st = getState();
    if (st.manifold.kind === 'identity') return;
    const half = Math.PI * st.cellSize;
    const R = st.manifold.radius;
    if (st.manifold.kind === 'cylinder' && R <= half) {
      flashToast(`非欧映射：圆柱 R=${R.toFixed(1)} ≤ 域半宽 ${half.toFixed(1)}（π×单元尺寸），弯曲可能自交——建议增大 R 或降低单元尺寸`);
    } else if (st.manifold.kind === 'torus') {
      const R2 = R * 0.4;
      if (R2 <= half || R <= R2 + half) {
        flashToast(`非欧映射：环面双半径约束不满足（需 R×0.4>${half.toFixed(1)} 且 R>R×0.4+${half.toFixed(1)}），弯曲可能自交`);
      }
    }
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
  if (mr) { mr.value = String(s.manifold.radius); const mv = document.getElementById('manifold-radius-value'); if (mv) mv.textContent = s.manifold.radius.toFixed(1); }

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

// ── 参数扫描 ─────────────────────────────────────────────
/** 参数扫描：自动生成一系列孔隙率的截图 */
let sweepAbort = false;

async function runSweep(): Promise<void> {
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
      syncUI(getState());
      if (rebuildTimer) clearTimeout(rebuildTimer);
      const outcome = rebuild(false, true);
      if (!outcome.fromCache) {
        if (!outcome.completion) throw new Error('扫描构建请求未创建');
        await outcome.completion;
      }

      const frameState = getState();

      // 延迟一帧确保渲染完成
      await new Promise(r => setTimeout(r, 200));

      // 截取 canvas
      ctx.composer.render();
      const canvas = ctx.renderer.domElement;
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
  syncUI(getState());
  scheduleRebuild(false, true);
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
async function ensureExportGradeGeometry(s: AppState, overrideR?: number): Promise<boolean> {
  if (!baseGeo || !baseGeo.index) {
    flashToast('请先生成有效曲面再导出');
    return false;
  }
  // 拖动滑块后 0~350ms 内 HD 升级尚未完成，此时导出会拿到 preview(R=28) 网格——
  // 同步在主线程重建高清（一次性几百 ms），保证导出物与屏幕最终形态一致
  const hdR = overrideR ?? hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize);
  const levelsetOverrideValid = levelsetOverrideStateKey === geometryStateKey(s);
  const pendingRebuild = rebuildTimer !== null || hdUpgradeTimer !== null || activeBuild !== null;
  const expectedHdKey = buildRequestKey(s, hdR);
  // Resolution alone is insufficient: a freshly changed type/porosity can
  // still have an older geometry at the same resolution.  A valid level-set
  // override is the one intentional exception (it is a user-applied result).
  if (!levelsetOverrideValid && (lastBuildResolution < hdR
    || lastAppliedGeometryKey !== expectedHdKey
    || pendingRebuild)) {
    // 导出路径会在当前调用栈内直接完成高清构建。使尚未完成的 Worker
    // 或 WebGPU 预计算失效，避免它们在本次导出后以旧分辨率覆盖屏幕。
    if (rebuildTimer) {
      clearTimeout(rebuildTimer);
      rebuildTimer = null;
    }
    if (hdUpgradeTimer) {
      clearTimeout(hdUpgradeTimer);
      hdUpgradeTimer = null;
    }
    // B+ 专项：导出所需 SDF 档未缓存时异步预热（流式进度经 meshcont-status 展示），
    // 就绪后继续同步导出链——此前该路径主线程同步算 SDF 是导出冻结源
    if (meshCont && !meshCont.sdfCache.has(hdR + 1)) {
      try { await meshSdfEnsure(hdR); } catch (e) {
        flashToast('失败：' + (e instanceof Error ? e.message : String(e)));
        return false;
      }
    }
    bridge.invalidate();
    activeBuild = null;
    buildGeneration++;
    gpuSeq++;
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
        ...(meshCont ? meshContParams(hdR) : {}), // 红队 A C-3：导出重建路径漏注入——竞态下屏幕 torus 保形、导出 cube 裁剪
        coloring: effectiveColoring(s),
        stress: s.stress,
        hierarchical: s.hierarchical,
        neural: s.neural,
      });
    } catch (err) {
      onWorkerError(err instanceof Error ? err.message : String(err));
      return false;
    }
    if (res.type !== 'result' || !res.positions || !res.normals || !res.indices
      || !Number.isFinite(res.vertCount) || res.vertCount <= 0
      || !Number.isFinite(res.triCount) || res.triCount <= 0) {
      onWorkerError(res.error || '高清构建结果为空网格');
      return false;
    }

    // Keep metadata in lockstep with the geometry. applyGeometry() refreshes
    // the statistics panel synchronously, so these assignments must precede it.
    lastBuildResolution = hdR;
    lastIsoUsed = res.isoUsed ?? lastIsoUsed;
    lastAppliedGeometryKey = expectedHdKey;
    if (expTrio.targetPorosity === undefined && !s.isoGrad.enabled && res.isoUsed != null && Number.isFinite(res.isoUsed)) {
      lastExactIso = { iso: res.isoUsed, stateSig: geometryStateKey(s) };
    }
    levelsetOverrideStateKey = null;
    lastPorosityEstimate = res.porosityEstimate;
    lastMeshSolidFraction = res.meshSolidFraction ?? null;
    // 红队 V-3a：混叠公式的非流形边占比过高时给出采样定理警示。
    {
      const nmRatio = res.nmEdgeCount != null && res.triCount > 0 ? res.nmEdgeCount / (res.triCount * 3) : 0;
      if (nmRatio > 0.02 && !nmWarned) {
        nmWarned = true;
        flashToast('提示：公式变化太快，超出网格采样能力，导出质量会下降。建议降低公式里的频率（如 x*40 改成 x*20），或提高分辨率');
      } else if (nmRatio <= 0.02) {
        nmWarned = false;
      }
    }
    if (res.surfaceArea != null && res.envelopeVolume != null) {
      lastPhysicsMetrics = computePhysicsMetrics(
        s.type, res.porosityEstimate, res.surfaceArea, res.envelopeVolume,
        s.material, s.structureMode,
      );
    } else {
      lastPhysicsMetrics = null;
    }
    applyGeometry(res.positions, res.normals, res.indices, res.vertCount, res.triCount, res.colors ?? null);
    if (s.slice < 100) schedulePercolation(80);
    scheduleMicroPhysics(250);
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
      isoUsed: res.isoUsed,
      surfaceArea: res.surfaceArea,
      envelopeVolume: res.envelopeVolume,
    });
    requestRender();
  }
  return true;
}

// ── 论文配图模式 ─────────────────────────────────────────────
async function enterFigureMode(): Promise<void> {
  // 红队 A F4 防重入：await 间隙（SDF 预热可达数秒）二次点击会并发两份下载且 saved 捕获错误相机
  const figBtn = document.getElementById('btn-figure') as HTMLButtonElement | null;
  if (figBtn?.disabled) return;
  if (figBtn) figBtn.disabled = true;
  const s = getState();
  // 配图先确保导出级 HD 几何（与导出中心共享锁）：截屏走渲染结果，
  // 拖动后 preview 窗口期内进入配图曾产出低清配图与 sidecar
  if (!(await ensureExportGradeGeometry(s))) { if (figBtn) figBtn.disabled = false; return; }
  const saved = {
    autoRotate: ctx.controls.autoRotate,
    camPos: ctx.camera.position.clone(),
    target: ctx.controls.target.clone(),
    fov: ctx.camera.fov,
    pixelRatio: ctx.renderer.getPixelRatio(),
    cssW: ctx.renderer.domElement.clientWidth,
    cssH: ctx.renderer.domElement.clientHeight,
  };
  // 论文配图 2x 提分（对齐单文件版）：半屏窗口下普通 DPR 导出的 PNG 达不到期刊 300dpi 要求
  ctx.renderer.setPixelRatio(Math.min(saved.pixelRatio * 2, 3));
  ctx.renderer.setSize(saved.cssW, saved.cssH, false);
  ctx.composer.setSize(saved.cssW, saved.cssH);

  // 隐藏 UI
  document.body.classList.add('figure-mode');
  ctx.controls.autoRotate = false;
  ctx.camera.position.set(0.3, 4.5, 0.3);
  ctx.controls.target.set(0, 0, 0);
  ctx.camera.fov = 32;
  ctx.camera.updateProjectionMatrix();
  ctx.controls.update();

  // 显示水印
  const wm = document.getElementById('figure-watermark');
  if (wm) {
    wm.innerHTML = `TPMS Explorer · <b>${s.type}</b> · target ${s.porosity}% · ${s.structureMode}`;
    wm.classList.add('show');
  }

  setTimeout(async () => {
    ctx.composer.render();
    // 导出 PNG
    const a = document.createElement('a');
    a.href = ctx.renderer.domElement.toDataURL('image/png');
    a.download = `tpms-figure-${s.type}-p${s.porosity}-c${s.cellSize}-${Date.now()}.png`;
    a.click();

    // 导出 JSON sidecar
    const pos = baseGeo?.attributes.position?.array as Float32Array | undefined;
    const meshHash = pos ? hashArray(pos) : 'nogeo';
    const expFig = await loadExport();
    const json = expFig.generateJSONSidecar(s, lastPhysicsMetrics, meshHash, { resolution: lastBuildResolution, isoUsed: lastIsoUsed }, buildShareURL());
    downloadBlob(new Blob([json], { type: 'application/json' }), `tpms-figure-${s.type}-p${s.porosity}-${Date.now()}.json`);

    // 恢复
    setTimeout(() => {
      document.body.classList.remove('figure-mode');
      wm?.classList.remove('show');
      ctx.controls.autoRotate = saved.autoRotate;
      ctx.camera.position.copy(saved.camPos);
      ctx.controls.target.copy(saved.target);
      ctx.camera.fov = saved.fov;
      ctx.camera.updateProjectionMatrix();
      ctx.controls.update();
      ctx.renderer.setPixelRatio(saved.pixelRatio);
      ctx.renderer.setSize(saved.cssW, saved.cssH, false);
      ctx.composer.setSize(saved.cssW, saved.cssH);
      if (figBtn) figBtn.disabled = false;
    }, 300);
  }, 400);
}

// ── 导出中心 ─────────────────────────────────────────────
/** 导出侧孔隙率口径与主重建 exact 路径对齐（INP/RVE 体素 vs STL 网格同参数一致） */
function resolveBuildTrio(s: AppState): { iso: number; targetPorosity: number | undefined; isoGrad: import('./core/iso-grad').IsoGradSpec | undefined } {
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
function voxelUnsupportedReasons(s: AppState): string[] {
  const r: string[] = [];
  if (meshCont) r.push('外部 STL 容器');
  if (s.hybrid.enabled) r.push('多相混合');
  if (s.isoGrad.enabled) r.push('渐变等值场');
  if (s.endplateMm > 0) r.push('加载端板');
  if (s.structureMode === 'gradient_shell') r.push('梯度双壳');
  if (s.hierarchical.enabled) r.push('多级分形');
  if (s.neural.enabled) r.push('隐式神经场');
  if (s.manifold.kind !== 'identity') r.push('非欧映射');
  return r;
}
function resolveExportPorosity(s: AppState): { iso: number; targetPorosity: number | undefined } {
  const exactCapable =
    s.structureMode === 'solid_network'
    && !s.isoGrad.enabled
    && !s.hybrid.enabled
    && !s.neural.enabled
    && !s.hierarchical.enabled
    && (s.stress?.preset === undefined || s.stress.preset === 'none')
    && s.type !== 'custom'
    && !meshCont;
  if (exactCapable) {
    // 优先复用同状态最后一次 exact 完成 iso（含割线）——与屏幕一致
    const sig = geometryStateKey(s);
    if (lastExactIso && lastExactIso.stateSig === sig) {
      return { iso: lastExactIso.iso, targetPorosity: undefined };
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
function buildDesignFile(s: AppState): Record<string, unknown> {
  return {
    format: 'tpms-design/1.0',
    platform: 'TPMS Explorer v1.3.0',
    savedAt: new Date().toISOString(),
    shareUrl: buildShareURL(),
    formula: s.customFormula,
    state: s,
    notCaptured: [
      ...(meshCont ? ['customContainerStl：自定义容器 STL 原文件不在设计文件内——导入后需重新上传容器'] : []),
      'radialGradPanel / regionPanel：径向梯度与分区面板属一次性管线设计，参数不进入 AppState/本文件（其导出走面板自身 STL 出口）',
    ],
    importHint: '工程版工具栏「导入设计」按钮选择本文件；或直接打开 shareUrl',
  };
}

/** 统一导出分发：根据格式调用对应导出器 */
async function handleExport(fmt: string | null): Promise<void> {
  if (!fmt) return;
  await handleExportInner(fmt);
}

async function handleExportInner(fmt: string): Promise<{ ok: boolean; verifyFail?: boolean; filename?: string; summary: string }> {
  const s = getState();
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
      const msg = `已阻止导出：网格未通过水密审计（开放边=${a7.openEdges} 非流形边=${a7.nonManifoldEdges} 退化面=${a7.degenTris}）——该设计在导出分辨率档（含 ${EXPORT_ESCALATE_PER_PERIOD} 格/周期升档重试，≤${RES_CAP_HD}）网格表示不可靠；与 CLI 同口径拒产。可换族/降单元密度，或经 CLI mesh --resolution 96+ 导出；自定义公式可降低频率`;
      // 拦截三段式卡片（批次二 · Gemini §2 设计落地）：原因绯红→推荐琥珀→行动段；持久可行动（toast TTL 1.5s 对长拦截消息不可靠）
      // 推荐文案由 export-gate-matrix.json 实测矩阵与 RES_CAP_HD 程序化派生（队列第 4 项收口）；
      // k6_tolerance_table 与 UI 周期域 1-5 不相交（滑块/NL 钳制/schema 均 ≤5）不入运行时——2026-11-21 重估定案
      const recs = buildExportBlockRecommendations({
        type: s.type,
        cellSize: s.cellSize,
        labelOf: (t) => LABEL[t] ?? t,
      });
      const canStep = s.cellSize > 1;
      showBlockCard({
        title: '导出已拦截',
        reason: `网格未通过水密审计——该设计在导出分辨率档（含 ${EXPORT_ESCALATE_PER_PERIOD} 格/周期升档重试，≤${RES_CAP_HD}）网格表示不可靠；与 CLI 同口径拒产`,
        metrics: [['开放边', String(a7.openEdges)], ['非流形边', String(a7.nonManifoldEdges)], ['退化面', String(a7.degenTris)]],
        recommendations: recs,
        actions: [{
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
              await awaitNextRebuild(90_000);
              await handleExport(fmt);
            })();
          },
        }],
      });
      return { ok: false, verifyFail: true, summary: msg };
    }
  }
  const exp = await loadExport();
  const gcodeMod = await loadGcode();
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
          isoUsed: lastIsoUsed,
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
        downloadText(exp.generateBibTeX(s, lastPhysicsMetrics, meshHash, buildShareURL()), exportedFile, 'text/plain');
        break;
      }
      case 'json': {
        const pos = baseGeo?.attributes.position?.array as Float32Array | undefined;
        const meshHash = pos ? hashArray(pos) : 'nogeo';
        exportedFile = `${base}.json`;
        downloadText(exp.generateJSONSidecar(s, lastPhysicsMetrics, meshHash, { resolution: lastBuildResolution, isoUsed: lastIsoUsed }, buildShareURL()), exportedFile, 'application/json');
        break;
      }
      case 'design': {
        exportedFile = `tpms-design-${s.type}-p${s.porosity}.json`;
        downloadText(JSON.stringify(buildDesignFile(s), null, 2), exportedFile, 'application/json');
        break;
      }
      case 'pkg': {
        // 【交付包 v1.0】（2026-10-24 审查"完整交付包"方向首档）：一份 ZIP = 完整设计
        // （design.json，可经「导入设计」恢复=换电脑可复现）+ 水密 STL（needGeo 门+升档
        // 已过）+ manifest 哈希链（尺寸契约/水密审计实测值/模型口径/逐文件 sha256 前 16
        // ——每个结果追到输入与版本）。文件名带时间戳：同名导出不混淆另一设计。
        const designText = JSON.stringify(buildDesignFile(s), null, 2);
        const pkgPos = baseGeo!.attributes.position.array as Float32Array;
        const pkgIdx = baseGeo!.index!.array as Uint32Array;
        const pkgNrm = baseGeo!.attributes.normal?.array as Float32Array | undefined;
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
        const [shaDesign, shaStl] = await Promise.all([sha16(designBytes), sha16(stlBytes)]);
        const aPkg = auditMeshIndices(pkgPos, pkgIdx);
        const manifest = {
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
                ? `UI 显式总宽：总宽=${effWidthMm(s)} mm，单胞=总宽÷周期=${(effWidthMm(s) / s.cellSize).toFixed(3)} mm（Pareto/逆设计采用自动写入）`
                : 'UI「1 周期=1mm」：总宽=周期数 mm，单胞恒 1mm（派生=总宽÷周期）；「结构参数→试样总宽」可设任意总宽',
          },
          meshAudit: { openEdges: aPkg.openEdges, nonManifoldEdges: aPkg.nonManifoldEdges, degenTris: aPkg.degenTris, note: '交付门=与 CLI 同口径，任一非零不交付（此包已通过）' },
          modelProvenance: {
            type: s.type, structureMode: s.structureMode, containerShape: s.containerShape,
            material: s.material, resolution: lastBuildResolution, isoUsed: lastIsoUsed,
            exactSolver: lastBuildUsedExact, meshHash: hashArray(pkgPos),
            metrics: lastPhysicsMetrics ? {
              svRatio: lastPhysicsMetrics.svRatio, gibsonAshbyE: lastPhysicsMetrics.gibsonAshbyE,
              C1: lastPhysicsMetrics.C1, permeability_mm2: lastPhysicsMetrics.permeability,
            } : null,
            note: 'metrics=Gibson-Ashby 网格标定口径（gibson-ashby.ts）；inverse-design 文献带口径不同源（差~27%，2026-10-02 勘正在案）',
          },
          files: [
            { name: 'design.json', bytes: designBytes.byteLength, sha256_16: shaDesign },
            { name: `${base}.stl`, bytes: stlBytes.byteLength, sha256_16: shaStl },
          ],
          importHint: 'design.json 经工程版工具栏「导入设计」恢复（或打开其中 shareUrl）',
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
    taskFlow.exportSig = geometryStateKey(s);
    refreshTaskFlow();
    return { ok: true, filename: exportedFile, summary: `已导出 ${exportedFile}（${fmt.toUpperCase()}）` };
  } catch (err) {
    const msg = '导出失败：' + (err instanceof Error ? err.message : String(err));
    flashToast(msg);
    return { ok: false, summary: msg };
  }
}

// buildVtiField → export/vti-field.ts；hashArray → utils/hash-array.ts
