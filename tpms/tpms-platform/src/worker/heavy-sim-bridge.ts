/**
 * heavy-sim-bridge.ts —— 重型仿真 Worker 通信桥（数字孪生压溃 + 水平集演化）
 *
 * 特性：
 *   - 懒启动 Worker（首屏零开销；首次调用时按需创建）；
 *   - 压缩与水平集默认各自独立通道，互不阻塞、取消互不干扰；
 *   - 真正的即时取消：支持 AbortSignal 与显式 cancel() / terminate()，立即终止
 *     CPU 密集 Worker 并在下次运行时自动重建新实例，以 HeavySimCancelledError 拒绝；
 *   - 零拷贝 Transferable + 非破坏性入参（复制调用方 TypedArray，取消或失败绝不 detach 原缓冲）；
 *   - 优雅降级：若运行环境无 Worker 或 Worker 无法启动，自动动态导入主线程同步求解器，
 *     保持完全一致的返回对象结构与进度回调契约。
 */

import HeavySimWorker from './heavy-sim-worker.ts?worker';
import type {
  CompressionTwinParams,
  CompressionTwinResult,
} from '../physics/digital-twin-compression';
import type {
  LevelSetParams,
  LevelSetResult,
} from '../core/levelset-optimizer';
import type {
  CompressionTwinWireParams,
  CompressionTwinWireResult,
  HeavySimKind,
  HeavySimProgress,
  HeavySimRequest,
  HeavySimResponse,
  LevelSetWireParams,
  LevelSetWireResult,
  PcgDiagPayload,
} from './heavy-sim-worker';

export type { HeavySimKind, HeavySimProgress };

export interface HeavySimRunOptions {
  /** 实时步级 / 阶段进度回调 */
  onProgress?: (progress: HeavySimProgress) => void;
  /** 可选取消信号；abort 时立即 terminate Worker 并抛出 HeavySimCancelledError */
  signal?: AbortSignal;
  /** 可选超时（毫秒）；超时立即 terminate Worker 并抛出 HeavySimTimeoutError */
  timeoutMs?: number;
}

/** 仿真被用户取消、AbortSignal 触发或新请求替代时抛出 */
export class HeavySimCancelledError extends Error {
  readonly aborted = true;

  constructor(message = '仿真已取消') {
    super(message);
    this.name = 'HeavySimCancelledError';
  }
}

/** 仿真超出调用方设定的 timeoutMs 时抛出 */
export class HeavySimTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`仿真超时（>${timeoutMs} ms），已终止后台求解器`);
    this.name = 'HeavySimTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/** 判断异常是否为仿真取消 / Abort 错误 */
export function isHeavySimCancelledError(err: unknown): err is HeavySimCancelledError {
  if (err instanceof HeavySimCancelledError) return true;
  if (err instanceof Error && (err.name === 'HeavySimCancelledError' || err.name === 'AbortError')) {
    return true;
  }
  return false;
}

interface ActiveTask {
  id: number;
  kind: HeavySimKind;
  usedWorker: boolean;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: HeavySimProgress) => void;
  onDeath?: (step: number, killed: number, totalDead: number) => void;
  onPcgDiag?: (d: PcgDiagPayload) => void;
  timer: ReturnType<typeof setTimeout> | null;
  signal?: AbortSignal;
  onAbort?: () => void;
  retryFallback?: () => void;
}

function abortReasonMessage(signal: AbortSignal): string {
  const r = signal.reason;
  if (typeof r === 'string' && r.trim().length > 0) return r;
  if (r instanceof Error && r.message.trim().length > 0) return r.message;
  return '仿真已取消';
}

