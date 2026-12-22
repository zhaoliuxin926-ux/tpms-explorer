/**
 * tour-controller.ts — 60 秒交互式评委导览（Spotlight Guided Tour，模块 C）
 * 5 步聚焦：3D 视口 → 场景向导 → 多构型对比 → T4 实测一键验真 → 报告卡 / 导出中心。
 *
 * 【硬约束】仅两种启动方式：点击顶栏 #btn-tour，或 URL 带 ?tour=1。
 * 常规加载（无参数）绝不自动弹出任何遮罩/导览框——仓库 Playwright E2E 门禁
 * 依赖首屏无阻塞浮层；导览的遮罩一律 pointer-events:none，且 Esc / 跳过 随时退出。
 */
import { revealTargetForNavigation } from './sidebar-controller';

/** 内置 ABAQUS T4 实测样本三键（p70/p60/p50 一键验真）所在按钮行 */
const T4_SAMPLE_ROW = '#sect-expfit .opt-row[aria-label="内置 ABAQUS T4 实测样本"]';

interface TourStep {
  /** 步骤小标签 */
  tag: string;
  title: string;
  body: string;
  target: () => HTMLElement | null;
  /** 同屏次级高亮（不强求存在） */
  secondary?: () => HTMLElement | null;
}

const STEPS: TourStep[] = [
  {
    tag: '3D 视口',
    title: '26 族 TPMS + 桁架：实时水密重建',
    body: '24 族极小曲面 + 2 族桁架共 <b>26 族拓扑</b>，拖动孔隙率/胞元密度即在同一线程外的 Web Worker 里重建等值面，网格按<b>水密交付</b>口径生成。'
      + '拖拽旋转、滚轮缩放、右键平移；左下角叠着<b>目标 / 实测双读数</b>（比表面积、等效模量、渗透率…）。',
    target: () => document.getElementById('canvas-container'),
  },
  {
    tag: '3 分钟',
    title: '场景向导：从需求直达交付',
    body: '点这里进入<b>场景向导</b>：骨科支架 / 压缩试样 / 换热多孔芯三类场景，四步选完族、孔隙率、端板与容器，'
      + '直达设计→比选→制造检查→导出，不必逐项翻面板。',
    target: () => document.getElementById('btn-wizard'),
  },
  {
    tag: '同屏对比',
    title: '多构型对比工作台',
    body: '最多 <b>4 组快照</b>同屏：五维雷达图 + 性能矩阵（E* 模量 / Rp0.2 屈服 / κ 渗透率 / Sv 比表面积 / 孔隙率），'
      + '差异一眼可见，并可直接导出论文级对比图表。',
    target: () => document.getElementById('btn-compare'),
  },
  {
    tag: '实测验真',
    title: 'T4 实测样本：一键 ISO 13314 验真',
    body: '面板已自动滚到「试验曲线反演」。点 <b>p70 / p60 / p50</b> 任一键即载入 gyroid k2 · 完整归档曲线 163–201 点（p70 163 / p60 201 / p50 194；H0=8mm / A0=64mm²），'
      + '当场完成 Toe 补偿 + ISO 13314 反演，并与当前模型的 Gibson-Ashby 预测<b>同屏对标</b>。',
    target: () => document.querySelector<HTMLElement>(T4_SAMPLE_ROW),
  },
  {
    tag: '交付出口',
    title: '科研报告卡 + 水密导出中心',
    body: '顶栏<b>「科研报告」</b>一键生成可打印 HTML 报告 / 摘要图 PNG；工具栏<b>「导出中心」</b>提供水密 STL、3MF、CFD/Abaqus/OpenFOAM 网格与复现脚本——'
      + '<b>全部在浏览器本地完成</b>，零安装零后端。导出前自动水密审计，非水密不交付。',
    target: () => document.getElementById('btn-report'),
    secondary: () => document.getElementById('btn-export'),
  },
];

let spot: HTMLElement | null = null;
let ring: HTMLElement | null = null;
let card: HTMLElement | null = null;
let idx = 0;
let active = false;
let paintRaf = 0;
let timers: number[] = [];

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

/** 目标可见矩形；<details> 刚展开或 display:none 时为零矩形 → 视为不可聚焦 */
function rectOf(el: HTMLElement | null): DOMRect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return null;
  return r;
}

/** 折叠态目标先行展开：details 打开 + compact 模式下揭示分组 */
function revealTarget(el: HTMLElement | null): void {
  if (!el) return;
  const det = el.closest('details');
  if (det && !det.open) det.open = true;
  const host = el.closest<HTMLElement>('.sect, .sgroup, .toolchain-panel');
  if (host) revealTargetForNavigation(host);
}

function renderCard(): void {
  if (!card) return;
  const step = STEPS[idx];
  const isLast = idx === STEPS.length - 1;
  const dots = STEPS.map((_, i) => `<i class="${i === idx ? 'on' : ''}"></i>`).join('');
  card.innerHTML =
    `<div class="tour-head"><span class="tour-step">60 秒导览</span><span class="tour-dots">${dots}</span></div>`
    + `<p class="tour-title"><span class="tour-tag">${step.tag}</span>${step.title}</p>`
    + `<p class="tour-body">${step.body}</p>`
    + '<div class="tour-foot">'
    + '<button type="button" class="tour-btn ghost" id="tour-skip">跳过</button>'
    + (idx > 0 ? '<button type="button" class="tour-btn ghost" id="tour-prev">上一步</button>' : '')
    + `<button type="button" class="tour-btn primary" id="tour-next">${isLast ? '完成' : '下一步'}</button>`
    + `<span class="tour-count">${idx + 1} / ${STEPS.length} · Esc 退出</span>`
    + '</div>';
  byId('tour-skip')?.addEventListener('click', close);
  byId('tour-prev')?.addEventListener('click', () => go(idx - 1));
  byId('tour-next')?.addEventListener('click', () => (isLast ? close() : go(idx + 1)));
}

