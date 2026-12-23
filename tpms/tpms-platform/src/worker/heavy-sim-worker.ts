/**
 * heavy-sim-worker.ts —— 重型数值仿真专用 Web Worker
 *
 * 将阻塞主线程的 CPU 密集型物理仿真移出 UI 线程，使 3D 视口在求解期间保持
 * 流畅旋转/缩放/平移，并支持通过 Worker.terminate() 立即取消长时运行：
 *   1. 数字孪生弹塑性压缩与压溃（runCompressionDigitalTwin）—— 经 onPcgDiag / onDeath
 *      上报载荷步级实时进度，返回与同步调用逐字段一致的 CompressionTwinResult；
 *   2. 水平集主动拓扑优化演化（evolveLevelSet）—— 单次原样调用保证数值语义与同步路径
 *      完全一致，返回与同步调用逐字段一致的 LevelSetResult。
 *
 * TypedArray 边界契约：
 *   入参 / 出参均以独立拥有且紧密对齐的 ArrayBuffer 零拷贝 transfer，接收端重建标准
 *   Uint8Array / Float32Array / Float64Array，避免 detach 调用方缓冲或跨线程视图偏移问题。
 */

import {
  runCompressionDigitalTwin,
  type CompressionTwinParams,
  type CompressionTwinResult,
} from '../physics/digital-twin-compression';
import {
  evolveLevelSet,
  type LevelSetParams,
  type LevelSetResult,
} from '../core/levelset-optimizer';

export type HeavySimKind = 'compression' | 'levelset';

export interface HeavySimProgress {
  kind: HeavySimKind;
  stage: 'starting' | 'step' | 'running' | 'done';
  /** 当前步号（1-based；启动阶段为 0） */
  step: number;
  /** 总配置步数 */
  totalSteps: number;
  /** 归一化进度 [0, 1] */
  fraction: number;
  /** 面向用户的中文进度说明 */
  message: string;
  /** 当前载荷步内的 Newton 迭代号（仅 compression） */
  newtonIter?: number;
  /** 当前 Newton 步的 PCG 内迭代次数（仅 compression） */
  pcgIters?: number;
  /** 累计断裂死亡单元数（仅 compression） */
  totalDead?: number;
  /** 自本次任务开始的耗时（ms） */
  elapsedMs: number;
}

export type PcgDiagPayload = Parameters<NonNullable<CompressionTwinParams['onPcgDiag']>>[0];

export interface CompressionTwinWireParams {
  R: number;
  solidBuffer: ArrayBuffer;
  porosity: number;
  sigmaYRatio: number;
  failureStrain?: number;
  maxKillFraction?: number;
  activeFloorFraction?: number;
  hardening?: number;
  steps?: number;
  maxStrain?: number;
  tol?: number;
  maxIter?: number;
  pcgTol?: number;
  pcgMaxIter?: number;
  maxSubsteps?: number;
  minSubstepFrac?: number;
  type?: string;
  /** 是否把逐迭代 onPcgDiag 转发回主线程（仅当调用方传入 onPcgDiag 时开启） */
  forwardPcgDiag?: boolean;
}

export interface LevelSetWireParams {
  R: number;
  phi0Buffer: ArrayBuffer;
  /** 【R3-9】容器掩码（Uint8Array 的独立拷贝，transfer 后在 Worker 侧重建） */
  domainMaskBuffer?: ArrayBuffer;
  steps: number;
  wStiff?: number;
  wFlow?: number;
  dt?: number;
  reinitEvery?: number;
  nu?: number;
  band?: number;
  minSolid?: number;
  maxSolid?: number;
}

export type HeavySimRequest =
  | { id: number; kind: 'compression'; params: CompressionTwinWireParams }
  | { id: number; kind: 'levelset'; params: LevelSetWireParams };

export interface CompressionTwinWireResult {
  curve: CompressionTwinResult['curve'];
  plateauStress: number;
  gaPrediction: number;
  dtRatio: number;
  calibrationRatio: number;
  totalDead: number;
  deathTimeline: CompressionTwinResult['deathTimeline'];
  plasticToughness: number;
  vonMisesBuffer: ArrayBuffer;
  peeqBuffer: ArrayBuffer;
  allConverged: boolean;
  collapsed: boolean;
  collapseStrain: number | null;
  energyDrift: number;
  elapsedMs: number;
}

export interface LevelSetWireResult {
  phiBuffer: ArrayBuffer;
  compliance: number[];
  flowProxy: number[];
  solidFraction: number[];
  gradNormMean: number;
  elapsedMs: number;
}

export type HeavySimResponse =
  | { id: number; type: 'progress'; progress: HeavySimProgress }
  | { id: number; type: 'death'; step: number; killed: number; totalDead: number }
  | { id: number; type: 'pcgDiag'; diag: PcgDiagPayload }
  | { id: number; type: 'result'; kind: 'compression'; result: CompressionTwinWireResult }
  | { id: number; type: 'result'; kind: 'levelset'; result: LevelSetWireResult }
  | { id: number; type: 'error'; kind: HeavySimKind; error: string };