function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function reconstructCompressionResult(wire: CompressionTwinWireResult): CompressionTwinResult {
  return {
    curve: wire.curve,
    plateauStress: wire.plateauStress,
    gaPrediction: wire.gaPrediction,
    dtRatio: wire.dtRatio,
    calibrationRatio: wire.calibrationRatio,
    totalDead: wire.totalDead,
    deathTimeline: wire.deathTimeline,
    plasticToughness: wire.plasticToughness,
    vonMises: new Float32Array(wire.vonMisesBuffer),
    peeq: new Float32Array(wire.peeqBuffer),
    allConverged: wire.allConverged,
    collapsed: wire.collapsed,
    collapseStrain: wire.collapseStrain,
    energyDrift: wire.energyDrift,
    elapsedMs: wire.elapsedMs,
  };
}

function reconstructLevelSetResult(wire: LevelSetWireResult): LevelSetResult {
  return {
    phi: new Float64Array(wire.phiBuffer),
    compliance: wire.compliance,
    flowProxy: wire.flowProxy,
    solidFraction: wire.solidFraction,
    gradNormMean: wire.gradNormMean,
    elapsedMs: wire.elapsedMs,
  };
}

function buildCompressionWireParams(
  params: CompressionTwinParams,
): { wire: CompressionTwinWireParams; transfer: Transferable[] } {
  // 复制一份独立 ArrayBuffer 再 transfer，保证调用方 solid 永不被 detach
  const solidCopy = params.solid.slice();
  const solidBuffer = solidCopy.buffer as ArrayBuffer;
  const wire: CompressionTwinWireParams = {
    R: params.R,
    solidBuffer,
    porosity: params.porosity,
    sigmaYRatio: params.sigmaYRatio,
    ...(params.failureStrain !== undefined ? { failureStrain: params.failureStrain } : {}),
    ...(params.maxKillFraction !== undefined ? { maxKillFraction: params.maxKillFraction } : {}),
    ...(params.activeFloorFraction !== undefined ? { activeFloorFraction: params.activeFloorFraction } : {}),
    ...(params.hardening !== undefined ? { hardening: params.hardening } : {}),
    ...(params.steps !== undefined ? { steps: params.steps } : {}),
    ...(params.maxStrain !== undefined ? { maxStrain: params.maxStrain } : {}),
    ...(params.tol !== undefined ? { tol: params.tol } : {}),
    ...(params.maxIter !== undefined ? { maxIter: params.maxIter } : {}),
    ...(params.pcgTol !== undefined ? { pcgTol: params.pcgTol } : {}),
    ...(params.pcgMaxIter !== undefined ? { pcgMaxIter: params.pcgMaxIter } : {}),
    ...(params.maxSubsteps !== undefined ? { maxSubsteps: params.maxSubsteps } : {}),
    ...(params.minSubstepFrac !== undefined ? { minSubstepFrac: params.minSubstepFrac } : {}),
    ...(params.type !== undefined ? { type: params.type } : {}),
    ...(params.onPcgDiag ? { forwardPcgDiag: true } : {}),
  };
  return { wire, transfer: [solidBuffer] };
}

function buildLevelSetWireParams(
  params: LevelSetParams,
): { wire: LevelSetWireParams; transfer: Transferable[] } {
  // 复制一份独立 ArrayBuffer 再 transfer，取消或失败后调用方 phi0 仍完整可用
  const phi0Copy = params.phi0.slice();
  const phi0Buffer = phi0Copy.buffer as ArrayBuffer;
  // 容器掩码（R3-9）同样拷贝后 transfer：调用方的掩码在取消 / 失败后仍可复用
  const domainMaskCopy = params.domainMask ? params.domainMask.slice() : null;
  const domainMaskBuffer = domainMaskCopy ? domainMaskCopy.buffer as ArrayBuffer : undefined;
  const wire: LevelSetWireParams = {
    R: params.R,
    phi0Buffer,
    ...(domainMaskBuffer ? { domainMaskBuffer } : {}),
    steps: params.steps,
    ...(params.wStiff !== undefined ? { wStiff: params.wStiff } : {}),
    ...(params.wFlow !== undefined ? { wFlow: params.wFlow } : {}),
    ...(params.dt !== undefined ? { dt: params.dt } : {}),
    ...(params.reinitEvery !== undefined ? { reinitEvery: params.reinitEvery } : {}),
    ...(params.nu !== undefined ? { nu: params.nu } : {}),
    ...(params.band !== undefined ? { band: params.band } : {}),
    ...(params.minSolid !== undefined ? { minSolid: params.minSolid } : {}),
    ...(params.maxSolid !== undefined ? { maxSolid: params.maxSolid } : {}),
  };
  return { wire, transfer: domainMaskBuffer ? [phi0Buffer, domainMaskBuffer] : [phi0Buffer] };
}

