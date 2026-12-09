/**
 * runtime-adapter.ts — 一源双端运行时抽象（M3）
 * Web（静态 docs/platform）与 Electron Desktop（desktop/）共享同一前端；
 * 宿主能力经 window.tpmsDesktop（preload 白名单）注入，缺省回落 Web 行为。
 */

export interface ToolchainProbe {
  id: 'python' | 'gmsh' | 'abaqus' | 'openfoam' | 'comsol';
  label: string;
  available: boolean;
  version?: string;
  path?: string;
  note?: string;
}

export interface HighResExportParams {
  type: string;
  /** 0~1 或百分数（CLI 同口径） */
  porosity: number;
  periods: number;
  /** CLI mesh 分辨率档（96–128 突破浏览器 128 帽的本地路径） */
  resolution: number;
  mode?: string;
  container?: string;
  specimenSizeMm?: number;
  suggestedName?: string;
  /** CLI --iso-grad（已通过 serializeCliAdvancedFlags 校验） */
  isoGrad?: string;
  /** CLI --hybrid（已通过 serializeCliAdvancedFlags 校验） */
  hybrid?: string;
}

export interface HighResExportResult {
  ok: boolean;
  file?: string;
  fileBytes?: number;
  watertight?: boolean;
  audit?: { openEdges: number; nonManifoldEdges: number; degenTris: number };
  summary: string;
  stdout?: string;
  stderr?: string;
}

export interface ProjectFileResult {
  ok: boolean;
  path?: string;
  text?: string;
  canceled?: boolean;
  error?: string;
}

export interface ExportFileResult {
  ok: boolean;
  path?: string;
  canceled?: boolean;
  error?: string;
}

/** preload 暴露的桌面桥（白名单方法；Web 下不存在） */
interface TpmsDesktopBridge {
  readonly isDesktop: true;
  readonly platform: string;
  getVersion(): Promise<string>;
  saveProject(opts: { suggestedName: string; content: string; saveAs?: boolean }): Promise<ProjectFileResult>;
  openProject(): Promise<ProjectFileResult>;
  exportFile(opts: { defaultName: string; contentBase64?: string; contentText?: string; subDir?: string }): Promise<ExportFileResult>;
  probeLocalToolchain(): Promise<ToolchainProbe[]>;
  getCaeDaemonBaseUrl(): Promise<string | null>;
  startCaeDaemon(): Promise<{ ok: boolean; baseUrl?: string; error?: string }>;
  stopCaeDaemon(): Promise<void>;
  exportHighResViaCli(params: HighResExportParams): Promise<HighResExportResult>;
  markDirty(dirty: boolean): Promise<void>;
  setProjectLabel(label: string): Promise<void>;
  showItemInFolder(p: string): Promise<void>;
  onNavigate(handler: (target: 'explorer' | 'harness') => void): void;
  onMenuSave(handler: (mode: 'save' | 'saveAs') => void): void;
  onProjectLoaded(handler: (payload: { path: string; text: string }) => void): void;
}

declare global {
  interface Window {
    tpmsDesktop?: TpmsDesktopBridge;
  }
}

function bridge(): TpmsDesktopBridge | null {
  return (typeof window !== 'undefined' && window.tpmsDesktop) || null;
}

export function isDesktop(): boolean {
  return bridge() !== null;
}

export function getDesktopPlatform(): string | null {
  return bridge()?.platform ?? null;
}

/** 当前工程路径（Desktop 原地保存用；Web 恒 null） */
let currentProjectPath: string | null = null;
let projectDirty = false;

export function getCurrentProjectPath(): string | null {
  return currentProjectPath;
}

export function isProjectDirty(): boolean {
  return projectDirty;
}

export async function setProjectDirty(dirty: boolean): Promise<void> {
  projectDirty = dirty;
  const b = bridge();
  if (b) {
    try { await b.markDirty(dirty); } catch { /* 标题标记失败不阻塞业务 */ }
  }
}

export async function setProjectLabel(label: string): Promise<void> {
  const b = bridge();
  if (b) {
    try { await b.setProjectLabel(label); } catch { /* ignore */ }
  }
}