interface HeavySimWorkerScope {
  onmessage: ((ev: MessageEvent<HeavySimRequest>) => void) | null;
  postMessage(message: HeavySimResponse, transfer?: Transferable[]): void;
}

const workerScope = self as unknown as HeavySimWorkerScope;

/** 确保用于 transfer 的 ArrayBuffer 与视图逐字节紧密对齐且独立拥有 */
function toOwnedBuffer(view: ArrayBufferView): ArrayBuffer {
  if (
    view.buffer instanceof ArrayBuffer
    && view.byteOffset === 0
    && view.byteLength === view.buffer.byteLength
  ) {
    return view.buffer;
  }
  const bytes = new Uint8Array(view.byteLength);
  bytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return bytes.buffer;
}

function postProgress(id: number, progress: HeavySimProgress): void {
  workerScope.postMessage({ id, type: 'progress', progress });
}

function handleCompression(id: number, wire: CompressionTwinWireParams): void {
  const t0 = performance.now();
  const totalSteps = Math.max(1, wire.steps ?? 8);
  const maxIter = Math.max(1, wire.maxIter ?? 40);
  const solid = new Uint8Array(wire.solidBuffer);

  let lastReportedStep = -1;
  let lastProgressAt = 0;
  let latestDead = 0;

  postProgress(id, {
    kind: 'compression',
    stage: 'starting',
    step: 0,
    totalSteps,
    fraction: 0.02,
    message: `数字孪生压溃求解中（0/${totalSteps} 步）…`,
    elapsedMs: 0,
  });

  const solverParams: CompressionTwinParams = {
    R: wire.R,
    solid,
    porosity: wire.porosity,
    sigmaYRatio: wire.sigmaYRatio,
    ...(wire.failureStrain !== undefined ? { failureStrain: wire.failureStrain } : {}),
    ...(wire.maxKillFraction !== undefined ? { maxKillFraction: wire.maxKillFraction } : {}),
    ...(wire.activeFloorFraction !== undefined ? { activeFloorFraction: wire.activeFloorFraction } : {}),
    ...(wire.hardening !== undefined ? { hardening: wire.hardening } : {}),
    ...(wire.steps !== undefined ? { steps: wire.steps } : {}),
    ...(wire.maxStrain !== undefined ? { maxStrain: wire.maxStrain } : {}),
    ...(wire.tol !== undefined ? { tol: wire.tol } : {}),
    ...(wire.maxIter !== undefined ? { maxIter: wire.maxIter } : {}),
    ...(wire.pcgTol !== undefined ? { pcgTol: wire.pcgTol } : {}),
    ...(wire.pcgMaxIter !== undefined ? { pcgMaxIter: wire.pcgMaxIter } : {}),
    ...(wire.maxSubsteps !== undefined ? { maxSubsteps: wire.maxSubsteps } : {}),
    ...(wire.minSubstepFrac !== undefined ? { minSubstepFrac: wire.minSubstepFrac } : {}),
    ...(wire.type !== undefined ? { type: wire.type } : {}),
    onDeath: (step, killed, totalDead) => {
      latestDead = totalDead;
      workerScope.postMessage({ id, type: 'death', step, killed, totalDead });
    },
    onPcgDiag: (d) => {
      if (wire.forwardPcgDiag) {
        workerScope.postMessage({ id, type: 'pcgDiag', diag: d });
      }
      const now = performance.now();
      if (d.step !== lastReportedStep || now - lastProgressAt >= 150) {
        lastReportedStep = d.step;
        lastProgressAt = now;
        const iterFrac = Math.min(0.92, d.newtonIter / maxIter);
        const fraction = Math.min(0.96, Math.max(0.03, ((d.step - 1) + iterFrac) / totalSteps));
        const deadNote = latestDead > 0 ? ` · 失效 ${latestDead}` : '';
        postProgress(id, {
          kind: 'compression',
          stage: 'step',
          step: d.step,
          totalSteps,
          fraction,
          message: `载荷步 ${d.step}/${totalSteps} · NR #${d.newtonIter}${deadNote}`,
          newtonIter: d.newtonIter,
          pcgIters: d.pcgIters,
          totalDead: latestDead,
          elapsedMs: now - t0,
        });
      }
    },
  };

  const res = runCompressionDigitalTwin(solverParams);

  postProgress(id, {
    kind: 'compression',
    stage: 'done',
    step: res.curve.length || totalSteps,
    totalSteps,
    fraction: 1,
    totalDead: res.totalDead,
    message: `压溃求解完成（${res.curve.length}/${totalSteps} 步）`,
    elapsedMs: res.elapsedMs,
  });

  const vonMisesBuffer = toOwnedBuffer(res.vonMises);
  const rawPeeqBuffer = toOwnedBuffer(res.peeq);
  const peeqBuffer = rawPeeqBuffer === vonMisesBuffer ? rawPeeqBuffer.slice(0) : rawPeeqBuffer;

  const wireResult: CompressionTwinWireResult = {
    curve: res.curve,
    plateauStress: res.plateauStress,
    gaPrediction: res.gaPrediction,
    dtRatio: res.dtRatio,
    calibrationRatio: res.calibrationRatio,
    totalDead: res.totalDead,
    deathTimeline: res.deathTimeline,
    plasticToughness: res.plasticToughness,
    vonMisesBuffer,
    peeqBuffer,
    allConverged: res.allConverged,
    collapsed: res.collapsed,
    collapseStrain: res.collapseStrain,
    energyDrift: res.energyDrift,
    elapsedMs: res.elapsedMs,
  };

  workerScope.postMessage(
    { id, type: 'result', kind: 'compression', result: wireResult },
    [vonMisesBuffer, peeqBuffer],
  );
}

