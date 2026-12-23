/**
 * build-orchestrator.ts — 重建编排（P5 受控抽出）
 * 原 main.ts 的 BuildBinding / buildSettled / gpuConfigOf / dispatchFullBuild / 重建调度 / dispatchSecant / Worker 回调
 * 行块搬运。共享可变状态仍留在 main.ts，经 BuildState 访问器注入（这里读写的与 main.ts 其余引用点是同一份）；
 * main.ts 内部函数经 BuildOrchestratorDeps 注入，其余直接 import。行为与原位一致——纯搬迁。
 */
import type { AppState, AppliedFrame, BuildParams, CorrectionRecord, FrameGeometry, FrameTier, IsoSource, PhysicsMetrics, WorkerResponse } from '../types';
import { getState, pushHistory } from '../state';
import { WorkerRequestSupersededError, type WorkerBridge } from '../worker/worker-bridge';
import { buildRequestKey, effMm, effectiveColoring, geometryStateKey, meshContTag } from '../core/state-helpers';
import { hdResolution, l2Resolution } from '../core/units';
import { resolveTierIso } from './export-controller';
import { geoCache, geoCacheSet, geoCacheTouch, cacheKey, cachedFrameValid, frameTierRank, type GeoCacheEntry } from '../geometry/geo-cache';
import { computePhysicsMetrics } from '../physics/gibson-ashby';
import { correctionFeedback, secantStepIso, secantWins, type SecantFix } from '../core/porosity-solver';
import { evaluateFieldGPU, type GpuFieldConfig } from '../geometry/webgpu-evaluator';
import { flashToast } from '../ui/toast';
import { updateFormulaDisplay, updateTips } from '../ui-helpers';
import { setProjectDirty } from '../platform/runtime-adapter';
import { isNlRebuildPending, nlAppend, setNlRebuildPending, runPendingNLExport } from './agent-controller';
import { refreshTaskFlow } from './sidebar-controller';

/** 外部容器上下文里编排模块用到的部分（结构类型：main.ts 的完整类型可直接赋值） */
export interface MeshContainerLike { sdfCache: Map<number, Float32Array> }

/** main.ts 持有的可变构建状态（访问器保活） */
export interface BuildState {
  gpuSeq: number;
  buildGeneration: number;
  gpuUsable: boolean | null;
  activeBuild: ({ id: number; requestKey: string; generation: number } & BuildBinding) | null;
  appliedFrame: AppliedFrame | null;
  lastAppliedGeometryKey: string | null;
  rebuildTimer: ReturnType<typeof setTimeout> | null;
  hdUpgradeTimer: ReturnType<typeof setTimeout> | null;
  readonly isFirstBuild: boolean;
  readonly appBootComplete: boolean;
  levelsetOverrideStateKey: string | null;
  lastPorosityEstimate: number;
  lastMeshSolidFraction: number | null;
  lastIsoUsed: number;
  lastBuildResolution: number;
  lastPhysicsMetrics: PhysicsMetrics | null;
  nmWarned: boolean;
  oneShotPreview: 'radial-grad' | 'region' | null;
  readonly meshCont: MeshContainerLike | null;
  readonly bridge: WorkerBridge;
}

export interface BuildOrchestratorDeps {
  state: BuildState;
  meshSdfFor(R: number): Float32Array | null;
  meshContParams(R: number): { containerMeshSdf?: Float32Array; containerBlend?: number; containerVolumePhys?: number; containerMmPerPhys?: number };
  currentMmPerWc(s: Readonly<AppState>): number;
  applyGeometry(positions: Float32Array, normals: Float32Array, indices: Uint32Array, vertCount: number, faceCount: number, colors?: Float32Array | null): void;
  schedulePercolation(delayMs: number): void;
  scheduleMicroPhysics(delayMs: number): void;
  publishFrameStatus(): void;
  refreshSimBench(): void;
  showEmpty(show: boolean, message?: string): void;
  scheduleHierarchicalStats(): void;
  setGpuStatusText(text: string): void;
}

/**
 * 【2026-12-20 第三轮 T2】请求绑定：派发时冻结，结果返回时逐字段核对。
 * 同一请求的设计标识 / 生成序号 / 实际 R / iso 来源 / 尝试次数把输入与返回绑在一起——
 * 改参、换容器、撤销重做、导入、导出抢占后到达的旧响应一律作废。
 */