function base64FromBytes(bytes: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

function downloadBlobWeb(blob: Blob, filename: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/**
 * 保存工程快照（.tpmsproj = tpms-design/1.0 JSON）。
 * Desktop：原生对话框；已有路径且非 saveAs → 原地覆盖（Ctrl+S）。
 * Web：触发浏览器下载。
 */
export async function saveProject(
  content: string,
  suggestedName: string,
  opts?: { saveAs?: boolean },
): Promise<ProjectFileResult> {
  const b = bridge();
  if (b) {
    const r = await b.saveProject({
      suggestedName: suggestedName.endsWith('.tpmsproj') ? suggestedName : `${suggestedName}.tpmsproj`,
      content,
      saveAs: opts?.saveAs === true,
    });
    if (r.ok && r.path) {
      currentProjectPath = r.path;
      projectDirty = false;
      await b.markDirty(false);
      await b.setProjectLabel(r.path);
    }
    return r;
  }
  // Web：下载
  const name = suggestedName.endsWith('.tpmsproj') ? suggestedName : `${suggestedName}.tpmsproj`;
  downloadBlobWeb(new Blob([content], { type: 'application/json' }), name);
  return { ok: true, path: name };
}

/** 打开工程（Desktop 原生对话框 / Web 文件选择）。返回文本内容由调用方 applyDesignFile。 */
export async function openProject(): Promise<ProjectFileResult> {
  const b = bridge();
  if (b) {
    const r = await b.openProject();
    if (r.ok && r.path) {
      currentProjectPath = r.path;
      projectDirty = false;
      await b.markDirty(false);
      await b.setProjectLabel(r.path);
    }
    return r;
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.tpmsproj,.json,application/json';
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) { resolve({ ok: false, canceled: true }); return; }
      const rd = new FileReader();
      rd.onload = () => resolve({ ok: true, path: f.name, text: String(rd.result ?? '') });
      rd.onerror = () => resolve({ ok: false, error: String(rd.error ?? 'read failed') });
      rd.readAsText(f);
    };
    input.click();
  });
}

/**
 * 导出文件。Desktop：写入工程目录 exports/（无工程则原生另存）。
 * Web：浏览器下载。
 */
export async function exportFile(
  data: Blob | Uint8Array | string,
  defaultName: string,
  subDir?: string,
): Promise<ExportFileResult> {
  const b = bridge();
  let bytes: Uint8Array;
  let text: string | undefined;
  if (typeof data === 'string') {
    text = data;
    bytes = new TextEncoder().encode(data);
  } else if (data instanceof Uint8Array) {
    bytes = data;
  } else {
    bytes = new Uint8Array(await data.arrayBuffer());
  }
  if (b) {
    return b.exportFile({
      defaultName,
      contentBase64: base64FromBytes(bytes),
      contentText: text,
      subDir: subDir ?? 'exports',
    });
  }
  const blob = data instanceof Blob ? data : new Blob([bytes as unknown as BlobPart]);
  downloadBlobWeb(blob, defaultName);
  return { ok: true, path: defaultName };
}

export async function probeLocalToolchain(): Promise<ToolchainProbe[]> {
  const b = bridge();
  if (b) return b.probeLocalToolchain();
  return [
    { id: 'python', label: 'Python', available: false, note: '浏览器沙箱无法探测本机工具链——请使用桌面版' },
    { id: 'gmsh', label: 'Gmsh', available: false, note: '桌面版可用' },
    { id: 'abaqus', label: 'ABAQUS', available: false, note: '桌面版可用' },
    { id: 'openfoam', label: 'OpenFOAM', available: false, note: '桌面版可用' },
    { id: 'comsol', label: 'COMSOL', available: false, note: '桌面版可用' },
  ];
}

export async function getCaeDaemonBaseUrl(): Promise<string | null> {
  const b = bridge();
  if (b) return b.getCaeDaemonBaseUrl();
  // Web：约定端口探测（cae-daemon 独立启动时）
  try {
    const r = await fetch('http://127.0.0.1:4830/api/cae/env', { method: 'GET' });
    if (r.ok) return 'http://127.0.0.1:4830';
  } catch { /* 未启动 */ }
  return null;
}

export async function startCaeDaemon(): Promise<{ ok: boolean; baseUrl?: string; error?: string }> {
  const b = bridge();
  if (b) return b.startCaeDaemon();
  return { ok: false, error: '仅桌面版可托管 cae-daemon 生命周期' };
}

export async function stopCaeDaemon(): Promise<void> {
  const b = bridge();
  if (b) await b.stopCaeDaemon();
}

/**
 * 桌面专属：经 IPC 调仓库 CLI（tpms.mjs mesh）产出高分辨率水密 STL。
 * Web 下如实失败，不静默降级。
 */
export async function exportHighResViaCli(params: HighResExportParams): Promise<HighResExportResult> {
  const b = bridge();
  if (!b) {
    return {
      ok: false,
      summary: '本机高清引擎导出仅桌面版可用（浏览器无本地 CLI 权限）——请改降低单元密度/换族，或使用桌面版',
    };
  }
  return b.exportHighResViaCli(params);
}

export async function showItemInFolder(p: string): Promise<void> {
  const b = bridge();
  if (b) await b.showItemInFolder(p);
}

/** 桌面菜单「视图」切换工程探索器 / AI·CAE 驾驶舱 */
export function onDesktopNavigate(handler: (target: 'explorer' | 'harness') => void): void {
  const b = bridge();
  if (b) b.onNavigate(handler);
}

/** 桌面菜单「文件/保存·另存为」 */
export function onDesktopMenuSave(handler: (mode: 'save' | 'saveAs') => void): void {
  const b = bridge();
  if (b) b.onMenuSave(handler);
}

/** 桌面菜单「打开工程」→ 渲染进程收到完整文本 */
export function onDesktopProjectLoaded(handler: (payload: { path: string; text: string }) => void): void {
  const b = bridge();
  if (b) b.onProjectLoaded(handler);
}

export function markCleanAfterLoad(path: string | null): void {
  currentProjectPath = path;
  projectDirty = false;
}
