/**
 * export-controller.ts — 参数扫描/导出/水密门/配图（M2 解耦，原 main.ts 行块搬运）
 * main.ts 内部依赖经 ExportDeps 注入；其余直接 import。
 */
import type { AppState, PhysicsMetrics, WorkerResponse, FrameTier, IsoSource, CorrectionRecord, AppliedFrame, FrameGeometry } from '../types';
import type { ThreeContext } from '../three-setup';
import type { WorkerBridge } from '../worker/worker-bridge';
import { getState, setState, buildShareURL } from '../state';
import { flashToast } from '../ui/toast';
import { showBlockCard } from '../ui/blockCard';
import { LABEL } from '../ui-helpers';
import { downloadBlob, downloadText } from '../export/download';
import { hashArray } from '../utils/hash-array';
import { baseIso, buildVtiField } from '../export/vti-field';
import { RES_CAP_HD, hdResolution, resolveMmPerWc } from '../core/units';
import { auditMeshIndices } from '../core/mesh-audit';
import { EXPORT_ESCALATE_PER_PERIOD, buildExportBlockRecommendations } from '../core/export-gate-recs';
import { effMm, effWidthMm, geometryStateKey, buildRequestKey, effectiveColoring } from '../core/state-helpers';
import { baseGeo } from '../core/app-context';
import { makeZGrad } from '../core/iso-grad';
import { getTpmsFunction, getCompiledCustomFormula } from '../core/tpms-functions';
import { solveIsoAnalytic, correctionFeedback, secantStepIso, secantWins, type SecantFix } from '../core/porosity-solver';
import { computePhysicsMetrics, BASE_MODULUS } from '../physics/gibson-ashby';
import { frameTierRank } from '../geometry/geo-cache';
import type { MeshProvenance } from '../export/bibtex-sidecar';
import { pngInsertText } from '../export/png-metadata';
import { buildSurface } from '../geometry/surface-nets';
import { isDesktop, exportHighResViaCli } from '../platform/runtime-adapter';
import { serializeCliAdvancedFlags } from '../core/cli-flags';

/** 外部 STL 容器状态（main.ts 持有，只读访问） */
export interface MeshContState {
  ab: ArrayBuffer;
  sdfCache: Map<number, Float32Array>;
  blend: number;
  name: string;
  /** mm/phys（computeMeshSDF.domain.scale）；mm/wc = scale / π——换算一律走 units.resolveMmPerWc */
  scale: number;
  tris: number;
  volumePhys: number;
  /** 原文件字节内容指纹（缓存键身份） */
  hash: string;
  /** 原文件坐标系下的容器中心与三轴跨度（mm），仅追溯披露 */
  center: [number, number, number];
  extents: [number, number, number];
}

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
  onWorkerError(err: string): void;
  meshContParams(R: number): { containerMeshSdf?: Float32Array; containerBlend?: number; containerVolumePhys?: number; containerMmPerPhys?: number };
  meshSdfEnsure(R: number): Promise<void>;
  scheduleHdUpgrade(): void;
  awaitNextRebuild(timeoutMs?: number): Promise<boolean>;
  ctx: ThreeContext;
  bridge: WorkerBridge;
  get meshCont(): MeshContState | null;
  /** 外部容器更换进行中：当前容器仍生效，但导出快照视为过期（等待 SDF / 摘要 / 保存前核对） */
  get meshContPending(): boolean;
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
  get lastAppliedGeometryKey(): string | null;
  get lastIsoUsed(): number;
  get levelsetOverrideStateKey(): string | null;
  /** 【第三轮 T3】正式快照所需的帧操作：读当前画面帧登记 / 落屏 / 入缓存 / 从缓存恢复 / 审计结果登记 */
  get appliedFrame(): AppliedFrame | null;
  presentFrame(rec: AppliedFrame, geo: FrameGeometry, opts?: { microPhysics?: boolean }): void;
  cacheFrame(rec: AppliedFrame, geo: FrameGeometry): void;
  restoreCachedFrameAt(s: AppState, R: number): boolean;
  noteAudit(sig: string, status: 'passed' | 'failed', tier: FrameTier, resolution: number): void;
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
        platform: 'TPMS Explorer v1.4.0',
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
// ── 导出级几何确保（导出中心与配图模式共享）─────────────────
type MeshAudit = { openEdges: number; nonManifoldEdges: number; degenTris: number };
const auditBad = (x: MeshAudit | null | undefined): boolean =>
  !!x && (x.openEdges !== 0 || x.nonManifoldEdges !== 0 || x.degenTris !== 0);
const auditScreen = (): MeshAudit =>
  auditMeshIndices(baseGeo!.attributes.position.array as Float32Array, baseGeo!.index!.array as Uint32Array);

/** mm 口径读数的单位（JSON 侧车 / 清单 / 配图元数据共用） */
export const METRIC_UNITS = {
  length: 'mm', surfaceArea: 'mm^2', volume: 'mm^3', svRatio: '1/mm', permeability: 'mm^2',
  youngsModulus: 'GPa', yieldStrength: 'MPa', porosity: 'dimensionless (0-1)',
} as const;

/**
 * 【2026-12-20 第三轮 T3】正式导出快照：一次正式导出引用的全部数据——确定的设计版本（签名 + 状态 JSON +
 * 容器身份）、正式网格（数组 + 来源登记 + 几何标识）、交付门审计结果与由该帧算出的指标。
 * 其后的文件生成只读快照，不再从可能变化的全局状态拼装；导出链每个 await 之后用 stale() 核对版本。
 */