export interface BuildBinding {
  /** 设计标识（geometryStateKey：含容器内容指纹与尺度，不含分辨率与着色） */
  designSig: string;
  /** 实际构建分辨率 */
  resolution: number;
  /** 请求 iso（exact 路径回报的 isoUsed 必须落在该值上） */
  iso: number;
  tier: FrameTier;
  isoSource: IsoSource;
  /** 精确校正尝试次数：0 = 首次（解析 iso*），1 = 同 R 一步割线；不再增加（不得无限重试） */
  attempt: number;
  /** 校正参数：仅 exact 首次请求携带（斜率 / 钳制域来自求根器，与 CLI 同源） */
  fix?: SecantFix;
  /** 校正请求携带：基准候选的登记 / 反馈量 / 完整结果，供“保留更好候选”比较与回退 */
  base?: { feedback: number; res: WorkerResponse; rec: AppliedFrame };
  /** 派发时的完整构建参数（校正请求仅替换 iso 后原样重发） */
  params: BuildParams;
}

export interface RebuildOutcome {
  /** true = 缓存命中并已同步应用（不发 worker 请求） */
  fromCache: boolean;
  /** waitForResult=true 时，构建结果/错误/淘汰/超时均由此 Promise 结束 */
  completion?: Promise<WorkerResponse>;
}