export class HeavySimBridge {
  private readonly createWorker: () => Worker;
  private worker: Worker | null = null;
  private workerUnavailable = false;
  private workerEverResponded = false;
  private requestSeq = 0;
  private active: ActiveTask | null = null;

  constructor(workerFactory?: () => Worker) {
    this.createWorker = workerFactory ?? (() => new HeavySimWorker());
    if (typeof Worker === 'undefined') {
      this.workerUnavailable = true;
    }
  }

  /** 当前是否有正在执行的重型仿真任务 */
  get isRunning(): boolean {
    return this.active !== null;
  }

  /** 当前桥接器是否会走 Web Worker 路径（false 表示已降级到主线程同步回退） */
  get usesWorker(): boolean {
    return !this.workerUnavailable;
  }

  /** 异步运行数字孪生弹塑性压溃仿真（支持进度回调与即时取消） */
  runCompression(
    params: CompressionTwinParams,
    options?: HeavySimRunOptions,
  ): Promise<CompressionTwinResult> {
    return this.dispatch<CompressionTwinResult>(
      'compression',
      options,
      { onDeath: params.onDeath, onPcgDiag: params.onPcgDiag },
      (id, worker) => {
        const { wire, transfer } = buildCompressionWireParams(params);
        const req: HeavySimRequest = { id, kind: 'compression', params: wire };
        worker.postMessage(req, transfer);
      },
      (id) => this.runCompressionFallback(id, params),
    );
  }

  /** 异步运行水平集主动拓扑优化演化（支持进度回调与即时取消） */
  runLevelSet(
    params: LevelSetParams,
    options?: HeavySimRunOptions,
  ): Promise<LevelSetResult> {
    return this.dispatch<LevelSetResult>(
      'levelset',
      options,
      {},
      (id, worker) => {
        const { wire, transfer } = buildLevelSetWireParams(params);
        const req: HeavySimRequest = { id, kind: 'levelset', params: wire };
        worker.postMessage(req, transfer);
      },
      (id) => this.runLevelSetFallback(id, params),
    );
  }

  /**
   * 立即取消当前进行中的仿真：
   * - 拒绝活跃 Promise（HeavySimCancelledError）；
   * - 若正在 Worker 中运行，立即 terminate 释放 CPU，并在下次运行时自动重建新 Worker。
   */
  cancel(reason = '仿真已取消'): boolean {
    const task = this.active;
    if (!task) return false;
    this.settleReject(task.id, new HeavySimCancelledError(reason));
    if (task.usedWorker) {
      this.dropWorker();
    }
    return true;
  }

  /** 终止后台 Worker 并取消所有未完成任务（后续若再调用 run* 将自动懒重建） */
  terminate(): void {
    const task = this.active;
    if (task) {
      this.settleReject(task.id, new HeavySimCancelledError('仿真 Worker 已终止'));
    }
    this.dropWorker();
  }

  /** 终止旧 Worker 并立即预热一个新 Worker 实例 */
  respawn(): void {
    this.terminate();
    this.ensureWorker();
  }

