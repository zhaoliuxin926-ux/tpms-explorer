/**
 * agent-controller.ts — AI 设计助手 / NL 对话 / LLM Agent 工具面（M2 解耦，原 main.ts 行块搬运）
 * main.ts 内部依赖经 AgentDeps 注入；其余直接 import。
 */
import type { AppState, PhysicsMetrics, WorkerResponse } from '../types';
import type { ThreeContext } from '../three-setup';
import type { NLIntent } from '../core/nl-agent';
import type { ToolImpl, ToolExecResult } from '../core/agent-run';
import type { AgentCfg } from '../core/llm-provider-browser';
import type { BridgeResult } from '../core/iframe-bridge';
import type { AppStatePatch } from '../state';
import { getState, setState } from '../state';
import { VALID } from '../url-params';
import { baseGeo } from '../core/app-context';
import { parseNL } from '../core/nl-agent';
import { runAgent } from '../core/agent-run';
import { agentListExec, agentEstimateExec, agentParetoExec, resolveScenarioPreset } from '../core/agent-tools-shared';
import { serveBridge } from '../core/iframe-bridge';
import {
  createBrowserProvider, loadAgentCfg, saveAgentCfg, getByoKey, setByoKey,
  BrowserLlmError, DEFAULT_ENDPOINTS, DEFAULT_MODELS,
} from '../core/llm-provider-browser';
import { ensureExportGradeGeometry, voxelUnsupportedReasons, handleExportInner, formalSnapshot } from './export-controller';
import { updateBadges } from '../ui-helpers';
import { BASE_MODULUS, computePhysicsMetrics, estimateAnisotropicStiffness, BASE_YIELD_STRENGTH } from '../physics/gibson-ashby';
import { getTpmsFunction } from '../core/tpms-functions';
import { auditMeshIndices } from '../core/mesh-audit';
import { effMm, effWidthMm, geometryStateKey, buildRequestKey } from '../core/state-helpers';
import { DISPLAY_SCALE, hdResolution, resolveMmPerWc } from '../core/units';
import { analyzeTortuosity3D } from '../physics/tortuosity';
import { computeCrush, computeModal } from '../physics/impact-energy';
import { buildSurface } from '../geometry/surface-nets';
import { baseIso } from '../export/vti-field';
import { runCompressionDigitalTwinAsync, runLevelSetAsync } from '../worker/heavy-sim-bridge';
import * as THREE from 'three';
import { DEFAULT_STATE } from '../types';
import type { PhononicResult } from '../physics/phononic-bandgap';
import type { SectionAnalysisParams } from '../physics/percolation-analysis';
import { analyticFieldValue, isSolidAt } from '../physics/percolation-analysis';
import { sampleCoolWarmInto } from '../geometry/vertex-coloring';
import { voxelizeCurrentTPMS, runPlasticityDemo } from './sim-controller';

/** Agent/NL 所需宿主依赖（main.ts 注入） */
export interface AgentDeps {
  syncUI(s: AppState): void;
  scheduleRebuild(preview: boolean, skipHistory?: boolean): void;
  rebuild(preview: boolean, waitForResult?: boolean): {
    fromCache: boolean;
    completion?: Promise<WorkerResponse>;
  };
  applyGeometry(
    positions: Float32Array,
    normals: Float32Array,
    indices: Uint32Array,
    vertCount: number,
    faceCount: number,
    colors?: Float32Array | null,
  ): void;
  requestRender(): void;
  get ctx(): ThreeContext;
  get meshCont(): {
    ab: ArrayBuffer;
    sdfCache: Map<number, Float32Array>;
    blend: number;
    name: string;
    scale: number;
    tris: number;
    volumePhys: number;
  } | null;
  meshContParams(R: number): { containerMeshSdf?: Float32Array; containerBlend?: number; containerVolumePhys?: number };
  loadExport(): Promise<typeof import('../export')>;
  loadLevelSet(): Promise<typeof import('../core/levelset-optimizer')>;
  loadHomogenization(): Promise<typeof import('../physics/homogenization')>;
  loadDigitalTwin(): Promise<typeof import('../physics/digital-twin-compression')>;
  loadLpbf(): Promise<typeof import('../physics/lpbf-thermo-mechanical')>;
  loadYieldSurface(): Promise<typeof import('../physics/yield-surface')>;
  loadPhononic(): Promise<typeof import('../physics/phononic-bandgap')>;
  loadTissue(): Promise<typeof import('../physics/tissue-growth')>;
  loadPlasticityColor(): Promise<typeof import('../physics/gpu-plasticity-webgpu')>;
  sanitizeDesignState(raw: unknown): AppStatePatch;
  get lastBuildResolution(): number;
  set lastBuildResolution(v: number);
  get lastPorosityEstimate(): number;
  set lastPorosityEstimate(v: number);
  get lastMeshSolidFraction(): number | null;
  set lastMeshSolidFraction(v: number | null);
  get lastIsoUsed(): number;
  set lastIsoUsed(v: number);
  get lastPhysicsMetrics(): PhysicsMetrics | null;
  set lastPhysicsMetrics(v: PhysicsMetrics | null);
  get lastAppliedGeometryKey(): string | null;
  set lastAppliedGeometryKey(v: string | null);
  get lastMicroTort(): string | null;
  set lastMicroTort(v: string | null);
  get lastMicroStiff(): string | null;
  set lastMicroStiff(v: string | null);
  get lastImpactStats(): { peakG: number; ms: number; energy: number } | null;
  set lastImpactStats(v: { peakG: number; ms: number; energy: number } | null);
  get meshFill(): THREE.Mesh | null;
  set meshFill(v: THREE.Mesh | null);
  get rebuildTimer(): ReturnType<typeof setTimeout> | null;
  set rebuildTimer(v: ReturnType<typeof setTimeout> | null);
  get hdUpgradeTimer(): ReturnType<typeof setTimeout> | null;
  set hdUpgradeTimer(v: ReturnType<typeof setTimeout> | null);
  get microTimer(): ReturnType<typeof setTimeout> | null;
  set microTimer(v: ReturnType<typeof setTimeout> | null);
  get levelsetOverrideStateKey(): string | null;
  set levelsetOverrideStateKey(v: string | null);
  get bridge(): { invalidate(): void };
  scheduleHdUpgrade(): void;
}