/** 由 main.ts 调用一次：注入状态访问器与内部函数，返回编排 API（main.ts 侧再以同名函数声明转发，保持提升语义）。 */
export function createBuildOrchestrator(d: BuildOrchestratorDeps) {
  const S = d.state;
  const {
    meshSdfFor, meshContParams, currentMmPerWc, applyGeometry, schedulePercolation, scheduleMicroPhysics,
    publishFrameStatus, refreshSimBench, showEmpty, scheduleHierarchicalStats, setGpuStatusText,
  } = d;

/** 调度终态：无待执行的防抖 / 升档定时器、无在飞请求 */
function buildSettled(): boolean {
  return S.rebuildTimer === null && S.hdUpgradeTimer === null && S.activeBuild === null;
}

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

const SWEEP_BUILD_TIMEOUT_MS = 60_000;

/**
 * 完整重建派发（rebuild 非 preview 路径与 HD 升级共用）：GPU 可用则预计算场后入队。
 * `waitForResult` 仅供需要严格请求生命周期的调用方（当前为参数扫描）使用；
 * 普通交互仍保持 fire-and-forget，避免把 UI 事件链改成 Promise。
 */
function dispatchFullBuild(
  params: BuildParams,
  stateKey: string,
  binding: Pick<BuildBinding, 'tier' | 'isoSource' | 'attempt' | 'fix' | 'base'>,
  waitForResult = false,
): Promise<WorkerResponse> | undefined {
  const s = getState();
  const generation = ++S.buildGeneration;
  const seq = ++S.gpuSeq;
  // 先使旧 Worker id 失效，再进行可能耗时的 GPU 预计算；这样旧响应
  // 不能在新请求尚未 postMessage 的窗口内唤醒参数扫描。
  S.bridge.invalidate();
  S.activeBuild = null;
  S.levelsetOverrideStateKey = null;
  const isCurrent = (): boolean =>
    generation === S.buildGeneration && seq === S.gpuSeq
      && buildRequestKey(getState(), params.resolution) === stateKey;
  // 请求绑定在此冻结：设计标识与实际 R 随请求登记，结果返回时逐字段核对
  const bound = (): BuildBinding => ({ ...binding, designSig: geometryStateKey(s), resolution: params.resolution, iso: params.iso, params });
  const submit = (buildParams: BuildParams): Promise<WorkerResponse> | undefined => {
    if (!isCurrent()) throw new WorkerRequestSupersededError();
    if (waitForResult) {
      const completion = S.bridge.buildAndWait(buildParams, SWEEP_BUILD_TIMEOUT_MS);
      S.activeBuild = { id: S.bridge.latestRequestId, requestKey: stateKey, generation, ...bound() };
      return completion;
    }
    const id = S.bridge.build(buildParams);
    S.activeBuild = { id, requestKey: stateKey, generation, ...bound() };
    publishFrameStatus();
    return undefined;
  };
  // 神经场走 SIREN 前向（WebGPU 指令 IR 不感知）——enabled 时强制 CPU 管线
  if (!s.gpuAccelerate || S.gpuUsable === false || params.resolution < 48 || params.neural?.enabled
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
        S.gpuUsable = false;
        setGpuStatusText('WebGPU 不可用 · CPU 管线回退');
      } else {
        S.gpuUsable = true;
        setGpuStatusText(`WebGPU V 场 ${res.gpuMs.toFixed(1)} ms · ${params.resolution}³`);
        gpuParams = { ...params, gpuVField: res.v };
      }
    } catch (err) {
      if (err instanceof WorkerRequestSupersededError) throw err;
      if (!isCurrent()) throw new WorkerRequestSupersededError();
      S.gpuUsable = false;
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

// ── 重建调度 ─────────────────────────────────────────────
/** 重建；默认保持原有 fire-and-forget 行为，参数扫描可请求可等待结果。 */
/** 同设计画面上已有更高档帧时，低档结果不得覆盖（新设计的首帧不受限） */
function lowerTierBlocked(s: Readonly<AppState>, tier: FrameTier): boolean {
  return S.appliedFrame !== null
    && S.appliedFrame.designSig === geometryStateKey(s)
    && frameTierRank(tier) < frameTierRank(S.appliedFrame.tier);
}

/** 取缓存里与当前请求版本一致的帧（实际 R / iso / mm 尺度逐项核对）；过期即删除，不改 LRU 序 */
function validCachedFrame(s: Readonly<AppState>, R: number): GeoCacheEntry | undefined {
  const key = cacheKey(s, R) + meshContTag();
  const e = geoCache.get(key);
  if (!e) return undefined;
  if (!cachedFrameValid(e, R, currentMmPerWc(s))) {
    geoCache.delete(key);
    return undefined;
  }
  return e;
}

/** 缓存条目 → 画面帧登记 */
function frameFromEntry(s: Readonly<AppState>, e: GeoCacheEntry): AppliedFrame {
  return {
    designSig: geometryStateKey(s), requestKey: buildRequestKey(s, e.resolution), resolution: e.resolution,
    tier: e.tier, iso: e.isoUsed, isoSource: e.isoSource, correction: e.correction ?? null, meshClosed: e.meshClosed ?? null,
    porosityEstimate: e.porosityEstimate, meshSolidFraction: e.meshSolidFraction, vertCount: e.vertCount, triCount: e.faceCount,
    mmPerWc: e.mmPerWc, surfaceArea: e.surfaceArea ?? null, envelopeVolume: e.envelopeVolume ?? null, nmEdgeCount: null,
  };
}

/**
 * 【2026-12-20 第三轮 T3】把一帧落到画面：读数状态、来源登记、统计面板、状态区一次写齐。
 * Worker 结果 / 缓存恢复 / 水平集 / 导出级同步重建共用——界面读数与导出快照都读 appliedFrame 这一份登记，
 * 不再由各路径分别改写散落的全局变量。
 */
function presentFrame(rec: AppliedFrame, geo: FrameGeometry, opts: { microPhysics?: boolean } = {}): void {
  const s = getState();
  S.lastPorosityEstimate = rec.porosityEstimate;
  S.lastMeshSolidFraction = rec.meshSolidFraction;
  S.lastIsoUsed = rec.iso;
  S.lastBuildResolution = rec.resolution;
  if (rec.surfaceArea != null && rec.envelopeVolume != null) {
    S.lastPhysicsMetrics = computePhysicsMetrics(
      s.type,
      rec.porosityEstimate,
      rec.surfaceArea,
      rec.envelopeVolume,
      s.material,
      s.structureMode,
    );
  } else {
    S.lastPhysicsMetrics = null;
  }
  S.lastAppliedGeometryKey = rec.requestKey;
  S.levelsetOverrideStateKey = null;
  S.appliedFrame = rec;
  // 红队 V-3a：混叠公式（如 sin(x*40)…）的非流形边占比可达 7%——采样定理警示
  if (rec.nmEdgeCount != null && rec.triCount > 0) {
    const nmRatio = rec.nmEdgeCount / (rec.triCount * 3);
    if (nmRatio > 0.02 && !S.nmWarned) {
      S.nmWarned = true;
      flashToast('提示：公式变化太快，超出网格采样能力，导出质量会下降。建议降低公式里的频率（如 x*40 改成 x*20），或提高分辨率');
    } else if (nmRatio <= 0.02) {
      S.nmWarned = false;
    }
  }
  applyGeometry(geo.positions, geo.normals, geo.indices, rec.vertCount, rec.triCount, geo.colors ?? null);
  if (s.slice < 100) schedulePercolation(80);   // 重建完成后刷新连通性预检
  if (opts.microPhysics !== false) scheduleMicroPhysics(250);   // 三向迂曲度 + 各向异性刚度（重建后自动刷新）
  updateFormulaDisplay(s.type, s.weights, rec.iso);
  updateTips(s.type, s.porosity, s.thickness, rec.porosityEstimate);
  publishFrameStatus();
}

/** 缓存定案帧：只存不再有待派发校正的帧（条目自带实际 R / 档位 / iso 来源 / 校正状态 / 闭合性 / 尺度） */
function cacheFrame(rec: AppliedFrame, geo: FrameGeometry): void {
  const s = getState();
  geoCacheSet(cacheKey(s, rec.resolution) + meshContTag(), {
    positions: geo.positions,
    normals: geo.normals,
    indices: geo.indices,
    vertCount: rec.vertCount,
    faceCount: rec.triCount,
    porosityEstimate: rec.porosityEstimate,
    meshSolidFraction: rec.meshSolidFraction,
    meshClosed: rec.meshClosed ?? undefined,
    isoUsed: rec.iso,
    surfaceArea: rec.surfaceArea ?? undefined,
    envelopeVolume: rec.envelopeVolume ?? undefined,
    mmPerWc: rec.mmPerWc ?? currentMmPerWc(s),
    resolution: rec.resolution,
    tier: rec.tier,
    isoSource: rec.isoSource,
    correction: rec.correction,
  });
}

/** 恢复缓存里该档的定案帧到画面（导出路径用）：命中返回 true 并落屏 */
function restoreCachedFrameAt(s: Readonly<AppState>, R: number): boolean {
  const e = validCachedFrame(s, R);
  if (!e) return false;
  // 缓存命中：使在飞的 Worker / GPU 请求失效，其迟到结果不得覆盖恢复的帧
  S.bridge.invalidate();
  S.activeBuild = null;
  S.buildGeneration++;
  S.gpuSeq++;
  geoCacheTouch(cacheKey(s, R) + meshContTag());
  presentFrame(frameFromEntry(s, e), e);
  return true;
}

/**
 * 构建请求参数 + 请求绑定（预览 / 主重建 L2 / 首屏与升档 HD 共用同一套规则）。
 * A2 exact 求解器（与 CLI 默认同源）：完整重建且 exact 适用（纯 solid_network + 无修饰 + 无外部容器）时
 * 用解析 iso* 并登记待校正参数（斜率 / 钳制域来自求根器）；其余走 resolveBuildTrio（渐变 / 体素二分 /
 * 混合 / 外部容器……），isoSource = 'none'，不进入割线校正——梯度、混合、外部容器不得误走精确分支。
 */
function buildRequestFor(
  s: Readonly<AppState>,
  R: number,
  tier: FrameTier,
  preview: boolean,
): { params: BuildParams; bind: Pick<BuildBinding, 'tier' | 'isoSource' | 'attempt' | 'fix'> } {
  // iso 口径单源（resolveTierIso）：与主线程同步导出路径同一规则
  const trio = resolveTierIso(s, !!S.meshCont, !preview);
  const bind: Pick<BuildBinding, 'tier' | 'isoSource' | 'attempt' | 'fix'> = { tier, isoSource: trio.isoSource, attempt: 0, fix: trio.fix };
  const params: BuildParams = {
    type: s.type,
    iso: trio.iso,
    periods: s.cellSize,
    resolution: R,
    targetPorosity: trio.targetPorosity as number,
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
    endplateMm: S.meshCont ? 0 : s.endplateMm,
    stress: s.stress,
    hierarchical: s.hierarchical,
    neural: s.neural,
    // C1 渐变等值场（批十一：spec 由 resolveBuildTrio 单源供给，与 HD/导出重建同口径）：
    // 开启时 targetPorosity 二分必须停用（surface-nets 互斥守卫），
    // iso 采用 baseIso 基准 + z 向三平台偏移（底 hard / 基准 0 / 顶 soft）。
    isoGrad: trio.isoGrad,
    ...(S.meshCont ? meshContParams(R) : {}),
  };
  return { params, bind };
}

/** 重建；默认保持原有 fire-and-forget 行为，参数扫描可请求可等待结果。 */
function rebuild(preview: boolean, waitForResult = false): RebuildOutcome {
  const s = getState();
  // 三级 LOD：preview 低分辨率 → 中等过渡 → 全高清
  const hdR = hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize);
  let R: number;
  let tier: FrameTier;
  // 【2026-12-20 第三轮 T2】该设计的高清定案帧已在缓存（版本逐项核对）：直接恢复，不再先落 L2 再升档
  const hdCached = preview ? undefined : validCachedFrame(s, hdR);
  if (preview) {
    R = 28;  // Level 1: 极低分辨率，拖动时丝滑跟手
    tier = 'preview';
  } else if (S.isFirstBuild) {
    R = hdR;  // Level 3: 首屏直接高清
    tier = 'hd';
  } else if (hdCached) {
    R = hdR;  // Level 3: 回访命中高清缓存
    tier = 'hd';
  } else if (S.appliedFrame?.designSig === geometryStateKey(s) && frameTierRank(S.appliedFrame.tier) >= frameTierRank('hd')) {
    // 【第三轮 T2】同设计画面上已是高清或更高档帧（校正被抢占后重入、缓存被淘汰、仅改材料 / 着色）：
    // 原档重建，不降回 L2
    R = hdR;
    tier = 'hd';
  } else {
    R = l2Resolution(s.type, s.structureMode, s.gradientDir, s.cellSize);  // Level 2: 中等分辨率
    tier = 'l2';
    // 【2026-10-03 升档单 job】l2 档大于已缓存最大档（升档态）时 l2 让位 HD：否则
    // rebuild(l2) 与 scheduleHdUpgrade(HD) 双 Worker 全量并行互拖（5120 三角实测
    // R69/R89 交错抢核）。HD 就绪后 l2 由降采样瞬时供给，不损失任何档位。
    if (S.meshCont) {
      let maxTier = 0;
      for (const k of S.meshCont.sdfCache.keys()) if (k > maxTier) maxTier = k;
      if (R + 1 > maxTier) {
        R = hdR;
        tier = 'hd';
      }
    }
  }

  // 缓存检查
  const cached = hdCached ?? validCachedFrame(s, R);
  if (cached) {
    // 同设计画面上已有更高档帧：不降档覆盖，也不打断在飞请求
    if (lowerTierBlocked(s, cached.tier)) { publishFrameStatus(); return { fromCache: true }; }
    // A cache hit can happen while an older GPU precompute/Worker request is
    // still in flight (for example when the user returns to a prior slider
    // value). Invalidate that request before applying the cached frame so its
    // late response cannot settle a sweep or leave `activeBuild` stale.
    S.bridge.invalidate();
    S.activeBuild = null;
    S.buildGeneration++;
    S.gpuSeq++;
    // 缓存命中：瞬间恢复（注意：此路径不派发 worker 结果——调用方若在等待结果需以此返回值区分）
    // 命中后移动到队尾，避免“LRU”退化成 FIFO。
    geoCacheTouch(cacheKey(s, cached.resolution) + meshContTag());
    presentFrame(frameFromEntry(s, cached), cached);
    if (isNlRebuildPending()) { nlAppend('助手：几何重建完成 ✓'); setNlRebuildPending(false); }
    runPendingNLExport();
    return { fromCache: true };
  }

  // B+ 专项：mesh 容器 SDF 该 R 档未就绪时，meshSdfFor 内部先尝试降采样（有更大缓存档
  // 即时供给）并触发异步预热——绝不主线程同步算 SDF（冻结源），也绝不无 SDF 降级 cube
  // 裁剪重建（红队 A C-3 竞态先例：屏幕保形/静默 cube 是 CRITICAL 形态）。
  // 【2026-10-03 修】降采样命中则本轮继续正常重建：原实现无条件 return 把降采样结果
  // 丢弃——升档拖动期间 preview/l2/HD 全部 no-op，屏幕定格旧帧直至全量就绪
  // （5120 三角实测 167s 零视觉反馈）。仅真无档（如上传中）才跳过，预热完成后重入。
  if (S.meshCont && !S.meshCont.sdfCache.has(R + 1)) {
    if (!meshSdfFor(R)) return { fromCache: false };
  }

  const { params, bind } = buildRequestFor(s, R, tier, preview);
  const completion = dispatchFullBuild(params, buildRequestKey(s, R), bind, waitForResult);
  if (s.hierarchical.enabled) scheduleHierarchicalStats();
  return { fromCache: false, completion };
}

function scheduleRebuild(preview: boolean, skipHistory = false): void {
  // Any normal rebuild request supersedes a manually applied level-set result.
  S.levelsetOverrideStateKey = null;
  // Desktop：设计参数变更即标记未保存（标题栏 *）；冷启动首次构建不标脏
  if (S.appBootComplete) void setProjectDirty(true);
  // B5：常规重建接管一次性 MT 预览时显式告知（不再静默冲掉）
  if (S.oneShotPreview) {
    flashToast(S.oneShotPreview === 'region' ? '已退出「双族分区 region」一次性预览：常规重建已接管视图' : '已退出「径向梯度 radial-grad」一次性预览：常规重建已接管视图');
    S.oneShotPreview = null;
  }
  // 仅完整重建时记录历史；undo/redo 恢复后的重建跳过（否则会把恢复态压栈、丢弃 redo 分支）
  if (!preview && !skipHistory) pushHistory();
  if (S.rebuildTimer) clearTimeout(S.rebuildTimer);
  S.rebuildTimer = setTimeout(() => {
    S.rebuildTimer = null;
    refreshTaskFlow(); // 设计变更后③④按指纹比对转 stale（幂等：指纹未变不翻转）
    { // 批二十：设计变更时若工作台卡展开则同步刷新命令（T6-P1：程序赋值 open 不触发 toggle）
      const sb = document.getElementById('sect-simbench') as HTMLDetailsElement | null;
      if (sb?.open) refreshSimBench();
    }
    rebuild(preview);
    publishFrameStatus();
  }, preview ? 16 : 150);
  // 【2026-12-20 第三轮 T2】完整重建一律收敛到高清终态：此前只有部分控件（孔隙率 / 周期数 / 总宽……）的
  // change 处理器另调 scheduleHdUpgrade，类型 / 预设 / 混合 / 撤销重做 / NL 改参等路径停在 L2——
  // 同一设计的界面终态随操作入口不同而不同。
  if (!preview) scheduleHdUpgrade();
  publishFrameStatus();
}

/** 松手后先渲染中等分辨率，再自动升级到全高清 */
function scheduleHdUpgrade(): void {
  if (S.hdUpgradeTimer) clearTimeout(S.hdUpgradeTimer);
  S.hdUpgradeTimer = setTimeout(() => {
    S.hdUpgradeTimer = null;
    const s = getState();
    const fullR = hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize);
    const designSig = geometryStateKey(s);
    // 【第三轮 T2】同设计的高清请求已在飞：等它完成（不打断进行中的割线校正）
    if (S.activeBuild && S.activeBuild.resolution === fullR && S.activeBuild.tier === 'hd'
        && S.activeBuild.designSig === designSig && S.activeBuild.generation === S.buildGeneration) { publishFrameStatus(); return; }
    // 【2026-12-20 第三轮 T2】高清定案帧已在缓存（实际 R / iso / 尺度 / 校正状态逐项核对）：优先复用、不重算。
    // 画面已是该帧（同请求指纹）则无事可做。
    const cached = validCachedFrame(s, fullR);
    if (cached) {
      if (S.activeBuild === null && S.lastAppliedGeometryKey === buildRequestKey(s, fullR)) { publishFrameStatus(); return; }
      if (lowerTierBlocked(s, cached.tier)) { publishFrameStatus(); return; }
      S.bridge.invalidate();
      S.activeBuild = null;
      S.buildGeneration++;
      S.gpuSeq++;
      geoCacheTouch(cacheKey(s, fullR) + meshContTag());
      presentFrame(frameFromEntry(s, cached), cached);
      return;
    }
    // B+ 专项：HD 档 SDF 未就绪时本轮跳过（异步预热完成后 scheduleRebuild 会再到此）
    if (S.meshCont && !S.meshCont.sdfCache.has(fullR + 1)) {
      meshSdfFor(fullR);
      publishFrameStatus();
      return;
    }
    // 【2026-10-02 审查 M3】与主重建/导出同一 exact 口径；【批十一 P1】iso/targetPorosity/isoGrad 三元组
    // 由 resolveBuildTrio 单源供给——均经 buildRequestFor。
    const { params, bind } = buildRequestFor(s, fullR, 'hd', false);
    dispatchFullBuild(params, buildRequestKey(s, fullR), bind);
    if (s.hierarchical.enabled) scheduleHierarchicalStats();
    publishFrameStatus();
  }, 350);
}