/** 重算遮罩/卡片位置（滚动、窗口尺寸、折叠展开后都会调用，防定位漂移） */
function paint(): void {
  if (!active || !spot || !card) return;
  const step = STEPS[idx];
  const pr = rectOf(step.target());
  if (!pr) {
    // 目标不可聚焦（被折叠/被过滤）：整屏压暗 + 卡片居中底部，仍可继续导览
    spot.classList.add('mask-only');
    spot.style.transform = 'translate(-12px,-12px)';
    spot.style.width = '0px';
    spot.style.height = '0px';
    spot.classList.add('show');
    card.style.top = 'auto';
    card.style.bottom = '24px';
    ring?.classList.remove('show');
    return;
  }
  spot.classList.remove('mask-only');
  const pad = 8;
  spot.style.transform = `translate(${Math.round(pr.left - pad)}px, ${Math.round(pr.top - pad)}px)`;
  spot.style.width = `${Math.round(pr.width + pad * 2)}px`;
  spot.style.height = `${Math.round(pr.height + pad * 2)}px`;
  spot.classList.add('show');

  const sr = step.secondary ? rectOf(step.secondary()) : null;
  if (ring) {
    if (sr) {
      const spad = 6;
      ring.style.transform = `translate(${Math.round(sr.left - spad)}px, ${Math.round(sr.top - spad)}px)`;
      ring.style.width = `${Math.round(sr.width + spad * 2)}px`;
      ring.style.height = `${Math.round(sr.height + spad * 2)}px`;
      ring.classList.add('show');
    } else {
      ring.classList.remove('show');
    }
  }

  // 卡片避让高亮区：目标偏上 → 卡片贴底；目标偏下 → 卡片贴顶
  if (pr.top + pr.height / 2 < window.innerHeight * 0.52) {
    card.style.top = 'auto';
    card.style.bottom = '24px';
  } else {
    card.style.bottom = 'auto';
    card.style.top = '18px';
  }
}

function scheduleRepaint(): void {
  for (const ms of [80, 240, 460, 760]) {
    timers.push(window.setTimeout(() => { if (active) paint(); }, ms));
  }
}

function go(i: number): void {
  // 连点「下一步」时清掉上一轮未触发的重绘定时器，避免叠加
  timers.forEach((t) => clearTimeout(t));
  timers = [];
  idx = Math.max(0, Math.min(STEPS.length - 1, i));
  const step = STEPS[idx];
  const primary = step.target();
  revealTarget(primary);
  revealTarget(step.secondary ? step.secondary() : null);
  renderCard();
  paint();
  const anchor = primary ?? (step.secondary ? step.secondary() : null);
  anchor?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  spot?.classList.add('show');
  card?.classList.add('show');
  scheduleRepaint();
}

function onViewportChange(): void {
  if (!active || paintRaf) return;
  paintRaf = requestAnimationFrame(() => {
    paintRaf = 0;
    paint();
  });
}

function onKeyDown(e: KeyboardEvent): void {
  if (!active) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    close();
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    go(idx + 1);
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    go(idx - 1);
  }
}

function open(): void {
  if (active) return;
  spot = byId('tour-spot');
  ring = byId('tour-ring');
  card = byId('tour-card');
  if (!spot || !card) return;
  // 同屏竞争浮层（新手引导卡刚自动弹开时）先让位，避免两套遮罩叠加
  if (byId('ob-card')?.classList.contains('show')) {
    byId<HTMLButtonElement>('ob-skip')?.click();
  }
  active = true;
  document.addEventListener('scroll', onViewportChange, true);
  window.addEventListener('resize', onViewportChange);
  document.addEventListener('keydown', onKeyDown, true);
  go(0);
}

function close(): void {
  if (!active) return;
  active = false;
  timers.forEach((t) => clearTimeout(t));
  timers = [];
  if (paintRaf) {
    cancelAnimationFrame(paintRaf);
    paintRaf = 0;
  }
  spot?.classList.remove('show');
  ring?.classList.remove('show');
  card?.classList.remove('show');
  document.removeEventListener('scroll', onViewportChange, true);
  window.removeEventListener('resize', onViewportChange);
  document.removeEventListener('keydown', onKeyDown, true);
}

/** 供外部（按钮 / URL 参数 / 自动化）显式拉起导览 */
export function startTour(): void {
  open();
}

export function isTourActive(): boolean {
  return active;
}

/** 绑定入口：顶栏按钮 + ?tour=1（仅显式参数才自动拉起，绝不默认弹出） */
export function bindTour(): void {
  byId('btn-tour')?.addEventListener('click', () => open());
  let auto = false;
  try {
    auto = new URLSearchParams(location.search).get('tour') === '1';
  } catch {
    auto = false;
  }
  if (auto) {
    // 等首屏几何落位再拉起，避免遮罩对着空视口
    timers.push(window.setTimeout(() => { if (!active) open(); }, 900));
  }
}