let deps: AgentDeps | null = null;
function D(): AgentDeps {
  if (!deps) throw new Error('agent-controller not registered');
  return deps;
}

// ── 共享等待器与 NL 状态（重建完成回执；export-controller.awaitNextRebuild 同源）──
const NL_LOG_KEY = 'tpms.nl.log';
let nlPendingExport: { fmt: 'stl' | '3mf'; name?: string } | null = null;
let nlRebuildPending = false;
let nlRebuildWaiters: Array<() => void> = [];

export function notifyRebuildDone(): void {
  const w = nlRebuildWaiters;
  nlRebuildWaiters = [];
  for (const r of w) r();
}
export function awaitNextRebuild(timeoutMs = 120_000): Promise<boolean> {
  return new Promise((resolve) => {
    const t = window.setTimeout(() => {
      nlRebuildWaiters = nlRebuildWaiters.filter((r) => r !== wake);
      resolve(false);
    }, timeoutMs);
    const wake = () => { window.clearTimeout(t); resolve(true); };
    nlRebuildWaiters.push(wake);
  });
}
export function isNlRebuildPending(): boolean { return nlRebuildPending; }
export function setNlRebuildPending(v: boolean): void { nlRebuildPending = v; }
function pathTicks(res: PhononicResult): { label: string; x: number }[] {
  const xMax = res.pathX[res.pathX.length - 1] || 1;
  return res.ticks.map((t) => ({ label: t.label, x: t.x / xMax }));
}

/** 注册宿主依赖并接线 NL/Agent UI。main.ts 在初始化末尾调用。 */
export function bindAgentController(d: AgentDeps): void {
  deps = d;
  wireNLChat();
  wireAgentCfgUi();
}
export function nlAppend(text: string): void {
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
  const { exportBinarySTL, export3MF } = await D().loadExport();
  const sNow = getState();
  const base = nameOverride?.replace(/\.(stl|3mf)$/i, '') ?? `tpms-${sNow.type}-p${sNow.porosity}`;
  // 【2026-12-20 第三轮 T3】NL 助手导出与导出中心同一正式快照（显示档定案帧 → 交付门审计 → 升档重试再审）；
  // 此前直接取画面帧审计、不升档也不重建（预览 / L2 帧都可能被交付），与导出中心不是同一套规则
  const r = await formalSnapshot(sNow);
  if (!r.ok) throw new Error(r.summary);
  const { snap } = r;
  if (!snap.auditPassed) {
    throw new Error(`网格未通过水密审计（开放边=${snap.audit.openEdges} 非流形边=${snap.audit.nonManifoldEdges} 退化面=${snap.audit.degenTris}）——不导出（与 CLI/导出中心同口径，已含 32 格/周期升档重试）。建议：降低周期数/孔隙率后重试`);
  }
  if (snap.stale()) throw new Error('设计或几何已变更，请重新导出');
  // wc→mm 因子取自快照帧（外部容器 = domain.scale/π；此前直接乘 domain.scale，20 mm 容器导出成 63 mm）
  const scale = snap.frame.mmPerWc ?? resolveMmPerWc(sNow.cellSize, sNow.specimenSizeMm, snap.container?.scale);
  if (fmt === 'stl') exportBinarySTL(snap.positions, snap.indices, `${base}.stl`, scale);
  else export3MF(snap.positions, snap.indices, `${base}.3mf`, scale, { configName: base, porosity: sNow.porosity, endplateMm: sNow.endplateMm, structureMode: sNow.structureMode });
  nlAppend(`助手：已导出 ${base}.${fmt} ✓（R${snap.frame.resolution}，交付门审计通过）`);
}