export interface ExportSnapshot {
  sig: string;
  stateJson: string;
  container: MeshContState | null;
  frame: AppliedFrame;
  positions: Float32Array;
  normals: Float32Array | undefined;
  indices: Uint32Array;
  colors: Float32Array | null;
  meshHash: string;
  audit: MeshAudit;
  auditPassed: boolean;
  /** 该帧是否为升档帧：分辨率高于显示档（水密升档重试的 32 格/周期档，≤128）——帧属性，不随本次调用是否触发升档而变 */
  escalated: boolean;
  metrics: PhysicsMetrics | null;
  validity: { status: 'accepted' | 'audit-failed'; label: string; note: string };
  /** 设计 / 容器 / 画面几何在快照之后是否已变化（变化即取消导出） */
  stale(): boolean;
}

function validityOf(audit: MeshAudit): ExportSnapshot['validity'] {
  return auditBad(audit)
    ? {
      status: 'audit-failed', label: '网格未通过审计（读数未验收）',
      note: `导出门水密审计未通过：开放边 ${audit.openEdges}、非流形边 ${audit.nonManifoldEdges}、退化面 ${audit.degenTris}——孔隙率、模量、渗透率为观察值，未验收`,
    }
    : { status: 'accepted', label: '交付已验收', note: '网格闭合且通过导出门水密审计（开放边 / 非流形边 / 退化面全零，与 CLI 同口径）' };
}

/**
 * 主线程同步构建定案帧（规则与 Worker 路径同一份）：resolveTierIso 取 iso 口径 → 构建 → 实测反馈 →
 * exact 适用且偏差 > 0.005 时同 R 一步割线 → 保留更接近目标且数值有效者。构建失败 / 空网格返回 null（已提示）。
 */
function buildSettledFrame(s: AppState, R: number, meshCont: MeshContState | null): {
  res: WorkerResponse; isoSource: IsoSource; correction: CorrectionRecord | null;
} | null {
  const d = D();
  const trio = resolveTierIso(s, !!meshCont, true);
  const build = (iso: number): WorkerResponse => buildSurface({
    type: s.type, iso, periods: s.cellSize, resolution: R,
    targetPorosity: trio.targetPorosity as number, weights: s.weights, structureMode: s.structureMode,
    containerShape: s.containerShape, thickness: s.thickness, gradientDir: s.gradientDir,
    hybrid: s.hybrid, customFormula: s.customFormula, preview: false,
    endplateMm: meshCont ? 0 : s.endplateMm,
    mmPerWc: effMm(s), // 批六：导出级同步重建与主重建同因子——漏注入会让导出后的指标面板被 legacy 因子覆写
    isoGrad: trio.isoGrad,
    ...(meshCont ? d.meshContParams(R) : {}), // 红队 A C-3：导出重建路径漏注入——竞态下屏幕 torus 保形、导出 cube 裁剪
    coloring: effectiveColoring(s),
    stress: s.stress,
    hierarchical: s.hierarchical,
    neural: s.neural,
  });
  const validResult = (r: WorkerResponse): boolean => r.type === 'result' && !!r.positions && !!r.normals && !!r.indices
    && Number.isFinite(r.vertCount) && r.vertCount > 0 && Number.isFinite(r.triCount) && r.triCount > 0;
  let res: WorkerResponse;
  try {
    res = build(trio.iso);
  } catch (err) {
    d.onWorkerError(err instanceof Error ? err.message : String(err));
    return null;
  }
  if (!validResult(res)) {
    d.onWorkerError(res.error || '高清构建结果为空网格');
    return null;
  }
  let isoSource = trio.isoSource;
  let correction: CorrectionRecord | null = null;
  if (trio.isoSource !== 'none' && trio.fix) {
    const feedback = correctionFeedback(res);
    const isoLanded = res.isoUsed != null && Math.abs(res.isoUsed - trio.iso) <= 1e-9;
    const next = secantStepIso(trio.fix, feedback, isoLanded);
    if (next === null) {
      correction = {
        attempted: false,
        reason: !isoLanded ? 'iso-not-landed' : !Number.isFinite(feedback) ? 'feedback-invalid' : 'within-tolerance',
      };
    } else {
      let res2: WorkerResponse | null = null;
      try { res2 = build(next); } catch { res2 = null; }
      const landed = !!res2 && validResult(res2) && res2.isoUsed != null && Math.abs(res2.isoUsed - next) <= 1e-9;
      if (res2 && landed && secantWins(trio.fix.target, feedback, correctionFeedback(res2), true)) {
        res = res2;
        isoSource = 'secant';
        correction = { attempted: true, improved: true, reason: 'secant-closer' };
      } else {
        correction = { attempted: true, improved: false, reason: landed ? 'secant-not-closer' : 'iso-not-landed' };
      }
    }
  }
  return { res, isoSource, correction };
}

/** 同步构建结果落到画面并缓存（先登记后挂载：applyGeometry 会立即刷新统计面板） */
function presentBuilt(s: AppState, R: number, tier: FrameTier, mmPerWc: number, built: NonNullable<ReturnType<typeof buildSettledFrame>>): AppliedFrame {
  const d = D();
  const { res } = built;
  const rec: AppliedFrame = {
    designSig: geometryStateKey(s), requestKey: buildRequestKey(s, R), resolution: R, tier,
    iso: res.isoUsed, isoSource: built.isoSource, correction: built.correction, meshClosed: res.meshClosed ?? null,
    porosityEstimate: res.porosityEstimate, meshSolidFraction: res.meshSolidFraction ?? null,
    vertCount: res.vertCount, triCount: res.triCount, mmPerWc: res.mmPerWc ?? mmPerWc,
    surfaceArea: res.surfaceArea ?? null, envelopeVolume: res.envelopeVolume ?? null, nmEdgeCount: res.nmEdgeCount ?? null,
  };
  d.presentFrame(rec, { positions: res.positions!, normals: res.normals!, indices: res.indices!, colors: res.colors ?? null });
  d.cacheFrame(rec, { positions: res.positions!, normals: res.normals!, indices: res.indices! });
  d.requestRender();
  return rec;
}