/**
 * 精确校正请求：回原设计、原 R、原档位（生成序号更新，尝试次数 +1；只做一步，不重试）。
 * 仅把 iso 换成割线步后原样重发原请求参数；基准候选随请求携带，返回时比较保留更好者。
 */
function dispatchSecant(active: BuildBinding, base: NonNullable<BuildBinding['base']>, iso: number): void {
  dispatchFullBuild(
    { ...active.params, iso },
    buildRequestKey(getState(), active.resolution),
    {
      tier: active.tier,
      isoSource: 'secant',
      attempt: active.attempt + 1,
      fix: active.fix,
      base,
    },
  );
}

// ── Worker 回调 ─────────────────────────────────────────────
function onWorkerResult(res: WorkerResponse): void {
  if (res.type !== 'result') return;
  const active = S.activeBuild;
  const current = getState();
  // WorkerBridge 会丢弃旧 id，但状态可能已在防抖窗口内变化、尚未发出
  // 新请求。再次校验世代和参数指纹，阻止旧几何/旧顶点色覆盖新状态。
  // 【2026-12-20 第三轮 T2】请求绑定逐字段核对：响应的实际 R 与设计标识必须等于派发时登记值——
  // 改参、换容器、撤销重做、导入、导出抢占后到达的旧响应在此作废，不改写网格 / 指标 / 校正 / 缓存。
  if (!active
    || res.id !== active.id
    || active.generation !== S.buildGeneration
    || buildRequestKey(current, res.resolution) !== active.requestKey
    || res.resolution !== active.resolution
    || active.designSig !== geometryStateKey(current)) {
    return;
  }
  if (!res.positions || !res.normals || !res.indices
    || !Number.isFinite(res.vertCount) || res.vertCount <= 0
    || !Number.isFinite(res.triCount) || res.triCount <= 0) {
    onWorkerError(res.error || 'Worker 返回空网格');
    return;
  }
  S.activeBuild = null;

  // ── 候选评估：一步割线校正（割线步与胜出判定取共用规则 secantStepIso / secantWins，与同步导出路径、CLI 同源）──
  // 反馈量规则与 CLI / secantCorrectPorosity 共用 correctionFeedback（闭合网格=统一绕向后体积，非闭合=定向前口径）
  const feedback = correctionFeedback(res);
  // 「结果真实落在所请求的 iso」：Worker 回报的 isoUsed 必须等于请求 iso（仅 exact 请求校验）
  const isoLanded = res.isoUsed != null && Number.isFinite(res.isoUsed) && Math.abs(res.isoUsed - active.iso) <= 1e-9;
  let correction: CorrectionRecord | null = null;
  let apply = true;
  let cacheable = true;
  let afterApply: (() => void) | null = null;
  const fix = active.fix;
  if (active.isoSource !== 'none' && fix) {
    if (active.attempt === 0) {
      const next = secantStepIso(fix, feedback, isoLanded);
      if (next !== null) {
        // 需要校正：基准帧先落屏避免空白，但不入缓存（缓存只存定案帧）；校正请求回原设计、原 R、原档位
        correction = { attempted: true, reason: 'pending' };
        cacheable = false;
        const nextIso = next;
        const baseRes = res, baseFb = feedback;
        afterApply = () => dispatchSecant(active, { rec, res: baseRes, feedback: baseFb }, nextIso);
      } else {
        correction = {
          attempted: false,
          reason: !isoLanded ? 'iso-not-landed' : !Number.isFinite(feedback) ? 'feedback-invalid' : 'within-tolerance',
        };
      }
    } else if (active.base) {
      // 校正帧返回：与基准候选比较，保留更接近目标且数值有效者
      if (secantWins(fix.target, active.base.feedback, feedback, isoLanded)) {
        correction = { attempted: true, improved: true, reason: 'secant-closer' };
      } else {
        // 误差扩大或数值无效：基准帧仍在画面上（派发校正时已落屏，期间无其它帧能应用），保留它并补入缓存
        correction = { attempted: true, improved: false, reason: isoLanded ? 'secant-not-closer' : 'iso-not-landed' };
        apply = false;
        const base = active.base;
        const kept = correction;
        const baseGeoArrays: FrameGeometry = { positions: base.res.positions!, normals: base.res.normals!, indices: base.res.indices! };
        afterApply = () => {
          // 画面登记与缓存条目写同一个选择原因（否则冷路径停在 pending，缓存恢复路径却是 secant-not-closer）
          if (S.appliedFrame === base.rec) S.appliedFrame = { ...base.rec, correction: kept };
          cacheFrame({ ...base.rec, correction: kept }, baseGeoArrays);
        };
      }
    }
  }

  // 画面帧登记：来源与观测量一次写齐（界面读数与导出快照共用这一份）
  const rec: AppliedFrame = {
    designSig: active.designSig, requestKey: active.requestKey, resolution: active.resolution, tier: active.tier,
    iso: res.isoUsed, isoSource: active.isoSource, correction, meshClosed: res.meshClosed ?? null,
    porosityEstimate: res.porosityEstimate, meshSolidFraction: res.meshSolidFraction ?? null,
    vertCount: res.vertCount, triCount: res.triCount, mmPerWc: res.mmPerWc ?? currentMmPerWc(current),
    surfaceArea: res.surfaceArea ?? null, envelopeVolume: res.envelopeVolume ?? null, nmEdgeCount: res.nmEdgeCount ?? null,
  };
  const geo: FrameGeometry = { positions: res.positions, normals: res.normals, indices: res.indices, colors: res.colors ?? null };
  if (apply) {
    if (import.meta.env?.DEV) {
      console.debug('[Main] Worker result:', {
        vertCount: res.vertCount,
        triCount: res.triCount,
        porosityEstimate: res.porosityEstimate,
        isoUsed: res.isoUsed,
        buildTimeMs: res.buildTimeMs,
      });
    }
    presentFrame(rec, geo);
    if (isNlRebuildPending()) { nlAppend('助手：几何重建完成 ✓'); setNlRebuildPending(false); }
    runPendingNLExport();
  }

  // 缓存结果：Worker 已 transfer 独占，直接存引用（不再 new 拷一份）。
  // applyGeometry 对恒等映射零拷贝挂 BufferAttribute；非恒等映射先 slice 再 warp，
  // 不会原地改规范几何。导出/测量路径只读 position/normal/index。
  if (cacheable) cacheFrame(rec, geo);
  afterApply?.();
  publishFrameStatus();
}

