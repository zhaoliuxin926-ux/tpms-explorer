/**
 * sidebar-controller.ts — 侧栏任务流徽章、分组揭示、搜索过滤、视图模式切换（M2 解耦）
 * 依赖：state（getState）、ui/toast 不需要；geometryStateKey/taskFlow 由 main.ts 注入。
 */
import { getState } from '../state';

export interface TaskFlow {
  mfgSig: string | null;
  exportSig: string | null;
  paretoDone: boolean;
  expfitDone: boolean;
}

export interface SidebarDeps {
  geometryStateKey(s: Readonly<ReturnType<typeof getState>>): string;
  taskFlow: TaskFlow;
}

let deps: SidebarDeps | null = null;

export function refreshTaskFlow(): void {
  if (!deps) return;
  const sig = deps.geometryStateKey(getState());
  const badge = (name: string, state: 'done' | 'stale' | 'none', title = ''): void => {
    const el = document.querySelector<HTMLElement>(`[data-badge="${name}"]`);
    if (!el) return;
    el.className = 'tf-badge' + (state === 'none' ? '' : ' ' + state);
    el.textContent = state === 'done' ? '✓' : state === 'stale' ? '!' : '';
    el.title = title;
  };
  badge('design', 'done');
  badge('candidate', deps.taskFlow.paretoDone ? 'done' : 'none');
  badge('mfg', deps.taskFlow.mfgSig == null ? 'none' : deps.taskFlow.mfgSig === sig ? 'done' : 'stale',
    deps.taskFlow.mfgSig != null && deps.taskFlow.mfgSig !== sig ? '设计已变更，制造检查结果过期——请重跑第③步' : '');
  badge('export', deps.taskFlow.exportSig == null ? 'none' : deps.taskFlow.exportSig === sig ? 'done' : 'stale',
    deps.taskFlow.exportSig != null && deps.taskFlow.exportSig !== sig ? '设计已变更，已导出文件不再对应当前设计' : '');
  badge('analyze', deps.taskFlow.expfitDone ? 'done' : 'none');
}

export function refreshGroupMoreButtons(): void {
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

export function revealTargetForNavigation(target: HTMLElement | null): void {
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
        e.stopPropagation();
      }
    });
  });
  refreshTaskFlow();
}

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

/** 初始化侧栏控制器（注入依赖并绑定 DOM 事件） */
export function bindSidebarController(d: SidebarDeps): void {
  deps = d;
  bindTaskFlowCard();
  bindSidebarSearchAndMode();
}