/** 使尚未完成的 Worker / WebGPU 预计算失效：否则后到的响应会用旧分辨率覆盖本次导出落在画面上的帧 */
function preemptPendingBuilds(): void {
  const d = D();
  if (d.rebuildTimer) { clearTimeout(d.rebuildTimer); d.rebuildTimer = null; }
  if (d.hdUpgradeTimer) { clearTimeout(d.hdUpgradeTimer); d.hdUpgradeTimer = null; }
  d.bridge.invalidate();
  d.activeBuild = null;
  d.buildGeneration = d.buildGeneration + 1;
  d.gpuSeq = d.gpuSeq + 1;
}

/**
 * 【第三轮 T3】确保屏幕几何是设计 s 在指定档位（R、tier）的定案帧，返回画面帧的登记。顺序：
 *  ① 画面已是同设计、不低于该档位且不低于该 R 的帧 → 直接用；
 *  ② 几何缓存里有该档定案帧（实际 R / iso / 尺度逐项核对）→ 恢复，不重算；
 *  ③ 主线程同步构建（buildSettledFrame，规则与 Worker 路径同一份）。
 * 用户显式应用的水平集结果仅在显示档保留；等待 SDF 预热后核对设计 / 容器未变。失败返回 null（已提示）。
 */
async function ensureTierFrame(s: AppState, R: number, tier: FrameTier): Promise<AppliedFrame | null> {
  const d = D();
  if (!baseGeo || !baseGeo.index) {
    flashToast('请先生成有效曲面再导出');
    return null;
  }
  const sig = geometryStateKey(s);
  const meshCont = d.meshCont;
  const mmPerWc = resolveMmPerWc(s.cellSize, s.specimenSizeMm, meshCont?.scale);
  const pending = (): boolean => d.rebuildTimer !== null || d.hdUpgradeTimer !== null || d.activeBuild !== null;
  const applied = d.appliedFrame;
  if (applied && applied.designSig === sig && frameTierRank(applied.tier) >= frameTierRank(tier)
    && applied.resolution >= R && d.lastAppliedGeometryKey === buildRequestKey(s, applied.resolution) && !pending()) {
    return applied;
  }
  // 用户显式应用的水平集结果是有意保留的派生几何：显示档直接沿用（升档重试按普通规则重建）
  if (tier !== 'export' && d.levelsetOverrideStateKey === sig) return applied;
  if (d.restoreCachedFrameAt(s, R)) return d.appliedFrame;
  // B+ 专项：导出所需 SDF 档未缓存时异步预热（流式进度经 meshcont-status 展示），就绪后继续同步导出链——
  // 此前该路径主线程同步算 SDF 是导出冻结源
  if (meshCont && !meshCont.sdfCache.has(R + 1)) {
    try { await d.meshSdfEnsure(R); } catch (e) {
      flashToast('失败：' + (e instanceof Error ? e.message : String(e)));
      return null;
    }
    if (geometryStateKey(getState()) !== sig || D().meshCont !== meshCont) {
      flashToast('设计或容器已变更，请重新导出');
      return null;
    }
  }
  preemptPendingBuilds();
  const built = buildSettledFrame(s, R, meshCont);
  if (!built) return null;
  return presentBuilt(s, R, tier, mmPerWc, built);
}

/**
 * 屏幕几何若非导出级（拖动滑块后 HD 升级未完成 / 参数已变），同步重建高清，返回 false 表示构建失败（已 toast）。
 * 配图模式与导出中心共用——两入口产物必须同为 HD 口径（figure 无 HD 锁曾致配图基于 preview 网格，2026-08-26 登记）。
 * overrideR：显式指定档位——水密级升档重试（2026-10-24 审查 #7 连带）取 32 格/周期档；分析用低分辨率档
 *（如快速可打印性审计）取低于显示档的 R。新导出代码请直接取 formalSnapshot()。
 */
export async function ensureExportGradeGeometry(s: AppState, overrideR?: number): Promise<boolean> {
  const hdR = hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize);
  const R = overrideR ?? hdR;
  if (R >= hdR) return (await ensureTierFrame(s, R, R > hdR ? 'export' : 'hd')) !== null;
  // 显式低分辨率分析帧：按同一规则同步构建并落屏；分析完成后由升档恢复同设计的高清定案帧（缓存命中即恢复）
  const d = D();
  const meshCont = d.meshCont;
  if (meshCont && !meshCont.sdfCache.has(R + 1)) {
    try { await d.meshSdfEnsure(R); } catch (e) {
      flashToast('失败：' + (e instanceof Error ? e.message : String(e)));
      return false;
    }
  }
  preemptPendingBuilds();
  const built = buildSettledFrame(s, R, meshCont);
  if (!built) return false;
  presentBuilt(s, R, 'l2', resolveMmPerWc(s.cellSize, s.specimenSizeMm, meshCont?.scale), built);
  d.scheduleHdUpgrade();
  return true;
}

/**
 * 【第三轮 T3】正式快照：显示档定案帧 → 交付门审计 → 未通过则按 32 格/周期档升档重试再审。
 * 网格交付门（2026-10-24 实用性审查 #7：网页与 CLI 同一口径）三硬指标任一非零即不交付；显示档（19+k·14）对
 * gyroid/diamond 系统性不足以产水密网格（gyroid 需 ~21+ 格/周期，R64 过/R61 拒——CLI 矩阵实证），失败先按 CLI
 * 验证过的 32 格/周期档重建再审（min 128 = BufferPool 上界）；128 帽内仍非水密 = 该设计在可达分辨率下结构性不可产。
 * 审计未通过时仍返回快照（auditPassed=false）：调用方决定拦截交付物，或按诊断导出标明读数未验收。
 */
