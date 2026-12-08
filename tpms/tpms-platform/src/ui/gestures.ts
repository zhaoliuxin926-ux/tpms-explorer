/**
 * 移动端与抽屉拖拽手势交互
 *
 * 1. 移动端控制面板底部抽屉（#sheet-handle → .panel.controls.sheet-open）：
 *    - 支持指针/触摸跟手上下拖拽、速度甩动判定与柔和阻尼回弹
 *    - 完整保留正常轻点 / click() 切换行为（仅在真实拖拽后抑制尾部合成 click）
 * 2. NL 助手抽屉（#nl-head → #nl-panel）：
 *    - 支持按住标题栏上下拖拽平滑调节高度，松手后在紧凑/展开态之间自然吸附
 *    - 完整保留 #nl-expand 按钮的点击切换行为并自动清理过渡行内样式
 */

export interface GestureOptions {
  /**
   * 是否同时绑定 #sheet-handle 的点击展开/收起。
   * 默认 false（兼容 main.ts 已有 click 监听，防止重复 toggle）；
   * 若 main.ts 移除原有 click 监听，可传 true 统一交由本模块处理。
   */
  bindSheetClick?: boolean;
}

const STYLE_ID = 'gestures-style';
const DRAG_THRESHOLD_PX = 6;
const FLICK_VELOCITY_PX_PER_MS = 0.35;
const SHEET_PEEK_PX = 54;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function ensureGestureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
#sheet-handle{
  position:relative;
  touch-action:none;
  user-select:none;
  -webkit-user-select:none;
  cursor:grab;
}
#sheet-handle::after{
  content:"";
  position:absolute;
  inset:-12px -48px;
}
#sheet-handle:active{cursor:grabbing}
#nl-head{
  touch-action:none;
  user-select:none;
  -webkit-user-select:none;
  cursor:ns-resize;
}
#nl-head button,#nl-head a,#nl-head input,#nl-head select{
  cursor:pointer;
}
#nl-panel.nl-expanded{
  max-height:85vh;
}
#nl-panel.nl-expanded #nl-log{
  max-height:none;
  flex:1 1 auto;
  overflow-y:auto;
}
`;
  document.head.appendChild(style);
}

function bindBottomSheetGesture(bindClick: boolean): () => void {
  const handle = document.getElementById('sheet-handle');
  const controls = document.querySelector<HTMLElement>('.panel.controls');
  if (!handle || !controls) return () => {};

  let activePointerId: number | null = null;
  let dragging = false;
  let startY = 0;
  let lastY = 0;
  let lastTime = 0;
  let velocityY = 0;
  let isOpenAtStart = false;
  let collapsedOffset = 0;
  let startOffset = 0;
  let suppressClickUntil = 0;
  let cleanupTimer: number | null = null;

  const isSheetMode = (): boolean => getComputedStyle(controls).position === 'fixed';

  const clearWillChange = (): void => {
    controls.style.willChange = '';
    if (cleanupTimer !== null) {
      window.clearTimeout(cleanupTimer);
      cleanupTimer = null;
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!isSheetMode()) return;

    activePointerId = e.pointerId;
    dragging = false;
    startY = e.clientY;
    lastY = e.clientY;
    lastTime = performance.now();
    velocityY = 0;
    isOpenAtStart = controls.classList.contains('sheet-open');

    const rectHeight = controls.getBoundingClientRect().height || window.innerHeight * 0.78;
    collapsedOffset = Math.max(0, rectHeight - SHEET_PEEK_PX);
    startOffset = isOpenAtStart ? 0 : collapsedOffset;
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const dy = e.clientY - startY;

    if (!dragging) {
      if (Math.abs(dy) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      try { handle.setPointerCapture(e.pointerId); } catch { /* 忽略合成事件无 capture */ }
      if (cleanupTimer !== null) {
        window.clearTimeout(cleanupTimer);
        cleanupTimer = null;
      }
      controls.style.transition = 'none';
      controls.style.willChange = 'transform';
    }

    const now = performance.now();
    const dt = Math.max(1, now - lastTime);
    const instantV = (e.clientY - lastY) / dt;
    velocityY = velocityY * 0.4 + instantV * 0.6;
    lastY = e.clientY;
    lastTime = now;

    let nextOffset = startOffset + dy;
    if (nextOffset < 0) {
      nextOffset *= 0.2;
    } else if (nextOffset > collapsedOffset) {
      nextOffset = collapsedOffset + (nextOffset - collapsedOffset) * 0.2;
    }
    controls.style.transform = `translateY(${nextOffset.toFixed(1)}px)`;
  };

  const finishDrag = (e: PointerEvent, cancelled: boolean): void => {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const wasDragging = dragging;
    const dy = e.clientY - startY;

    if (wasDragging && handle.hasPointerCapture?.(e.pointerId)) {
      try { handle.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
    }

    activePointerId = null;
    dragging = false;

    if (!wasDragging) return;

    let shouldOpen = isOpenAtStart;
    if (!cancelled) {
      if (velocityY < -FLICK_VELOCITY_PX_PER_MS) {
        shouldOpen = true;
      } else if (velocityY > FLICK_VELOCITY_PX_PER_MS) {
        shouldOpen = false;
      } else {
        const clamped = Math.max(0, Math.min(collapsedOffset, startOffset + dy));
        const openProgress = 1 - clamped / Math.max(1, collapsedOffset);
        shouldOpen = isOpenAtStart ? openProgress > 0.7 : openProgress > 0.25;
      }
    }

    // 恢复 CSS transition 并触发从当前跟手位置到目标态的平滑吸附
    if (prefersReducedMotion()) {
      controls.classList.toggle('sheet-open', shouldOpen);
      controls.style.transform = '';
      controls.style.transition = '';
      clearWillChange();
    } else {
      controls.style.transition = '';
      void controls.offsetHeight;
      controls.classList.toggle('sheet-open', shouldOpen);
      controls.style.transform = '';
      cleanupTimer = window.setTimeout(clearWillChange, 340);
    }

    // 抑制紧随 pointerup 的尾部合成 click，防止把刚拖好的状态又翻转回去
    suppressClickUntil = performance.now() + 400;
  };

  const onPointerUp = (e: PointerEvent): void => finishDrag(e, false);
  const onPointerCancel = (e: PointerEvent): void => finishDrag(e, true);

  const onClickCapture = (e: MouseEvent): void => {
    if (performance.now() < suppressClickUntil) {
      suppressClickUntil = 0;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };

  const onClickToggle = (): void => {
    controls.classList.toggle('sheet-open');
  };

  handle.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  handle.addEventListener('click', onClickCapture, true);
  if (bindClick) {
    handle.addEventListener('click', onClickToggle);
  }

  return () => {
    clearWillChange();
    handle.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    handle.removeEventListener('click', onClickCapture, true);
    if (bindClick) {
      handle.removeEventListener('click', onClickToggle);
    }
  };
}

function bindNLDrawerGesture(): () => void {
  const head = document.getElementById('nl-head');
  const panel = document.getElementById('nl-panel');
  const expandBtn = document.getElementById('nl-expand');
  const log = document.getElementById('nl-log');
  if (!head || !panel) return () => {};

  let activePointerId: number | null = null;
  let dragging = false;
  let startY = 0;
  let lastY = 0;
  let lastTime = 0;
  let velocityY = 0;
  let startHeight = 0;
  let wasExpandedAtStart = false;
  let snapTimer: number | null = null;
  let suppressClickUntil = 0;

  const getBounds = (): { minPx: number; compactPx: number; expandedPx: number; maxPx: number } => {
    const vh = window.innerHeight;
    if (window.innerWidth <= 980) {
      const compactPx = Math.round(vh * 0.48);
      const expandedPx = Math.round(vh * 0.85);
      return {
        minPx: Math.round(vh * 0.28),
        compactPx,
        expandedPx,
        maxPx: Math.round(vh * 0.88),
      };
    }
    const compactPx = Math.min(420, Math.round(vh * 0.55));
    const expandedPx = Math.min(Math.round(vh * 0.82), Math.max(compactPx + 80, vh - 96));
    return {
      minPx: 240,
      compactPx,
      expandedPx,
      maxPx: expandedPx,
    };
  };

  const clearInlineStyles = (): void => {
    if (snapTimer !== null) {
      window.clearTimeout(snapTimer);
      snapTimer = null;
    }
    panel.style.transition = '';
    panel.style.height = '';
    panel.style.maxHeight = '';
    if (log) {
      log.style.maxHeight = '';
      log.style.flex = '';
    }
  };

  const isIgnoredTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    return target.closest('#nl-expand, button, a, input, select, textarea') !== null;
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (isIgnoredTarget(e.target)) return;

    activePointerId = e.pointerId;
    dragging = false;
    startY = e.clientY;
    lastY = e.clientY;
    lastTime = performance.now();
    velocityY = 0;
    startHeight = panel.getBoundingClientRect().height;
    wasExpandedAtStart = panel.classList.contains('nl-expanded');
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const dy = e.clientY - startY;

    if (!dragging) {
      if (Math.abs(dy) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      try { head.setPointerCapture(e.pointerId); } catch { /* 忽略合成事件 */ }
      if (snapTimer !== null) {
        window.clearTimeout(snapTimer);
        snapTimer = null;
      }
      panel.style.transition = 'none';
      if (log) {
        log.style.maxHeight = 'none';
        log.style.flex = '1 1 auto';
      }
    }

    const now = performance.now();
    const dt = Math.max(1, now - lastTime);
    const instantV = (e.clientY - lastY) / dt;
    velocityY = velocityY * 0.4 + instantV * 0.6;
    lastY = e.clientY;
    lastTime = now;

    const { minPx, maxPx } = getBounds();
    // 面板锚定在视口底部：向上拖（dy < 0）增大高度，向下拖（dy > 0）减小高度
    const nextHeight = Math.max(minPx, Math.min(maxPx, startHeight - dy));
    panel.style.height = `${nextHeight.toFixed(1)}px`;
    panel.style.maxHeight = `${nextHeight.toFixed(1)}px`;
  };

  const finishDrag = (e: PointerEvent, cancelled: boolean): void => {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const wasDragging = dragging;
    const dy = e.clientY - startY;

    if (wasDragging && head.hasPointerCapture?.(e.pointerId)) {
      try { head.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
    }

    activePointerId = null;
    dragging = false;

    if (!wasDragging) return;

    const { minPx, compactPx, expandedPx, maxPx } = getBounds();
    const currentHeight = Math.max(minPx, Math.min(maxPx, startHeight - dy));

    let shouldExpand = wasExpandedAtStart;
    if (!cancelled) {
      if (velocityY < -FLICK_VELOCITY_PX_PER_MS) {
        shouldExpand = true;
      } else if (velocityY > FLICK_VELOCITY_PX_PER_MS) {
        shouldExpand = false;
      } else {
        shouldExpand = currentHeight >= (compactPx + expandedPx) * 0.5;
      }
    }

    panel.classList.toggle('nl-expanded', shouldExpand);

    if (prefersReducedMotion()) {
      clearInlineStyles();
    } else {
      const targetPx = shouldExpand ? expandedPx : compactPx;
      panel.style.transition = 'height 220ms cubic-bezier(0.2, 0.8, 0.2, 1), max-height 220ms cubic-bezier(0.2, 0.8, 0.2, 1)';
      void panel.offsetHeight;
      panel.style.height = `${targetPx}px`;
      panel.style.maxHeight = `${targetPx}px`;
      snapTimer = window.setTimeout(clearInlineStyles, 250);
    }

    suppressClickUntil = performance.now() + 300;
  };

  const onPointerUp = (e: PointerEvent): void => finishDrag(e, false);
  const onPointerCancel = (e: PointerEvent): void => finishDrag(e, true);

  const onHeadClickCapture = (e: MouseEvent): void => {
    if (isIgnoredTarget(e.target)) return;
    if (performance.now() < suppressClickUntil) {
      suppressClickUntil = 0;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };

  // 点击 #nl-expand 按钮时确保无残留行内高度覆盖，由 .nl-expanded CSS 完全接管
  const onExpandClickCapture = (): void => {
    clearInlineStyles();
  };

  head.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  head.addEventListener('click', onHeadClickCapture, true);
  expandBtn?.addEventListener('click', onExpandClickCapture, true);

  return () => {
    clearInlineStyles();
    head.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    head.removeEventListener('click', onHeadClickCapture, true);
    expandBtn?.removeEventListener('click', onExpandClickCapture, true);
  };
}

/**
 * 初始化移动端底部抽屉与 NL 助手抽屉的拖拽手势。
 * 返回清理函数，用于卸载或重绑定时释放全部监听器。
 */
export function initGestures(options?: GestureOptions): () => void {
  ensureGestureStyles();
  const cleanSheet = bindBottomSheetGesture(options?.bindSheetClick ?? false);
  const cleanNL = bindNLDrawerGesture();
  return () => {
    cleanSheet();
    cleanNL();
  };
}