function handleLevelSet(id: number, wire: LevelSetWireParams): void {
  const t0 = performance.now();
  const totalSteps = Math.max(1, wire.steps);
  const phi0 = new Float64Array(wire.phi0Buffer);

  postProgress(id, {
    kind: 'levelset',
    stage: 'starting',
    step: 0,
    totalSteps,
    fraction: 0.03,
    message: `水平集演化中（0/${totalSteps} 步）…`,
    elapsedMs: 0,
  });

  const solverParams: LevelSetParams = {
    R: wire.R,
    phi0,
    steps: wire.steps,
    ...(wire.domainMaskBuffer ? { domainMask: new Uint8Array(wire.domainMaskBuffer) } : {}),
    ...(wire.wStiff !== undefined ? { wStiff: wire.wStiff } : {}),
    ...(wire.wFlow !== undefined ? { wFlow: wire.wFlow } : {}),
    ...(wire.dt !== undefined ? { dt: wire.dt } : {}),
    ...(wire.reinitEvery !== undefined ? { reinitEvery: wire.reinitEvery } : {}),
    ...(wire.nu !== undefined ? { nu: wire.nu } : {}),
    ...(wire.band !== undefined ? { band: wire.band } : {}),
    ...(wire.minSolid !== undefined ? { minSolid: wire.minSolid } : {}),
    ...(wire.maxSolid !== undefined ? { maxSolid: wire.maxSolid } : {}),
  };

  // Worker 独立全局域观测每步线弹性灵敏度求解的首轮 NR，零改动 physics 源码即可上报步级进度
  const globalBag = globalThis as Record<string, unknown>;
  const prevNrDbg = globalBag.__plasNrDbg;
  let observedSteps = 0;
  let lastProgressAt = 0;
  globalBag.__plasNrDbg = (nrIter: unknown) => {
    if (nrIter === 1) {
      observedSteps = Math.min(totalSteps, observedSteps + 1);
      const now = performance.now();
      if (observedSteps === 1 || observedSteps === totalSteps || now - lastProgressAt >= 120) {
        lastProgressAt = now;
        const fraction = Math.min(0.95, Math.max(0.05, observedSteps / totalSteps));
        postProgress(id, {
          kind: 'levelset',
          stage: 'step',
          step: observedSteps,
          totalSteps,
          fraction,
          message: `水平集演化 ${observedSteps}/${totalSteps} 步…`,
          elapsedMs: now - t0,
        });
      }
    }
    if (typeof prevNrDbg === 'function') {
      (prevNrDbg as (iter: unknown) => void)(nrIter);
    }
  };

  let res: LevelSetResult;
  try {
    res = evolveLevelSet(solverParams);
  } finally {
    if (prevNrDbg === undefined) {
      delete globalBag.__plasNrDbg;
    } else {
      globalBag.__plasNrDbg = prevNrDbg;
    }
  }

  postProgress(id, {
    kind: 'levelset',
    stage: 'done',
    step: totalSteps,
    totalSteps,
    fraction: 1,
    message: `水平集演化完成（${totalSteps}/${totalSteps} 步）`,
    elapsedMs: res.elapsedMs,
  });

  const phiBuffer = toOwnedBuffer(res.phi);
  const wireResult: LevelSetWireResult = {
    phiBuffer,
    compliance: res.compliance,
    flowProxy: res.flowProxy,
    solidFraction: res.solidFraction,
    gradNormMean: res.gradNormMean,
    elapsedMs: res.elapsedMs,
  };

  workerScope.postMessage(
    { id, type: 'result', kind: 'levelset', result: wireResult },
    [phiBuffer],
  );
}

workerScope.onmessage = (ev: MessageEvent<HeavySimRequest>) => {
  const req = ev.data;
  try {
    switch (req.kind) {
      case 'compression':
        handleCompression(req.id, req.params);
        break;
      case 'levelset':
        handleLevelSet(req.id, req.params);
        break;
    }
  } catch (err) {
    workerScope.postMessage({
      id: req.id,
      type: 'error',
      kind: req.kind,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