export async function formalSnapshot(s: AppState): Promise<{ ok: true; snap: ExportSnapshot } | { ok: false; summary: string }> {
  const d = D();
  const sig = geometryStateKey(s);
  const stateJson = JSON.stringify(s);
  const container = d.meshCont;
  const hdR = hdResolution(s.type, s.structureMode, s.gradientDir, s.cellSize);
  if (!(await ensureTierFrame(s, hdR, 'hd'))) return { ok: false, summary: '导出失败：高清几何尚未就绪' };
  let audit = auditScreen();
  if (auditBad(audit)) {
    const escR = Math.min(RES_CAP_HD, Math.max(hdR, s.cellSize * EXPORT_ESCALATE_PER_PERIOD));
    if (escR > hdR && await ensureTierFrame(s, escR, 'export')) audit = auditScreen();
  }
  const frame = d.appliedFrame;
  const geo = baseGeo;
  if (!frame || !geo?.index) return { ok: false, summary: '导出失败：导出级几何不可用' };
  const generation = d.buildGeneration;
  const stale = (): boolean => {
    const n = getState();
    return D().appliedFrame !== frame || baseGeo !== geo || D().buildGeneration !== generation || D().meshContPending
      || geometryStateKey(n) !== sig || JSON.stringify(n) !== stateJson || D().meshCont !== container;
  };
  if (stale()) return { ok: false, summary: '设计或几何已变更，请重新导出' };
  d.noteAudit(sig, auditBad(audit) ? 'failed' : 'passed', frame.tier, frame.resolution);
  const positions = geo.attributes.position.array as Float32Array;
  const snap: ExportSnapshot = {
    sig, stateJson, container, frame,
    positions,
    normals: geo.attributes.normal?.array as Float32Array | undefined,
    indices: geo.index.array as Uint32Array,
    colors: (geo.getAttribute('color')?.array as Float32Array | undefined) ?? null,
    meshHash: hashArray(positions),
    audit,
    auditPassed: !auditBad(audit),
    escalated: frame.resolution > hdR,
    metrics: frame.surfaceArea != null && frame.envelopeVolume != null
      ? computePhysicsMetrics(s.type, frame.porosityEstimate, frame.surfaceArea, frame.envelopeVolume, s.material, s.structureMode)
      : null,
    validity: validityOf(audit),
    stale,
  };
  return { ok: true, snap };
}

/** 供 JSON 侧车 / BibTeX / 配图元数据的网格来源记录（与清单 modelProvenance 同源） */
export function meshProvenanceOf(s: AppState, snap: ExportSnapshot): MeshProvenance {
  const fr = snap.frame;
  return {
    resolution: fr.resolution, isoUsed: fr.iso, isoSource: fr.isoSource, correction: fr.correction,
    meshClosed: fr.meshClosed, meshHash: snap.meshHash, mmPerWc: fr.mmPerWc,
    porosityTarget: s.porosity / 100, porosityMesh: fr.porosityEstimate, solidFractionMesh: fr.meshSolidFraction,
    surfaceAreaMm2: fr.surfaceArea, envelopeVolumeMm3: fr.envelopeVolume,
    audit: snap.audit, auditPassed: snap.auditPassed, escalated: snap.escalated,
    validity: snap.validity, units: METRIC_UNITS,
    // 外部容器：原文件不随文件保存，复现须重新上传同一文件（禁止伪造可完整恢复的分享链接）
    container: snap.container ? {
      source: 'external-stl', file: snap.container.name, fingerprint: snap.container.hash, extentsMm: snap.container.extents,
      volumeMm3: snap.container.volumePhys * Math.pow(snap.container.scale, 3),
    } : null,
  };
}

/**
 * 网格交付门未通过：拦截并展示三段式卡片（拦截卡）。返回摘要（NL / 调用方回读）。
 * 拦截卡文案与动作不变；json / bibtex / 配图不走此处（诊断导出，读数标未验收）。
 */
function blockDeliveryExport(fmt: string, s: AppState, a7: MeshAudit): string {
  const d = D();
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
  return msg;
}