/** 重建完成后若挂起 NL 导出则执行（缓存路径与 worker 路径都会调用） */
export function runPendingNLExport(): void {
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
    // 与族按钮/滑块等路径的 setState→D().syncUI→updateBadges 统一模式对齐
    D().syncUI(sNew);
    updateBadges(sNew.type, sNew.model, sNew.material, sNew.structureMode);
    D().scheduleRebuild(false);
    nlBuildStart();          // restore 路径同挂重建指示（与 patches 路径对称；缓存命中时 Done 为 no-op）
    D().scheduleHdUpgrade();
    nlAppend('助手：已恢复默认参数 ✓');
  } else if (Object.keys(patches).length > 0) {
    setState(patches);
    const sNew = getState();
    D().syncUI(sNew);
    updateBadges(sNew.type, sNew.model, sNew.material, sNew.structureMode);
    D().scheduleRebuild(false);   // 关键：NL 改参必须触发重建（曾缺失 → 视图不更新、导出旧几何）
    nlRebuildPending = true;
    nlBuildStart();
    D().scheduleHdUpgrade();      // 与滑块 change 路径同参：松手/应用后升级全高清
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

/** Agent 写态工具执行体（主壳直接执行；harness 壳经 iframe-D().bridge 驱动同一对函数——双壳单源） */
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
  D().syncUI(sNew);
  updateBadges(sNew.type, sNew.model, sNew.material, sNew.structureMode);
  const fastScreen = args.fastScreen === true;
  D().scheduleRebuild(fastScreen);
  nlRebuildPending = true;
  if (!fastScreen) D().scheduleHdUpgrade();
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
  const exp = await D().loadExport();
  const vox = exp.buildVoxelModel({
    type: s.type, periods: s.cellSize, weights: s.weights,
    structureMode: s.structureMode, containerShape: s.containerShape,
    thickness: s.thickness, targetPorosity: s.porosity / 100, iso: 0,
    customFormula: s.customFormula, stress: s.stress,
  }, Rmfg);
  const hMm = vox.hWc * effMm(s);
  const { auditManufacturing } = await import('../physics/manufacturing-audit');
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
    { const _t = D().rebuildTimer; if (_t) { clearTimeout(_t); D().rebuildTimer = null; } }
    { const _t = D().hdUpgradeTimer; if (_t) { clearTimeout(_t); D().hdUpgradeTimer = null; } }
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
    D().syncUI(sApplied);
    updateBadges(sApplied.type, sApplied.model, sApplied.material, sApplied.structureMode);
  }
  const s = getState();
  if (!baseGeo || !baseGeo.index) {
    D().scheduleRebuild(false);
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
    if (escR > D().lastBuildResolution && await ensureExportGradeGeometry(s, escR)) {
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
    const exp = await D().loadExport();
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
    const { auditManufacturing } = await import('../physics/manufacturing-audit');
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
      const { auditOverhang } = await import('../physics/printability-audit');
      const oh = auditOverhang(pos, idx, [0, 0, 1], 45);
      overhangCriticalPct = Number((oh.criticalAreaRatio * 100).toFixed(2));
    } catch { /* 开放或退化体积跳过悬垂角 */ }
  }
  const msf = D().lastMeshSolidFraction;
  const meshPorosity = msf != null ? Number((1 - msf).toFixed(4)) : null;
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
  const rho = Math.max(0.02, Math.min(0.95, D().lastMeshSolidFraction ?? (1 - s.porosity / 100)));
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
    const { orthotropicCompliance, sampleDirectionalGrid, directionalModulus } = await D().loadHomogenization();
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
    const ys = await D().loadYieldSurface();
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
        const { auditOverhang, searchBuildOrientation } = await import('../physics/printability-audit');
        const pos = baseGeo.attributes.position.array as Float32Array;
        const idx = baseGeo.index.array as Uint32Array;
        const oh = auditOverhang(pos, idx, [0, 0, 1], 45);
        const opt = searchBuildOrientation(pos, idx, 45, 96);
        result.printability = {
          tris: oh.tris,
          criticalDeg: oh.criticalDeg,
          downFacingPct: Number(((oh.downFacingArea / Math.max(1e-12, oh.totalArea)) * 100).toFixed(1)),
          criticalAreaPct: Number((oh.criticalAreaRatio * 100).toFixed(2)),
          bestDir: opt.bestDir.map((v: number) => Number(v.toFixed(3))),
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
    const { pruneUnloadedVoxels } = await D().loadDigitalTwin();
    const { mapElementFieldToVertexColors } = await D().loadPlasticityColor();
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
      {
        const mf = D().meshFill;
        if (mf && mf.material instanceof THREE.Material) {
        mf.material.vertexColors = true;
        mf.material.needsUpdate = true;
        }
      }
      D().requestRender();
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
    const { simulateLPBF } = await D().loadLpbf();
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
        isoUsed: overridePeriods == null && D().lastIsoUsed ? D().lastIsoUsed : baseIso(s) || Math.max(0.05, s.thickness * 0.75),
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
      const { simulateTissueGrowth } = await D().loadTissue();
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
        const { mapElementFieldToVertexColors } = await D().loadPlasticityColor();
        const normPos = new Float32Array(pos.length);
        for (let i = 0; i < pos.length; i++) {
          normPos[i] = Math.max(-1, Math.min(1, pos[i] / Math.PI));
        }
        const colors = mapElementFieldToVertexColors(normPos, R, lastO2, 0, 1, sampleCoolWarmInto);
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geo.attributes.color.needsUpdate = true;
        {
          const mf = D().meshFill;
          if (mf && mf.material instanceof THREE.MeshPhysicalMaterial) {
          mf.material.vertexColors = true;
          mf.material.needsUpdate = true;
          }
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
      const { phiToVField } = await D().loadLevelSet();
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
        { const _t = D().rebuildTimer; if (_t) { clearTimeout(_t); D().rebuildTimer = null; } }
        { const _t = D().hdUpgradeTimer; if (_t) { clearTimeout(_t); D().hdUpgradeTimer = null; } }
        D().bridge.invalidate();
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
          D().lastPorosityEstimate = surf.porosityEstimate;
          D().lastMeshSolidFraction = surf.meshSolidFraction ?? null;
          D().lastIsoUsed = surf.isoUsed;
          D().lastBuildResolution = R;
          D().lastAppliedGeometryKey = buildRequestKey(s, R);
          D().levelsetOverrideStateKey = geometryStateKey(s);
          if (surf.surfaceArea != null && surf.envelopeVolume != null) {
            D().lastPhysicsMetrics = computePhysicsMetrics(
              s.type,
              surf.porosityEstimate,
              surf.surfaceArea,
              surf.envelopeVolume,
              s.material,
              s.structureMode,
            );
          }
          { const _t = D().microTimer; if (_t) { clearTimeout(_t); D().microTimer = null; } }
          D().lastMicroTort = '水平集派生结果暂不支持';
          D().lastMicroStiff = '—';
          D().applyGeometry(surf.positions, surf.normals, surf.indices, surf.vertCount, surf.triCount);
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
      const { solvePhononicBands } = await D().loadPhononic();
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
  D().ctx?.scene.remove(caeOverlayGroup);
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
    {
      const mf = D().meshFill;
      if (mf && mf.material instanceof THREE.MeshPhysicalMaterial) {
      mf.material.opacity = 1;
      mf.material.transparent = false;
      mf.material.needsUpdate = true;
      }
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
  D().ctx?.scene.add(grp);
  caeOverlayGroup = grp;

  {
    const mf = D().meshFill;
    if (mf && mf.material instanceof THREE.MeshPhysicalMaterial) {
    mf.material.transparent = true;
    mf.material.opacity = 0.22;
    mf.material.needsUpdate = true;
    }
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
  // 已知端点预设快速填充（DeepSeek / MiMo Token Plan；key 由用户手动输入）
  const presetMap: Record<string, { baseUrl: string; model: string }> = {
    deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
    mimo: { baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1', model: 'mimo-v2.5-pro' },
  };
  document.querySelectorAll<HTMLButtonElement>('.nl-preset-btn[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = presetMap[btn.dataset.preset ?? ''];
      if (!p) return;
      if (baseurlEl) baseurlEl.value = p.baseUrl;
      if (modelEl) modelEl.value = p.model;
      // 自动切到 openai 通道（MiMo/DeepSeek 均为 OpenAI 兼容）
      if (providerSel && providerSel.value === 'rules') {
        providerSel.value = 'openai';
        endpointHint();
      }
    });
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