function onWorkerError(err: string): void {
  // A protocol/runtime error invalidates the active frame. Even if a broken
  // worker emits a late result with the same id, it must not overwrite the
  // last known-good geometry or resolve a newer asynchronous build.
  S.activeBuild = null;
  S.appliedFrame = null;
  S.levelsetOverrideStateKey = null;
  S.buildGeneration++;
  S.gpuSeq++;
  publishFrameStatus();
  console.error('[Main] Worker error:', err);
  // 红队 V-2：静默失败通道——公式 NaN/退化权重/超容量等构建错误必须让用户看见
  flashToast(`构建失败：${err}`);
  // 究极对抗审查：toast 仅 1.5s——经分享链接恢复坏公式等场景下，用户面对的是
  // 永久空白画布且无任何解释。错误持久化到空态文案（下次成功重建由 showEmpty(false) 隐藏，
  // 再度 showEmpty(true) 时恢复默认引导文案）。
  showEmpty(true, `构建失败：${err}——请调整参数或曲面后重试`);
}

  return {
    buildSettled, dispatchFullBuild, rebuild, scheduleRebuild, scheduleHdUpgrade, presentFrame, cacheFrame,
    restoreCachedFrameAt, validCachedFrame, buildRequestFor, onWorkerResult, onWorkerError,
  };
}