// ── 论文配图模式 ─────────────────────────────────────────────
export async function enterFigureMode(): Promise<void> {
  const d = D();
  // 红队 A F4 防重入：await 间隙（SDF 预热可达数秒）二次点击会并发两份下载且 saved 捕获错误相机
  const figBtn = document.getElementById('btn-figure') as HTMLButtonElement | null;
  if (figBtn?.disabled) return;
  if (figBtn) figBtn.disabled = true;
  const s = getState();
  // 【2026-12-20 第三轮 T3】配图与导出中心共用正式快照（同一套构建 / 升档 / 审计 / 结果选择）：
  // 此前配图只确保显示档、不过交付门，sidecar 读数与交付包可能取自不同网格。
  // 审计未通过时仍出图，但 PNG 元数据与 sidecar 标明读数未验收（诊断导出）。
  const r = await formalSnapshot(s);
  if (!r.ok) { flashToast(r.summary); if (figBtn) figBtn.disabled = false; return; }
  const { snap } = r;
  const prov = meshProvenanceOf(s, snap);
  const expFig = await d.loadExport();
  if (snap.stale()) { flashToast('设计或几何已变更，请重新导出配图'); if (figBtn) figBtn.disabled = false; return; }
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
    const restore = () => {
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
    };
    // 截屏前再核对版本：等待期间改参 / 换容器则不出图（避免图与元数据属于不同设计）
    if (snap.stale()) { flashToast('设计或几何已变更，请重新导出配图'); restore(); return; }
    d.ctx.composer.render();
    // 导出 PNG：嵌入 tEXt 元数据（R / iso / 几何标识 / 有效性），像素数据不动
    const rawBlob = await new Promise<Blob | null>((resolve) => d.ctx.renderer.domElement.toBlob(resolve, 'image/png'));
    if (!rawBlob) { flashToast('配图导出失败：画布编码为空'); restore(); return; }
    if (snap.stale()) { flashToast('设计或几何已变更，请重新导出配图'); restore(); return; }
    const png = pngInsertText(new Uint8Array(await rawBlob.arrayBuffer()), {
      Software: 'TPMS Explorer v1.4.0',
      Description: `TPMS ${s.type} target ${s.porosity}% | R${snap.frame.resolution} iso ${snap.frame.iso} | ${snap.validity.status}`,
      'Mesh.Resolution': String(snap.frame.resolution),
      'Mesh.Iso': String(snap.frame.iso),
      'Mesh.Hash': snap.meshHash,
      'Mesh.Validity': snap.validity.status,
      'Mesh.Units': 'mm',
    });
    const pngUrl = URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' }));
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = `tpms-figure-${s.type}-p${s.porosity}-c${s.cellSize}-${Date.now()}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(pngUrl), 10_000);

    // 导出 JSON sidecar：读数取自同一正式快照（与交付包 / JSON 导出同源）
    const json = expFig.generateJSONSidecar(s, snap.metrics, snap.meshHash, { resolution: snap.frame.resolution, isoUsed: snap.frame.iso }, buildShareURL(), prov);
    downloadBlob(new Blob([json], { type: 'application/json' }), `tpms-figure-${s.type}-p${s.porosity}-${Date.now()}.json`);
    if (!snap.auditPassed) flashToast(`配图已导出（诊断）：网格未通过水密审计，元数据与 sidecar 已标读数未验收（开放边 ${snap.audit.openEdges}、非流形边 ${snap.audit.nonManifoldEdges}、退化面 ${snap.audit.degenTris}）`);

    setTimeout(restore, 300);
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
/** exact 解析求根适用判据：纯 solid_network + 无修饰 + 无外部容器（主重建 L2 / HD 升档 / 导出侧共用单源） */
export function isExactCapable(s: AppState, hasContainer: boolean): boolean {
  return s.structureMode === 'solid_network'
    && !s.isoGrad.enabled
    && !s.hybrid.enabled
    && !s.neural.enabled
    && !s.hierarchical.enabled
    && (s.stress?.preset === undefined || s.stress.preset === 'none')
    && s.type !== 'custom'
    && !hasContainer;
}
export function resolveExportPorosity(s: AppState): { iso: number; targetPorosity: number | undefined } {
  const d = D();
  const exactCapable = isExactCapable(s, !!d.meshCont);
  if (exactCapable) {
    // 【2026-12-20 第三轮 T3】只取解析 iso*：割线量是「实测反馈所在 R」的离散误差补偿，不得跨 R 复用
    //（此前复用界面最后一次 exact 帧的 iso——取到 HD 档校正 iso 用到 R128 交付帧会过校正，且是否取到
    // 校正值随导出时机而变）。各档位（L2 / HD / 导出升档）的校正一律按自己的 R 决定，见 resolveTierIso。
    try {
      const f = getTpmsFunction(s.type, s.customFormula || undefined);
      const { iso } = solveIsoAnalytic(f as (x: number, y: number, z: number, w: number[] | readonly number[]) => number, s.porosity / 100, s.weights, undefined, `ui:${s.type}:${s.customFormula || ''}`);
      return { iso, targetPorosity: undefined };
    } catch { /* fall through */ }
  }
  return { iso: baseIso(s), targetPorosity: s.porosity / 100 };
}

/**
 * 【2026-12-20 第三轮 T3】档位请求的 iso 口径（Worker 异步路径与主线程同步路径共用单源）。
 * exact（完整构建且 isExactCapable）⇒ 解析 iso* 并登记待校正参数；其余走 resolveBuildTrio
 *（渐变 / 体素二分 / 混合 / 外部容器……），isoSource = 'none'，不进入割线校正。
 */
export function resolveTierIso(s: AppState, hasContainer: boolean, exact: boolean): {
  iso: number; targetPorosity: number | undefined; isoGrad: import('../core/iso-grad').IsoGradSpec | undefined;
  isoSource: IsoSource; fix: SecantFix | undefined;
} {
  const trio = resolveBuildTrio(s);
  const out = {
    iso: trio.iso, targetPorosity: trio.targetPorosity, isoGrad: trio.isoGrad,
    isoSource: 'none' as IsoSource, fix: undefined as SecantFix | undefined,
  };
  if (!exact || !isExactCapable(s, hasContainer)) return out;
  try {
    const fExact = getTpmsFunction(s.type, s.customFormula || undefined);
    const { iso, slope, band } = solveIsoAnalytic(fExact as (x: number, y: number, z: number, w: number[] | readonly number[]) => number, s.porosity / 100, s.weights, undefined, `ui:${s.type}:${s.customFormula || ''}`);
    return { iso, targetPorosity: undefined, isoGrad: undefined, isoSource: 'analytic', fix: { target: s.porosity / 100, slope, band, iso } };
  } catch {
    return out; // 解析求根失败回退体素二分（保持可构建）
  }
}

/** 设计文件对象构造（审查 #8：导出「设计文件」与「交付包」共用同一真源） */
export function buildDesignFile(s: AppState): Record<string, unknown> {
  return {
    format: 'tpms-design/1.0',
    platform: 'TPMS Explorer v1.4.0',
    savedAt: new Date().toISOString(),
    shareUrl: buildShareURL(),
    formula: s.customFormula,
    state: s,
    notCaptured: [
      ...(D().meshCont ? ['customContainerStl：自定义容器 STL 原文件不在设计文件内——导入后需重新上传容器'] : []),
      'radialGradPanel / regionPanel：径向梯度与分区面板属一次性管线设计，参数不进入 AppState/本文件（其导出走面板自身 STL 出口）',
    ],
    // 【第三轮 T3】纯参数保存：不含网格与验收读数，不得被当作已验收网格
    validity: { status: 'design-only', label: '仅设计参数', note: '本文件只保存设计参数，不含网格与验收读数；读数以交付包 manifest.json / JSON 侧车为准' },
    importHint: '工程版工具栏「导入设计」按钮选择本文件；或直接打开 shareUrl',
  };
}

/** 统一导出分发：根据格式调用对应导出器 */
export async function handleExport(fmt: string | null): Promise<void> {
  if (!fmt) return;
  await handleExportInner(fmt);
}

/** 引用界面网格读数的正式导出格式：一律先取正式快照（构建 / 升档 / 审计 / 结果选择共用一套规则） */
const FORMAL_FORMATS = new Set(['stl', 'vtk', 'cfdstl', 'glb', '3mf', 'gcode', 'pkg', 'json', 'bibtex']);
/** 网格交付物：交付门审计未通过即拦截、不产出文件。json / bibtex / 配图为诊断导出——仍可导出，但读数标明未验收 */
const DELIVERY_FORMATS = new Set(['stl', 'vtk', 'cfdstl', 'glb', '3mf', 'gcode', 'pkg']);

export async function handleExportInner(fmt: string): Promise<{ ok: boolean; verifyFail?: boolean; filename?: string; summary: string }> {
  const d = D();
  const s = getState();
  const base = `tpms-${s.type}-p${s.porosity}-${s.structureMode}`;
  let exportedFile = `${base}.${fmt}`;
  let snap: ExportSnapshot | null = null;
  const exp = await d.loadExport();
  const meshCont = d.meshCont;
  // 【2026-12-20 第三轮 T3】正式快照：引用界面网格读数的导出（含此前不经审计、直接取画面帧的 JSON / BibTeX）
  // 一律先取 formalSnapshot——显示档定案帧 → 交付门审计 → 升档重试再审。首个 JSON 与其后的 ZIP / STL 取同一网格，
  // 不依赖先点 ZIP。
  if (FORMAL_FORMATS.has(fmt)) {
    const r = await formalSnapshot(s);
    if (!r.ok) return { ok: false, summary: r.summary };
    snap = r.snap;
    // 网格交付物（2026-10-24 实用性审查 #7：网页与 CLI 同一口径）：三硬指标任一非零即硬拒，不触发下载
    if (!snap.auditPassed && DELIVERY_FORMATS.has(fmt)) {
      return { ok: false, verifyFail: true, summary: blockDeliveryExport(fmt, s, snap.audit) };
    }
  }
  // 【2026-12-20 第三轮】导出顶点的 wc→mm 因子单一入口：外部容器 = domain.scale/π（此前直接乘 domain.scale，
  // 20 mm 立方壳导出成 63 mm），内建容器 = 显式总宽 / legacy。所有格式分支共用这一个值。
  const mmPerWc = snap?.frame.mmPerWc ?? resolveMmPerWc(s.cellSize, s.specimenSizeMm, meshCont?.scale);
  const gcodeMod = fmt === 'gcode' ? await d.loadGcode() : null;
  if (snap?.stale()) return { ok: false, summary: '设计或几何已变更，请重新导出' };
  /** 正式导出分支取快照（只有 FORMAL_FORMATS 会被路由进来） */
  const need = (): ExportSnapshot => { if (!snap) throw new Error('导出快照缺失'); return snap; };
  /** 诊断导出（审计未通过）：提示读数未验收，覆盖通用成功提示 */
  let toast: string | null = null;
  const noteValidity = (sn: ExportSnapshot): void => {
    if (!sn.auditPassed) {
      toast = `诊断导出：网格未通过水密审计（开放边 ${sn.audit.openEdges}、非流形边 ${sn.audit.nonManifoldEdges}、退化面 ${sn.audit.degenTris}），读数已标未验收`;
    }
  };
  try {
    switch (fmt) {
      case 'stl': {
        // 与 btn-stl 工具栏入口共用同一 mm 缩放（wc 域 ±π → cellSize mm），两入口产物必须一致
        const sn = need();
        exportedFile = `${base}.stl`;
        exp.exportBinarySTL(sn.positions, sn.indices, exportedFile, mmPerWc, sn.normals);
        break;
      }
      case 'vtk': {
        const sn = need();
        exportedFile = `${base}.vtk`;
        exp.exportVTK(sn.positions, sn.indices, exportedFile, mmPerWc, sn.normals);
        break;
      }
      case 'glb': {
        // 彩色 GLB：携带当前顶点色（着色模式开启时）+ mm 缩放，COLOR_0 Float32
        const sn = need();
        exportedFile = `${base}.glb`;
        exp.exportGLB(sn.positions, sn.normals, sn.indices, sn.colors, exportedFile, mmPerWc, { type: s.type, mode: s.structureMode, porosityPct: s.porosity });
        break;
      }
      case '3mf': {
        // 工业格式：mm 尺度 + 端板/构型元数据（切片机可读自定义 metadata）
        const sn = need();
        exportedFile = `${base}.3mf`;
        exp.export3MF(sn.positions, sn.indices, exportedFile, mmPerWc, {
          configName: base, porosity: s.porosity, endplateMm: s.endplateMm, structureMode: s.structureMode,
        });
        break;
      }
      case 'gcode': {
        // 原生切片引擎直出（诚实边界：单壁轮廓 + 扫描线填充，非工业全特征切片器）
        const sn = need();
        const gPos = sn.positions;
        const gIdx = sn.indices;
        const gScale = mmPerWc;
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
        const sliced = gcodeMod!.sliceMesh(mm, gIdx, (gIdx.length / 3) | 0, gOpts);
        const g = gcodeMod!.compileGcode(sliced.layers, sliced.modelVolumeMm3, gOpts);
        downloadText(g.gcode, `${base}.gcode`, 'text/plain');
        flashToast(`G-code ${g.layerCount} 层 · 体积偏差 ${(g.volumeError * 100).toFixed(1)}%（单壁固有 10–20%）· L${gOpts.layerHeightMm} · ${gOpts.printerPreset}`);
        break;
      }
      case 'cfdstl': {
        // CFD Multi-Patch：与 binary 同一缠绕定向约定 + mm 缩放，OpenFOAM 分块边界
        // （成功提示由函数末尾的通用 toast 统一给出，此处不再叠加）
        const sn = need();
        exp.exportMultiSolidSTL(sn.positions, sn.indices, `${base}-cfd.stl`, mmPerWc, sn.normals);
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
        // 【第三轮 T4】尺度同其余导出分支取 mmPerWc：RVE 盒 = wc 域全宽（2π·mm/wc，含全部周期）。此前恒取 effMm（周期数
        // 口径）——外部容器下 RVE 单胞仍按「显式总宽 ÷ 周期」或 1 mm 导出：20 mm 壳、4 周期的单胞 5.263 mm 被导成 2.5 mm 或 1 mm
        const scaleRve = mmPerWc;
        const rveRes = buildSurface({
          type: s.type, iso: rvePoro.iso, periods: s.cellSize, resolution: rveR,
          targetPorosity: rvePoro.targetPorosity as number, weights: s.weights, structureMode: s.structureMode,
          containerShape: 'cube', thickness: s.thickness, gradientDir: s.gradientDir,
          hybrid: { ...s.hybrid, enabled: false }, customFormula: s.customFormula,
          preview: false, periodicRve: true,
          mmPerWc: scaleRve,
        });
        if (rveRes.type !== 'result' || rveRes.vertCount === 0 || !rveRes.pbcPairs) {
          const msg = '周期性 RVE 构建失败：当前参数无有效周期曲面';
          flashToast(msg);
          return { ok: false, summary: msg };
        }
        exportedFile = `${base}-pbc-rve.stl`;
        exp.exportBinarySTL(rveRes.positions!, rveRes.indices!, exportedFile, scaleRve, rveRes.normals);
        const sidecar = {
          format: 'tpms-pbc-rve/1.0',
          unit: 'millimeter',
          note: 'STL 为开放缝合网格：全部开放边躺在单胞六面 (±L/2) 上，±L 配对面由 PBC 方程缝合；3×3×3 平铺内部 100% 水密',
          // 尺度披露：盒边长 = 2π·mm/wc（= wc 域全宽，含全部周期），单胞 = 盒边长 ÷ 周期；外部容器时 mm/wc 取自容器原文件
          params: {
            type: s.type, structureMode: s.structureMode, periods: s.cellSize, resolution: rveR, targetPorosity: s.porosity / 100,
            mmPerWc: scaleRve, boxSizeMm: 2 * Math.PI * scaleRve, cellSizeMm: (2 * Math.PI * scaleRve) / s.cellSize,
            scaleSource: meshCont ? 'external-stl-container' : s.specimenSizeMm != null ? 'specimen-size' : 'periods-convention',
          },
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
        // 【第三轮 T4】脚本按总宽重建未裁剪的立方 / 圆柱域场（不含外部容器裁剪）：外部容器下重建结果与屏幕 / 交付几何不符——fail-closed
        if (meshCont) {
          const msg = '外部 STL 容器暂不支持脚本导出（脚本重建的是未裁剪的立方 / 圆柱域场）——请先移除容器';
          flashToast(msg);
          return { ok: false, summary: msg };
        }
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
        // 【第三轮 T3】JSON / BibTeX 与交付包 / 配图同一正式快照（读数可追溯到同一网格）；审计未通过 = 诊断导出
        const sn = need();
        exportedFile = `${base}.bib`;
        downloadText(exp.generateBibTeX(s, sn.metrics, sn.meshHash, buildShareURL(), meshProvenanceOf(s, sn)), exportedFile, 'text/plain');
        noteValidity(sn);
        break;
      }
      case 'json': {
        const sn = need();
        exportedFile = `${base}.json`;
        downloadText(exp.generateJSONSidecar(s, sn.metrics, sn.meshHash, { resolution: sn.frame.resolution, isoUsed: sn.frame.iso }, buildShareURL(), meshProvenanceOf(s, sn)), exportedFile, 'application/json');
        noteValidity(sn);
        break;
      }
      case 'design': {
        exportedFile = `tpms-design-${s.type}-p${s.porosity}.json`;
        downloadText(JSON.stringify(buildDesignFile(s), null, 2), exportedFile, 'application/json');
        break;
      }
      case 'pkg': {
        const sn = need();
        // 【交付包 v1.0】（2026-10-24 审查"完整交付包"方向首档）：一份 ZIP = 完整设计
        // （design.json，可经「导入设计」恢复=换电脑可复现）+ 水密 STL（needGeo 门+升档
        // 已过）+ manifest 哈希链（尺寸契约/水密审计实测值/模型口径/逐文件 sha256 前 16
        // ——每个结果追到输入与版本）。文件名带时间戳：同名导出不混淆另一设计。
        if (!sn.auditPassed) throw new Error('当前网格未通过水密审计');
        if (sn.stale()) throw new Error('设计或网格已变更，请重新导出交付包');
        const designText = JSON.stringify(buildDesignFile(s), null, 2);
        const stlBuf = exp.buildBinarySTL(sn.positions, sn.indices, mmPerWc, sn.normals);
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
        const fr = sn.frame;
        const manifestBase = {
          format: 'tpms-delivery/1.0',
          platform: 'TPMS Explorer v1.4.0',
          savedAt: new Date().toISOString(),
          sizeContract: (() => {
            // 外部容器：几何按原文件毫米尺度换算。wc 域全宽 = 2d（容器最长轴占其中 0.95），
            // 单胞 = wc 域全宽 ÷ 周期；容器自身外形尺寸另列在 container 段（不把顶点拉伸到盒边）。
            const domainWidth = 2 * Math.PI * mmPerWc;
            return {
              totalWidthMm: meshCont ? null : effWidthMm(s),
              periods: s.cellSize,
              cellSizeMm: meshCont ? domainWidth / s.cellSize : effWidthMm(s) / s.cellSize,
              domainWidthMm: meshCont ? domainWidth : effWidthMm(s),
              mmPerWc,
              convention: meshCont
                ? `外部 STL 容器口径：几何按容器原文件毫米尺度换算（mm/wc = domain.scale/π = ${mmPerWc.toFixed(6)}）；wc 域全宽 ${domainWidth.toFixed(4)} mm，单胞 = wc 域全宽 ÷ 周期 = ${(domainWidth / s.cellSize).toFixed(4)} mm；容器原文件外形 ${meshCont.extents.map((v) => v.toFixed(3)).join(' × ')} mm`
                : s.specimenSizeMm != null
                  ? `UI 显式总宽：总宽=${effWidthMm(s)} mm，单胞=总宽÷周期=${(effWidthMm(s) / s.cellSize).toFixed(3)} mm（Pareto 候选、逆设计最优解与场景向导采用时写入：周期数 × 单胞 mm；界面亦可手动填写）`
                  : 'UI「1 周期=1mm」：总宽=周期数 mm，单胞恒 1mm（派生=总宽÷周期）；「结构参数→试样总宽」可设任意总宽',
            };
          })(),
          // 【2026-12-20 第三轮】外部容器追溯段：原文件不在包内，复现需重新上传同一文件（按指纹核对）
          container: meshCont ? {
            source: 'external-stl',
            file: meshCont.name,
            fingerprint: meshCont.hash,
            extentsMm: meshCont.extents,
            centerMm: meshCont.center,
            volumeMm3: meshCont.volumePhys * Math.pow(meshCont.scale, 3),
            mmPerPhys: meshCont.scale,
            mmPerWc,
            note: '外部 STL 容器原文件不在交付包内；复现须重新上传同一文件（fingerprint 为原文件字节内容指纹）。几何按原文件毫米尺度导出，容器中心偏移不参与归一化几何',
          } : null,
          meshAudit: { openEdges: sn.audit.openEdges, nonManifoldEdges: sn.audit.nonManifoldEdges, degenTris: sn.audit.degenTris, note: '交付门=与 CLI 同口径，任一非零不交付（此包已通过）' },
          // 【2026-12-20 第三轮 T3】模型口径取自正式快照：与 JSON 侧车 / BibTeX / 配图同一套构建、升档、审计与结果选择
          modelProvenance: {
            type: s.type, structureMode: s.structureMode, containerShape: s.containerShape,
            material: s.material, resolution: fr.resolution, isoUsed: fr.iso,
            exactSolver: fr.isoSource !== 'none', meshHash: sn.meshHash,
            // 读数可追溯字段：目标值 / 网格值 / 单位 / iso 来源与校正 / 闭合性 / 有效性
            porosityTarget: s.porosity / 100,
            porosityMesh: fr.porosityEstimate,
            solidFractionMesh: fr.meshSolidFraction,
            isoSource: fr.isoSource,
            correction: fr.correction,
            meshClosed: fr.meshClosed,
            escalated: sn.escalated,
            units: METRIC_UNITS,
            validity: sn.validity,
            metrics: sn.metrics ? {
              svRatio: sn.metrics.svRatio, gibsonAshbyE: sn.metrics.gibsonAshbyE,
              C1: sn.metrics.C1, permeability_mm2: sn.metrics.permeability,
            } : null,
            note: 'metrics=Gibson-Ashby 网格标定口径（gibson-ashby.ts）；inverse-design 文献带口径不同源（差~27%，2026-10-02 勘正在案）',
          },
          importHint: 'design.json 经工程版工具栏「导入设计」恢复（或打开其中 shareUrl）',
        };
        const [shaDesign, shaStl] = await Promise.all([sha16(designBytes), sha16(stlBytes)]);
        if (sn.stale()) throw new Error('校验期间设计或网格已变更，请重新导出交付包');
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
    flashToast(toast ?? `已导出 ${fmt.toUpperCase()}`);
    d.taskFlow.exportSig = snap?.sig ?? geometryStateKey(s);
    d.refreshTaskFlow();
    return { ok: true, filename: exportedFile, summary: `已导出 ${exportedFile}（${fmt.toUpperCase()}）` };
  } catch (err) {
    const msg = '导出失败：' + (err instanceof Error ? err.message : String(err));
    flashToast(msg);
    return { ok: false, summary: msg };
  }
}