  private dispatch<T>(
    kind: HeavySimKind,
    options: HeavySimRunOptions | undefined,
    hooks: {
      onDeath?: (step: number, killed: number, totalDead: number) => void;
      onPcgDiag?: (d: PcgDiagPayload) => void;
    },
    postToWorker: (id: number, worker: Worker) => void,
    runFallback: (id: number) => Promise<void>,
  ): Promise<T> {
    if (options?.signal?.aborted) {
      return Promise.reject(new HeavySimCancelledError(abortReasonMessage(options.signal)));
    }
    if (this.active) {
      this.cancel('被新的仿真请求替代');
    }

    const id = ++this.requestSeq;
    return new Promise<T>((resolve, reject) => {
      const task: ActiveTask = {
        id,
        kind,
        usedWorker: false,
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress: options?.onProgress,
        onDeath: hooks.onDeath,
        onPcgDiag: hooks.onPcgDiag,
        timer: null,
        signal: options?.signal,
      };

      if (options?.signal) {
        const onAbort = (): void => {
          if (this.active?.id !== id) return;
          this.cancel(abortReasonMessage(options.signal!));
        };
        task.onAbort = onAbort;
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      if (options?.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) {
        const deadline = Math.max(1, Math.floor(options.timeoutMs));
        task.timer = setTimeout(() => {
          if (this.active?.id !== id) return;
          const usedWorker = task.usedWorker;
          this.settleReject(id, new HeavySimTimeoutError(deadline));
          if (usedWorker) this.dropWorker();
        }, deadline);
      }

      task.retryFallback = () => {
        if (this.active?.id !== id) return;
        task.usedWorker = false;
        void runFallback(id);
      };

      this.active = task;

      const worker = this.ensureWorker();
      if (!worker) {
        void runFallback(id);
        return;
      }

      task.usedWorker = true;
      try {
        postToWorker(id, worker);
      } catch {
        // postMessage 失败（例如环境禁止 structuredClone/Worker 通信）时回退同步路径
        this.workerUnavailable = true;
        this.dropWorker();
        task.usedWorker = false;
        void runFallback(id);
      }
    });
  }

  private ensureWorker(): Worker | null {
    if (this.workerUnavailable || typeof Worker === 'undefined') {
      return null;
    }
    if (this.worker) return this.worker;
    try {
      const w = this.createWorker();
      this.attach(w);
      this.worker = w;
      return w;
    } catch {
      this.workerUnavailable = true;
      this.worker = null;
      return null;
    }
  }

  private attach(worker: Worker): void {
    worker.onmessage = (ev: MessageEvent<HeavySimResponse>) => {
      this.workerEverResponded = true;
      const msg = ev.data;
      const task = this.active;
      if (!task || msg.id !== task.id) return;

      switch (msg.type) {
        case 'progress':
          try { task.onProgress?.(msg.progress); } catch { /* 进度回调异常不中断求解 */ }
          break;
        case 'death':
          try { task.onDeath?.(msg.step, msg.killed, msg.totalDead); } catch { /* ignore */ }
          break;
        case 'pcgDiag':
          try { task.onPcgDiag?.(msg.diag); } catch { /* ignore */ }
          break;
        case 'result':
          if (msg.kind === 'compression') {
            this.settleResolve(task.id, reconstructCompressionResult(msg.result));
          } else {
            this.settleResolve(task.id, reconstructLevelSetResult(msg.result));
          }
          break;
        case 'error':
          this.settleReject(task.id, new Error(msg.error || '后台仿真求解失败'));
          break;
      }
    };

    worker.onerror = (ev: ErrorEvent) => {
      ev.preventDefault();
      this.handleWorkerRuntimeError(worker, ev.message || '仿真 Worker 运行错误');
    };

    worker.onmessageerror = (ev: MessageEvent) => {
      ev.preventDefault();
      this.handleWorkerRuntimeError(worker, '仿真 Worker 返回消息反序列化失败');
    };
  }

  private handleWorkerRuntimeError(failedWorker: Worker, message: string): void {
    if (this.worker !== failedWorker) return;
    const task = this.active;
    this.dropWorker();
    if (!task || !task.usedWorker) return;

    // 若 Worker 从未响应过任何消息，视为环境受限/加载失败，自动降级至同步回退
    if (!this.workerEverResponded && task.retryFallback) {
      this.workerUnavailable = true;
      task.retryFallback();
      return;
    }
    this.settleReject(task.id, new Error(message));
  }

  private dropWorker(): void {
    const w = this.worker;
    this.worker = null;
    if (!w) return;
    w.onmessage = null;
    w.onerror = null;
    w.onmessageerror = null;
    try { w.terminate(); } catch { /* ignore */ }
  }

  private cleanupTask(task: ActiveTask): void {
    if (task.timer !== null) {
      clearTimeout(task.timer);
      task.timer = null;
    }
    if (task.signal && task.onAbort) {
      task.signal.removeEventListener('abort', task.onAbort);
      task.onAbort = undefined;
    }
  }

  private settleResolve(id: number, value: unknown): void {
    const task = this.active;
    if (!task || task.id !== id) return;
    this.active = null;
    this.cleanupTask(task);
    task.resolve(value);
  }

  private settleReject(id: number, error: Error): void {
    const task = this.active;
    if (!task || task.id !== id) return;
    this.active = null;
    this.cleanupTask(task);
    task.reject(error);
  }

  /** Worker 不可用时的主线程回退：动态导入保持主包轻量化，语义与同步调用完全一致 */
  private async runCompressionFallback(id: number, params: CompressionTwinParams): Promise<void> {
    try {
      await yieldMacrotask();
      const task0 = this.active;
      if (!task0 || task0.id !== id) return;

      const { runCompressionDigitalTwin } = await import('../physics/digital-twin-compression');
      const task = this.active;
      if (!task || task.id !== id) return;

      const t0 = performance.now();
      const totalSteps = Math.max(1, params.steps ?? 8);
      const maxIter = Math.max(1, params.maxIter ?? 40);
      let lastReportedStep = -1;
      let lastProgressAt = 0;
      let latestDead = 0;

      try {
        task.onProgress?.({
          kind: 'compression',
          stage: 'starting',
          step: 0,
          totalSteps,
          fraction: 0.02,
          message: `数字孪生压溃求解中（0/${totalSteps} 步 · 主线程回退）…`,
          elapsedMs: 0,
        });
      } catch { /* ignore */ }

      const res = runCompressionDigitalTwin({
        ...params,
        onDeath: (step, killed, totalDead) => {
          latestDead = totalDead;
          params.onDeath?.(step, killed, totalDead);
        },
        onPcgDiag: (d) => {
          params.onPcgDiag?.(d);
          const now = performance.now();
          if (d.step !== lastReportedStep || now - lastProgressAt >= 150) {
            lastReportedStep = d.step;
            lastProgressAt = now;
            const iterFrac = Math.min(0.92, d.newtonIter / maxIter);
            const fraction = Math.min(0.96, Math.max(0.03, ((d.step - 1) + iterFrac) / totalSteps));
            try {
              task.onProgress?.({
                kind: 'compression',
                stage: 'step',
                step: d.step,
                totalSteps,
                fraction,
                message: `载荷步 ${d.step}/${totalSteps} · NR #${d.newtonIter}${latestDead > 0 ? ` · 失效 ${latestDead}` : ''}`,
                newtonIter: d.newtonIter,
                pcgIters: d.pcgIters,
                totalDead: latestDead,
                elapsedMs: now - t0,
              });
            } catch { /* ignore */ }
          }
        },
      });

      if (this.active?.id !== id) return;
      try {
        task.onProgress?.({
          kind: 'compression',
          stage: 'done',
          step: res.curve.length || totalSteps,
          totalSteps,
          fraction: 1,
          totalDead: res.totalDead,
          message: `压溃求解完成（${res.curve.length}/${totalSteps} 步）`,
          elapsedMs: res.elapsedMs,
        });
      } catch { /* ignore */ }
      this.settleResolve(id, res);
    } catch (err) {
      this.settleReject(id, err instanceof Error ? err : new Error(String(err)));
    }
  }

  /** Worker 不可用时的水平集主线程回退 */
  private async runLevelSetFallback(id: number, params: LevelSetParams): Promise<void> {
    try {
      await yieldMacrotask();
      const task0 = this.active;
      if (!task0 || task0.id !== id) return;

      const { evolveLevelSet } = await import('../core/levelset-optimizer');
      const task = this.active;
      if (!task || task.id !== id) return;

      const t0 = performance.now();
      const totalSteps = Math.max(1, params.steps);

      try {
        task.onProgress?.({
          kind: 'levelset',
          stage: 'starting',
          step: 0,
          totalSteps,
          fraction: 0.03,
          message: `水平集演化中（0/${totalSteps} 步 · 主线程回退）…`,
          elapsedMs: 0,
        });
      } catch { /* ignore */ }

      const globalBag = globalThis as Record<string, unknown>;
      const prevNrDbg = globalBag.__plasNrDbg;
      let observedSteps = 0;
      globalBag.__plasNrDbg = (nrIter: unknown) => {
        if (nrIter === 1) {
          observedSteps = Math.min(totalSteps, observedSteps + 1);
          try {
            task.onProgress?.({
              kind: 'levelset',
              stage: 'step',
              step: observedSteps,
              totalSteps,
              fraction: Math.min(0.95, Math.max(0.05, observedSteps / totalSteps)),
              message: `水平集演化 ${observedSteps}/${totalSteps} 步…`,
              elapsedMs: performance.now() - t0,
            });
          } catch { /* ignore */ }
        }
        if (typeof prevNrDbg === 'function') {
          (prevNrDbg as (iter: unknown) => void)(nrIter);
        }
      };

      let res: LevelSetResult;
      try {
        res = evolveLevelSet(params);
      } finally {
        if (prevNrDbg === undefined) {
          delete globalBag.__plasNrDbg;
        } else {
          globalBag.__plasNrDbg = prevNrDbg;
        }
      }

      if (this.active?.id !== id) return;
      try {
        task.onProgress?.({
          kind: 'levelset',
          stage: 'done',
          step: totalSteps,
          totalSteps,
          fraction: 1,
          message: `水平集演化完成（${totalSteps}/${totalSteps} 步）`,
          elapsedMs: res.elapsedMs,
        });
      } catch { /* ignore */ }
      this.settleResolve(id, res);
    } catch (err) {
      this.settleReject(id, err instanceof Error ? err : new Error(String(err)));
    }
  }
}

// ── 默认独立通道便捷接口（压缩与水平集分轨运行，互不阻塞/误杀） ──

let defaultCompressionBridge: HeavySimBridge | null = null;
let defaultLevelSetBridge: HeavySimBridge | null = null;

function getCompressionBridge(): HeavySimBridge {
  if (!defaultCompressionBridge) defaultCompressionBridge = new HeavySimBridge();
  return defaultCompressionBridge;
}

function getLevelSetBridge(): HeavySimBridge {
  if (!defaultLevelSetBridge) defaultLevelSetBridge = new HeavySimBridge();
  return defaultLevelSetBridge;
}

export function runCompressionDigitalTwinAsync(
  params: CompressionTwinParams,
  options?: HeavySimRunOptions,
): Promise<CompressionTwinResult> {
  return getCompressionBridge().runCompression(params, options);
}

export function cancelCompressionDigitalTwin(reason?: string): boolean {
  return defaultCompressionBridge ? defaultCompressionBridge.cancel(reason) : false;
}

export function isCompressionDigitalTwinRunning(): boolean {
  return defaultCompressionBridge ? defaultCompressionBridge.isRunning : false;
}

export function runLevelSetAsync(
  params: LevelSetParams,
  options?: HeavySimRunOptions,
): Promise<LevelSetResult> {
  return getLevelSetBridge().runLevelSet(params, options);
}

export function cancelLevelSet(reason?: string): boolean {
  return defaultLevelSetBridge ? defaultLevelSetBridge.cancel(reason) : false;
}

export function isLevelSetRunning(): boolean {
  return defaultLevelSetBridge ? defaultLevelSetBridge.isRunning : false;
}

export function terminateAllHeavySimWorkers(): void {
  defaultCompressionBridge?.terminate();
  defaultLevelSetBridge?.terminate();
}
