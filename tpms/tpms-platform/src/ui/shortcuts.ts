/**
 * 全局键盘快捷键与快捷键速查模态框
 *
 * - 完整保留原 bindKeyboardUndo 全部快捷键与 Toast 反馈文案
 * - 修复输入框/下拉框/可编辑区域误触发与 Ctrl/Cmd/Alt 组合键劫持浏览器快捷键问题
 * - 新增 ? 快捷键与主题自适应、无障碍快捷键速查面板（Esc / 点击遮罩 / 关闭按钮可关）
 */

import { getState, setState, undo, redo } from '../state';
import { MATERIAL_LABEL } from '../ui-helpers';
import { flashToast } from './toast';
import type { AppState } from '../types';
import type { ThreeContext } from '../three-setup';

export interface ShortcutDeps {
  ctx: ThreeContext;
  syncUI: (s: Readonly<AppState>) => void;
  updateBadges: (
    type: AppState['type'],
    model: AppState['model'],
    material: AppState['material'],
    structureMode?: AppState['structureMode']
  ) => void;
  updateStructureDesc: (mode: AppState['structureMode']) => void;
  scheduleRebuild: (quick: boolean, skipHistory?: boolean) => void;
  requestRender: () => void;
  takeScreenshot: () => void;
  /** 可选：自定义 V 键复位视角逻辑（默认调用 ctx.setCameraPreset('iso')） */
  onResetView?: () => void;
}

interface ShortcutRow {
  keys: readonly string[];
  desc: string;
}

interface ShortcutGroup {
  title: string;
  items: readonly ShortcutRow[];
}

const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: '视角与操控',
    items: [
      { keys: ['拖拽', '滚轮', '右键'], desc: '旋转 · 缩放 · 平移视角' },
      { keys: ['V'], desc: '复位至等轴标准视角' },
      { keys: ['R', 'Space'], desc: '开启 / 暂停自动旋转' },
      { keys: ['F'], desc: '切换全屏模式' },
    ],
  },
  {
    title: '几何与材料',
    items: [
      { keys: ['1', '–', '8'], desc: '快速切换 8 类核心曲面' },
      { keys: ['9'], desc: '循环切换材料预设' },
      { keys: ['Shift+1', 'Shift+2'], desc: '立方体 / 圆柱体容器' },
    ],
  },
  {
    title: '测量与导出',
    items: [
      { keys: ['C'], desc: '开关游标卡尺测距' },
      { keys: ['E'], desc: '快速导出 STL 网格' },
      { keys: ['P', 'Ctrl+S'], desc: '保存视口 PNG 截图' },
    ],
  },
  {
    title: '编辑与帮助',
    items: [
      { keys: ['Ctrl+Z'], desc: '撤销上一步参数改动' },
      { keys: ['Ctrl+Shift+Z', 'Ctrl+Y'], desc: '重做参数改动' },
      { keys: ['?'], desc: '打开 / 关闭快捷键速查' },
      { keys: ['Esc'], desc: '关闭当前弹窗或浮层' },
    ],
  },
];

const CORE_TYPES: readonly AppState['type'][] = [
  'gyroid',
  'diamond',
  'schwarz',
  'neovius',
  'iwp',
  'frd',
  'lidinoid',
  'splitp',
];

const MATERIAL_CYCLE: readonly AppState['material'][] = [
  'auto',
  'tc4',
  'polymer',
  'thermal',
];

const MODAL_ID = 'shortcut-help-modal';
const STYLE_ID = 'shortcut-help-style';

let lastFocusedBeforeModal: HTMLElement | null = null;
let standaloneEscBound = false;

function ensureShortcutHelpStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
#${MODAL_ID}{
  position:fixed;inset:0;z-index:9500;
  display:grid;place-items:center;padding:20px;
  background:rgba(8,12,20,.56);
  backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);
  opacity:0;visibility:hidden;pointer-events:none;
  transition:opacity .18s var(--ease-out,ease-out),visibility .18s var(--ease-out,ease-out);
}
#${MODAL_ID}.show{opacity:1;visibility:visible;pointer-events:auto}
#${MODAL_ID} .sh-box{
  width:min(640px,100%);max-height:min(84vh,640px);overflow-y:auto;
  background:var(--panel-solid,#ffffff);
  color:var(--ink,#0f172a);
  border:1px solid var(--panel-border,rgba(15,23,42,.1));
  border-radius:var(--radius,16px);
  box-shadow:var(--shadow-lg,0 20px 60px rgba(10,13,20,.32));
  padding:20px 22px 18px;
  transform:translateY(8px) scale(.985);
  transition:transform .2s var(--ease-out,ease-out);
}
#${MODAL_ID}.show .sh-box{transform:translateY(0) scale(1)}
#${MODAL_ID} .sh-head{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding-bottom:12px;margin-bottom:14px;
  border-bottom:1px solid var(--panel-border,rgba(15,23,42,.08));
}
#${MODAL_ID} .sh-title-wrap{display:flex;align-items:center;gap:10px}
#${MODAL_ID} .sh-title{margin:0;font-size:1rem;font-weight:700;letter-spacing:-.01em;color:var(--ink,#0f172a)}
#${MODAL_ID} .sh-badge{
  font-size:.68rem;font-weight:600;padding:2px 8px;border-radius:999px;
  background:var(--accent-soft,#e0f7fa);color:var(--accent-d,#0e7490);
}
:root[data-theme="dark"] #${MODAL_ID} .sh-badge{color:var(--accent-3,#22d3ee)}
#${MODAL_ID} .sh-close{
  appearance:none;border:1px solid var(--panel-border,rgba(15,23,42,.1));
  background:var(--panel-2,#f3f6fb);color:var(--ink-2,#475569);
  width:30px;height:30px;border-radius:8px;cursor:pointer;
  display:grid;place-items:center;font-size:.95rem;line-height:1;
  transition:all .15s ease;
}
#${MODAL_ID} .sh-close:hover{border-color:var(--accent,#0891b2);color:var(--ink,#0f172a)}
#${MODAL_ID} .sh-close:focus-visible{outline:2px solid var(--accent,#0891b2);outline-offset:2px}
#${MODAL_ID} .sh-grid{
  display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 18px;
}
@media(max-width:580px){
  #${MODAL_ID} .sh-grid{grid-template-columns:1fr;gap:12px}
}
#${MODAL_ID} .sh-group{
  background:var(--panel-2,#f3f6fb);
  border:1px solid var(--panel-border,rgba(15,23,42,.06));
  border-radius:var(--radius-s,10px);
  padding:11px 13px;
}
#${MODAL_ID} .sh-gtitle{
  font-size:.72rem;font-weight:700;letter-spacing:.04em;
  color:var(--accent-d,#0e7490);margin:0 0 8px;
}
:root[data-theme="dark"] #${MODAL_ID} .sh-gtitle{color:var(--accent-3,#22d3ee)}
#${MODAL_ID} .sh-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:7px}
#${MODAL_ID} .sh-row{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  font-size:.76rem;line-height:1.35;color:var(--ink-2,#475569);
}
#${MODAL_ID} .sh-keys{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;flex:none}
#${MODAL_ID} .sh-kbd{
  display:inline-flex;align-items:center;justify-content:center;
  min-width:22px;padding:2px 6px;border-radius:6px;
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace;
  font-size:.7rem;font-weight:600;
  color:var(--ink,#0f172a);
  background:var(--panel-solid,#ffffff);
  border:1px solid var(--panel-border,rgba(15,23,42,.16));
  box-shadow:0 1px 0 var(--panel-border,rgba(15,23,42,.12));
}
#${MODAL_ID} .sh-sep{font-size:.7rem;color:var(--ink-3,#94a3b8)}
#${MODAL_ID} .sh-desc{text-align:right;color:var(--ink,#0f172a)}
#${MODAL_ID} .sh-foot{
  margin-top:14px;padding-top:10px;
  border-top:1px solid var(--panel-border,rgba(15,23,42,.08));
  display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;
  font-size:.72rem;color:var(--ink-3,#64748b);
}
@media(prefers-reduced-motion:reduce){
  #${MODAL_ID},#${MODAL_ID} .sh-box{transition:none}
}
`;
  document.head.appendChild(style);
}

function onStandaloneEsc(e: KeyboardEvent): void {
  if (e.key === 'Escape' && isShortcutHelpOpen()) {
    e.preventDefault();
    toggleShortcutHelp(false);
  }
}

function ensureShortcutHelpModal(): HTMLElement {
  ensureShortcutHelpStyles();
  let root = document.getElementById(MODAL_ID);
  if (root) return root;

  root = document.createElement('div');
  root.id = MODAL_ID;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'shortcut-help-title');
  root.setAttribute('aria-hidden', 'true');

  const box = document.createElement('div');
  box.className = 'sh-box';

  const head = document.createElement('div');
  head.className = 'sh-head';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'sh-title-wrap';
  const title = document.createElement('h3');
  title.id = 'shortcut-help-title';
  title.className = 'sh-title';
  title.textContent = '键盘快捷键速查';
  const badge = document.createElement('span');
  badge.className = 'sh-badge';
  badge.textContent = '按 ? 随时呼出';
  titleWrap.append(title, badge);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'sh-close';
  closeBtn.setAttribute('aria-label', '关闭快捷键速查');
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => {
    toggleShortcutHelp(false);
  });

  head.append(titleWrap, closeBtn);

  const grid = document.createElement('div');
  grid.className = 'sh-grid';

  for (const group of SHORTCUT_GROUPS) {
    const card = document.createElement('section');
    card.className = 'sh-group';

    const gTitle = document.createElement('h4');
    gTitle.className = 'sh-gtitle';
    gTitle.textContent = group.title;

    const list = document.createElement('ul');
    list.className = 'sh-list';

    for (const item of group.items) {
      const row = document.createElement('li');
      row.className = 'sh-row';

      const keysWrap = document.createElement('span');
      keysWrap.className = 'sh-keys';
      item.keys.forEach((k, idx) => {
        if (k === '–') {
          const sep = document.createElement('span');
          sep.className = 'sh-sep';
          sep.textContent = '–';
          keysWrap.appendChild(sep);
          return;
        }
        if (idx > 0 && item.keys[idx - 1] !== '–') {
          const sep = document.createElement('span');
          sep.className = 'sh-sep';
          sep.textContent = '/';
          keysWrap.appendChild(sep);
        }
        const kbd = document.createElement('kbd');
        kbd.className = 'sh-kbd';
        kbd.textContent = k;
        keysWrap.appendChild(kbd);
      });

      const desc = document.createElement('span');
      desc.className = 'sh-desc';
      desc.textContent = item.desc;

      row.append(keysWrap, desc);
      list.appendChild(row);
    }

    card.append(gTitle, list);
    grid.appendChild(card);
  }

  const foot = document.createElement('div');
  foot.className = 'sh-foot';
  const note = document.createElement('span');
  note.textContent = '输入框、下拉框及编辑区聚焦时自动暂停单键快捷键，不干扰浏览器复制与刷新。';
  const hint = document.createElement('span');
  hint.textContent = 'Esc 或点击空白处关闭';
  foot.append(note, hint);

  box.append(head, grid, foot);
  root.appendChild(box);

  root.addEventListener('click', (e) => {
    if (e.target === root) toggleShortcutHelp(false);
  });

  document.body.appendChild(root);
  return root;
}

/** 查询快捷键速查模态框当前是否处于打开状态 */
export function isShortcutHelpOpen(): boolean {
  return document.getElementById(MODAL_ID)?.classList.contains('show') ?? false;
}

/** 打开或关闭快捷键速查模态框；传入 force 可显式指定目标状态，返回切换后的打开状态 */
export function toggleShortcutHelp(force?: boolean): boolean {
  const modal = ensureShortcutHelpModal();
  const currentlyOpen = modal.classList.contains('show');
  const nextOpen = force !== undefined ? force : !currentlyOpen;

  if (nextOpen === currentlyOpen) return currentlyOpen;

  if (nextOpen) {
    lastFocusedBeforeModal = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    modal.classList.add('show');
    modal.setAttribute('aria-hidden', 'false');
    if (!standaloneEscBound) {
      window.addEventListener('keydown', onStandaloneEsc);
      standaloneEscBound = true;
    }
    const closeBtn = modal.querySelector<HTMLButtonElement>('.sh-close');
    closeBtn?.focus({ preventScroll: true });
  } else {
    modal.classList.remove('show');
    modal.setAttribute('aria-hidden', 'true');
    if (standaloneEscBound) {
      window.removeEventListener('keydown', onStandaloneEsc);
      standaloneEscBound = false;
    }
    if (lastFocusedBeforeModal && lastFocusedBeforeModal.isConnected) {
      lastFocusedBeforeModal.focus({ preventScroll: true });
    }
    lastFocusedBeforeModal = null;
  }

  return nextOpen;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  const editableAncestor = target.closest('[contenteditable]');
  if (editableAncestor instanceof HTMLElement && editableAncestor.isContentEditable) return true;
  return false;
}

function isInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY';
}

/**
 * 绑定全局键盘快捷键与撤销/重做，返回解绑清理函数。
 */
export function bindKeyboardShortcuts(deps: ShortcutDeps): () => void {
  const {
    ctx,
    syncUI,
    updateBadges,
    updateStructureDesc,
    scheduleRebuild,
    requestRender,
    takeScreenshot,
    onResetView,
  } = deps;

  const onKeyDown = (e: KeyboardEvent): void => {
    // 忽略中文输入法组合态
    if (e.isComposing) return;

    // 快捷键速查弹窗打开时，优先处理 Esc / ? 并阻止后台快捷键误触
    if (isShortcutHelpOpen()) {
      if (e.key === 'Escape') {
        e.preventDefault();
        toggleShortcutHelp(false);
        return;
      }
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        toggleShortcutHelp(false);
        return;
      }
      return;
    }

    // 新手引导打开时不响应快捷键（Esc/方向键由引导自身处理）
    if (document.getElementById('ob-card')?.classList.contains('show')) return;

    // Esc：关闭拦截卡片或导出菜单（不阻断 ui-helpers 既有 Esc 处理）
    if (e.key === 'Escape') {
      const blockCard = document.getElementById('block-card');
      if (blockCard?.classList.contains('show')) {
        blockCard.classList.remove('show');
        return;
      }
      const exportMenu = document.getElementById('export-menu');
      if (exportMenu && (exportMenu.classList.contains('show') || exportMenu.getAttribute('aria-hidden') === 'false')) {
        exportMenu.classList.remove('show');
        exportMenu.setAttribute('aria-hidden', 'true');
        return;
      }
      return;
    }

    // 忽略输入框 / 文本域 / 下拉框 / contentEditable 内的按键
    if (isEditableTarget(e.target)) return;

    const key = e.key.toLowerCase();
    const hasPrimaryMod = e.ctrlKey || e.metaKey;

    // ── 带 Ctrl / Cmd 组合键 ────────────────────────────────────
    if (hasPrimaryMod && !e.altKey) {
      // Ctrl+Z 撤销（重建跳过 pushHistory，保住 redo 分支）
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        const prev = undo();
        if (prev) {
          syncUI(prev);
          updateBadges(prev.type, prev.model, prev.material, prev.structureMode);
          updateStructureDesc(prev.structureMode);
          scheduleRebuild(false, true);
          flashToast('已撤销');
        }
        return;
      }

      // Ctrl+Shift+Z / Ctrl+Y 重做
      if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        const next = redo();
        if (next) {
          syncUI(next);
          updateBadges(next.type, next.model, next.material, next.structureMode);
          updateStructureDesc(next.structureMode);
          scheduleRebuild(false, true);
          flashToast('已重做');
        }
        return;
      }

      // Ctrl+S 保存截图
      if (key === 's' && !e.shiftKey) {
        e.preventDefault();
        document.getElementById('btn-snap')?.click();
        flashToast('已保存截图');
        return;
      }

      // 其余 Ctrl/Cmd 组合键（如 Ctrl+C / Ctrl+R / Ctrl+E / Ctrl+F / Ctrl+P）交还浏览器
      return;
    }

    // 任何单键快捷键均要求未按下 Ctrl / Meta / Alt
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    // ── ? 键：打开快捷键速查模态框（同时保留摘要 toast 以兼容自动化断言）──
    if (e.key === '?') {
      e.preventDefault();
      toggleShortcutHelp(true);
      flashToast('1-8 曲面 | 9 材料 | Shift+1/2 容器 | F 全屏 | P 截图 | Ctrl+Z 撤销 | R 旋转 | V 复位视角 | E 导出 STL');
      return;
    }

    // ── Shift+1 / Shift+2：快速切换容器形状 ─────────────────────
    if (e.key === '!') {
      setState({ containerShape: 'cube' });
      syncUI(getState());
      scheduleRebuild(false);
      flashToast('立方体容器');
      return;
    }
    if (e.key === '@') {
      setState({ containerShape: 'cylinder' });
      syncUI(getState());
      scheduleRebuild(false);
      flashToast('圆柱体容器');
      return;
    }

    // ── 1-8 切换曲面类型 ────────────────────────────────────────
    if (!e.shiftKey && e.key >= '1' && e.key <= '8') {
      const idx = parseInt(e.key, 10) - 1;
      const targetType = CORE_TYPES[idx];
      if (targetType) {
        setState({ type: targetType });
        const s = getState();
        syncUI(s);
        updateBadges(s.type, s.model, s.material, s.structureMode);
        scheduleRebuild(false);
        flashToast(`已切换至 ${targetType.toUpperCase()}`);
      }
      return;
    }

    // ── 数字 9：循环切换材料 ────────────────────────────────────
    if (!e.shiftKey && e.key === '9') {
      const curIdx = MATERIAL_CYCLE.indexOf(getState().material);
      const next = MATERIAL_CYCLE[(curIdx + 1) % MATERIAL_CYCLE.length];
      setState({ material: next });
      const s9 = getState();
      syncUI(s9);
      updateBadges(s9.type, s9.model, s9.material, s9.structureMode);
      scheduleRebuild(false);
      flashToast(MATERIAL_LABEL[next]);
      return;
    }

    // ── R 切换自动旋转 ──────────────────────────────────────────
    if (key === 'r') {
      const s = getState();
      setState({ autoRotate: !s.autoRotate });
      ctx.controls.autoRotate = !s.autoRotate;
      document.getElementById('btn-rotate')?.classList.toggle('on', !s.autoRotate);
      requestRender();
      flashToast(s.autoRotate ? '已停止旋转' : '已开启旋转');
      return;
    }

    // ── V 复位视角 ──────────────────────────────────────────────
    if (key === 'v') {
      if (onResetView) {
        onResetView();
      } else {
        ctx.setCameraPreset('iso');
      }
      flashToast('视角已复位');
      return;
    }

    // ── E 导出 STL ──────────────────────────────────────────────
    if (key === 'e') {
      document.getElementById('btn-stl')?.click();
      return;
    }

    // ── C 切换卡尺工具 ──────────────────────────────────────────
    if (key === 'c') {
      document.getElementById('btn-caliper')?.click();
      return;
    }

    // ── F 全屏切换 ──────────────────────────────────────────────
    if (key === 'f') {
      e.preventDefault();
      if (document.fullscreenElement) {
        void document.exitFullscreen();
      } else {
        void document.documentElement.requestFullscreen?.();
      }
      return;
    }

    // ── P 快速截图 ──────────────────────────────────────────────
    if (key === 'p') {
      e.preventDefault();
      takeScreenshot();
      flashToast('已截图');
      return;
    }

    // ── 空格：切换自动旋转（焦点在按钮/链接/摘要上时交还原生点击行为）──
    if (e.code === 'Space' && !isInteractiveControl(e.target)) {
      e.preventDefault();
      const s = getState();
      setState({ autoRotate: !s.autoRotate });
      ctx.controls.autoRotate = !s.autoRotate;
      document.getElementById('btn-rotate')?.classList.toggle('on', !s.autoRotate);
      requestRender();
    }
  };

  window.addEventListener('keydown', onKeyDown);

  return () => {
    window.removeEventListener('keydown', onKeyDown);
    if (isShortcutHelpOpen()) toggleShortcutHelp(false);
  };
}
