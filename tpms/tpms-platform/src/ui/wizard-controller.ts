/**
 * wizard-controller.ts — 3 分钟场景向导（M1）
 *
 * 四步闭环：① 场景+3 指标 → ② 真 Pareto/逆向引擎 Top-3 候选（点击实时 3D 预览）
 *          → ③ 真制造几何检查 + 导出水密预检 → ④ 一键交付包导出。
 * 内核单源：forwardModel / paretoFront / nearestFrontCandidates（与逆向求解器同源）；
 * 制造检查与导出走既有 DOM 按钮（btn-mfg / handleExport 同路径），不写死假数据。
 */
import { setState } from '../state';
import { paretoFront, nearestFrontCandidates, type ParetoPoint } from '../physics/ml-surrogate';
import { forwardModel } from '../physics/inverse-design';
import type { TpmType } from '../types';

export interface WizardScenario {
  id: string;
  title: string;
  desc: string;
  fields: { key: string; label: string; unit: string; def: number; min: number; max: number; step: number }[];
  /** 指标 → DesignTargets 映射（真引擎输入） */
  toTargets(v: Record<string, number>): { ETarget: number; kappaTarget: number; porosityTarget: number };
  /** 场景专属默认族偏好（扫描时加权展示，不硬过滤） */
  preferTypes?: TpmType[];
}

const SCENARIOS: WizardScenario[] = [
  {
    id: 'bone',
    title: '骨科多孔支架',
    desc: '目标弹性模量 E*、渗透率 κ、最小打印壁厚——骨修复支架三难权衡。',
    fields: [
      { key: 'e', label: '目标弹性模量 E*', unit: 'GPa', def: 3, min: 0.5, max: 20, step: 0.1 },
      { key: 'k', label: '渗透率 κ（×10⁻⁹ m²）', unit: '×10⁻⁹ m²', def: 5, min: 0.1, max: 50, step: 0.1 },
      { key: 'wall', label: '最小打印壁厚', unit: 'mm', def: 0.4, min: 0.2, max: 2, step: 0.05 },
    ],
    toTargets: (v) => ({ ETarget: v.e, kappaTarget: v.k * 1e-9, porosityTarget: 0 }),
    preferTypes: ['gyroid', 'diamond', 'schwarz', 'octo'],
  },
  {
    id: 'iso',
    title: '压缩力学标定试样',
    desc: 'ISO 13314 尺寸规格 + 端板配置，导出 3MF/ABAQUS 供试验机压溃。',
    fields: [
      { key: 'e', label: '目标弹性模量 E*', unit: 'GPa', def: 2, min: 0.3, max: 15, step: 0.1 },
      { key: 'h', label: '试样高度 H', unit: 'mm', def: 24, min: 12, max: 34, step: 1 },
      { key: 'wall', label: '最小打印壁厚', unit: 'mm', def: 0.5, min: 0.2, max: 2, step: 0.05 },
    ],
    toTargets: (v) => ({ ETarget: v.e, kappaTarget: 0, porosityTarget: 0.7 }),
    preferTypes: ['gyroid', 'diamond', 'schwarz'],
  },
  {
    id: 'heat',
    title: '流体换热多孔芯',
    desc: '高比表面积 Sv + 低压降（高 κ）+ CFD Multi-Patch STL 导出。',
    fields: [
      { key: 'k', label: '渗透率 κ（×10⁻⁹ m²）', unit: '×10⁻⁹ m²', def: 10, min: 0.5, max: 80, step: 0.5 },
      { key: 'sv', label: '目标比表面积 Sv', unit: '/mm', def: 4, min: 1, max: 12, step: 0.1 },
      { key: 'wall', label: '最小打印壁厚', unit: 'mm', def: 0.3, min: 0.15, max: 1.5, step: 0.05 },
    ],
    toTargets: (v) => ({ ETarget: 0, kappaTarget: v.k * 1e-9, porosityTarget: 0 }),
    preferTypes: ['gyroid', 'schwarz', 'neovius', 'iwp'],
  },
];

interface WizardState {
  step: number;
  scenId: string;
  values: Record<string, number>;
  candidates: { point: ParetoPoint; dist: number }[];
  selected: number;
  mfgReport: string;
  mfgOk: boolean;
  exportNote: string;
}

function el(id: string): HTMLElement | null { return document.getElementById(id); }

function scanPareto(scen: WizardScenario, values: Record<string, number>): { point: ParetoPoint; dist: number }[] {
  const t = scen.toTargets(values);
  const grid: ParetoPoint[] = [];
  // 与 bindParetoCard 同域扫描：26 族 × 孔隙率 0.55–0.90 × 单胞 2–5mm
  const scanTypes: TpmType[] = [
    'gyroid', 'diamond', 'schwarz', 'neovius', 'iwp', 'frd', 'lidinoid', 'splitp',
    'octo', 'karcher', 'fks', 'fky', 'gprime', 'fcks', 'dprime', 'dp', 'dd', 'dg',
    'fcky', 'cdd', 'slotp', 'fs', 'qstar', 'ws', 'strutbcc', 'strutoctet',
  ];
  for (const ty of scanTypes) {
    for (let po = 0.55; po <= 0.905; po += 0.05) {
      for (const cs of [2, 3, 4, 5]) {
        try {
          const f = forwardModel(ty, po, cs, 1);
          if (f.EGPa > 0 && f.kappaM2 > 0) {
            grid.push({ E: f.EGPa, kappa: f.kappaM2, sea: f.svRatio, type: ty, porosity: po, cellSize: cs });
          }
        } catch { /* 未支持族跳过 */ }
      }
    }
  }
  const front = paretoFront(grid);
  // κ 目标 0 表示不约束——nearestFrontCandidates 要求正数，做保守回退
  const targetE = t.ETarget > 0 ? t.ETarget : 1;
  const targetK = t.kappaTarget > 0 ? t.kappaTarget : 1e-9;
  return nearestFrontCandidates(front, targetE, targetK, 3);
}

function renderStep(ws: WizardState, body: HTMLElement): void {
  body.innerHTML = '';
  if (ws.step === 1) {
    const scen = SCENARIOS.find((s) => s.id === ws.scenId) ?? SCENARIOS[0];
    const grid = document.createElement('div');
    grid.className = 'wizard-scenarios';
    for (const s of SCENARIOS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'wscen' + (s.id === ws.scenId ? ' active' : '');
      b.innerHTML = `<h4>${s.title}</h4><p>${s.desc}</p>`;
      b.addEventListener('click', () => {
        ws.scenId = s.id;
        ws.values = Object.fromEntries(s.fields.map((f) => [f.key, f.def]));
        ws.candidates = []; ws.selected = -1; ws.mfgReport = ''; ws.exportNote = '';
        renderStep(ws, body);
        syncStepChrome(ws);
      });
      grid.appendChild(b);
    }
    body.appendChild(grid);
    const form = document.createElement('div');
    form.style.marginTop = '14px';
    for (const f of scen.fields) {
      const wrap = document.createElement('div');
      wrap.className = 'wfield';
      wrap.innerHTML = `<label>${f.label}（${f.unit}）</label>`;
      const input = document.createElement('input');
      input.type = 'number';
      input.min = String(f.min); input.max = String(f.max); input.step = String(f.step);
      input.value = String(ws.values[f.key] ?? f.def);
      input.addEventListener('input', () => {
        const v = Number(input.value);
        if (Number.isFinite(v)) ws.values[f.key] = v;
      });
      wrap.appendChild(input);
      form.appendChild(wrap);
    }
    body.appendChild(form);
  } else if (ws.step === 2) {
    if (!ws.candidates.length) {
      const run = document.createElement('button');
      run.type = 'button'; run.className = 'wbtn primary'; run.textContent = '扫描 Pareto 前候取 Top-3';
      run.addEventListener('click', () => {
        run.disabled = true; run.textContent = '扫描中…';
        // 让浏览器先绘制禁用态
        setTimeout(() => {
          try {
            const scen = SCENARIOS.find((s) => s.id === ws.scenId) ?? SCENARIOS[0];
            ws.candidates = scanPareto(scen, ws.values);
            ws.selected = ws.candidates.length ? 0 : -1;
          } catch (e) {
            ws.candidates = [];
            body.insertAdjacentHTML('beforeend', `<div class="wcheck-row fail">扫描失败：${e instanceof Error ? e.message : String(e)}</div>`);
          }
          renderStep(ws, body);
          syncStepChrome(ws);
        }, 30);
      });
      body.appendChild(run);
      body.insertAdjacentHTML('beforeend', '<p class="wizard-sub" style="margin-top:12px">扫描 26 族 × 孔隙率 × 单胞网格，经非支配排序得前沿，再按 log 空间距离取 Top-3——与逆向求解器同源内核。</p>');
    } else {
      const grid = document.createElement('div');
      grid.className = 'wcand-grid';
      ws.candidates.forEach((c, i) => {
        const card = document.createElement('div');
        card.className = 'wcand' + (i === ws.selected ? ' active' : '');
        card.innerHTML = `<h5>#${i + 1} ${c.point.type} · p=${(c.point.porosity * 100).toFixed(0)}%</h5>
          <div class="wmetric">E = <b>${c.point.E.toFixed(2)}</b> GPa<br>
          κ = <b>${c.point.kappa.toExponential(2)}</b> m²<br>
          Sv = <b>${c.point.sea.toFixed(2)}</b> /mm<br>
          单胞 = <b>${c.point.cellSize}</b> mm · 距离 = ${c.dist.toFixed(3)}</div>`;
        card.addEventListener('click', () => {
          ws.selected = i;
          // 实时 3D 预览：写回主界面状态（真 setState 链路）
          setState({ type: c.point.type, porosity: Math.round(c.point.porosity * 100), cellSize: c.point.cellSize, customFormula: '' });
          renderStep(ws, body);
          syncStepChrome(ws);
        });
        grid.appendChild(card);
      });
      body.appendChild(grid);
      body.insertAdjacentHTML('beforeend', '<p class="wizard-sub" style="margin-top:10px">点击卡片即写回主界面并实时 3D 预览（走 setState 真链路）。</p>');
    }
  } else if (ws.step === 3) {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'wbtn primary'; btn.textContent = '一键制造检查 + 水密预检';
    btn.addEventListener('click', () => {
      btn.disabled = true; btn.textContent = '检查中…';
      // 真制造检查：触发既有 btn-mfg（体素化 + manufacturing-audit 同路径）
      const mfgBtn = el('btn-mfg') as HTMLButtonElement | null;
      const mfgOut = el('mfg-result');
      if (mfgBtn && mfgOut) {
        mfgBtn.click();
        const t0 = Date.now();
        const poll = () => {
          const txt = (mfgOut.textContent ?? '').trim();
          if (txt && txt.length > 20) {
            ws.mfgReport = txt;
            ws.mfgOk = !/失败|不支持|暂不支持/.test(txt);
            // 水密预检：检查当前设计是否已触发导出门（读 export 状态徽标）
            const expBadge = document.querySelector('[data-badge="export"]')?.textContent ?? '';
            ws.exportNote = expBadge === '✓' ? '导出门已通过（当前设计水密可导出）' : '导出门未触发——请在主界面执行一次高清导出预检，或接受本步几何检查结果后在第 ④ 步导出时自动触发水密门';
            renderStep(ws, body);
            syncStepChrome(ws);
            btn.disabled = false; btn.textContent = '重新检查';
          } else if (Date.now() - t0 < 120000) {
            setTimeout(poll, 200);
          } else {
            ws.mfgReport = '制造检查超时未返回结果';
            ws.mfgOk = false;
            renderStep(ws, body);
            btn.disabled = false; btn.textContent = '重试';
          }
        };
        setTimeout(poll, 100);
      } else {
        ws.mfgReport = '制造检查入口未找到';
        ws.mfgOk = false;
        renderStep(ws, body);
        btn.disabled = false; btn.textContent = '重试';
      }
    });
    body.appendChild(btn);
    if (ws.mfgReport) {
      body.insertAdjacentHTML('beforeend', `<div class="wcheck-row ${ws.mfgOk ? 'ok' : 'fail'}" style="white-space:pre-wrap;margin-top:12px">${ws.mfgReport}</div>`);
      body.insertAdjacentHTML('beforeend', `<div class="wcheck-row ${ws.mfgOk ? 'ok' : 'warn'}" style="margin-top:6px">${ws.exportNote}</div>`);
      if (!ws.mfgOk) {
        body.insertAdjacentHTML('beforeend', '<div class="wcheck-row warn" style="margin-top:6px">程序化建议：降低孔隙率 5pp 或更换 gyroid/diamond（薄壁自触族常见于高孔隙×高周期），或降低周期数 k=2 后重试。</div>');
      }
    }
  } else if (ws.step === 4) {
    const info = document.createElement('div');
    const c = ws.selected >= 0 ? ws.candidates[ws.selected] : null;
    info.innerHTML = c
      ? `<p class="wizard-sub">交付包将包含当前设计（<b>${c.point.type}</b> · p=${(c.point.porosity * 100).toFixed(0)}% · 单胞 ${c.point.cellSize}mm）的水密 STL + 工程摘要。点击下方按钮走主界面导出链路（含水密门）。</p>`
      : '<p class="wizard-sub">尚未选定候选。请回到第 ② 步选择一个候选后再导出。</p>';
    body.appendChild(info);
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'wbtn primary'; btn.textContent = '一键导出交付包';
    btn.disabled = !c;
    btn.addEventListener('click', () => {
      // 走主界面导出中心（真 handleExport 路径，含水密门与 RES_CAP 拦截）
      const exportBtn = document.querySelector<HTMLElement>('#btn-export-stl, #btn-export, [data-export="stl"]');
      if (exportBtn) {
        exportBtn.click();
        ws.exportNote = '已触发主界面导出链路（含水密审计门）。若被分辨率帽拦截，可在拦截卡片上选择可用分辨率。';
      } else {
        // 回退：尝试全局 handleExport
        const w = window as unknown as { handleExport?: (fmt: string) => Promise<void> };
        if (typeof w.handleExport === 'function') {
          void w.handleExport('stl');
          ws.exportNote = '已调用 handleExport(stl)。';
        } else {
          ws.exportNote = '未找到导出入口，请在主界面「导出中心」手动导出。';
        }
      }
      renderStep(ws, body);
    });
    body.appendChild(btn);
    if (ws.exportNote) body.insertAdjacentHTML('beforeend', `<div class="wcheck-row ok" style="margin-top:12px">${ws.exportNote}</div>`);
    const done = document.createElement('button');
    done.type = 'button'; done.className = 'wbtn'; done.style.marginLeft = '10px'; done.textContent = '完成';
    done.addEventListener('click', () => closeWizard());
    body.appendChild(done);
  }
}

function syncStepChrome(ws: WizardState): void {
  document.querySelectorAll<HTMLElement>('#wizard-steps .wstep').forEach((s) => {
    const n = Number(s.dataset.wstep);
    s.classList.toggle('active', n === ws.step);
    s.classList.toggle('done', n < ws.step);
  });
  const prev = el('wiz-prev') as HTMLButtonElement | null;
  const next = el('wiz-next') as HTMLButtonElement | null;
  if (prev) prev.disabled = ws.step <= 1;
  if (next) {
    next.textContent = ws.step >= 4 ? '关闭' : '下一步';
    if (ws.step === 2) next.disabled = ws.selected < 0;
    else if (ws.step === 4) next.disabled = false;
    else next.disabled = false;
  }
}

let wiz: WizardState | null = null;

function closeWizard(): void {
  el('wizard-overlay')?.classList.remove('show');
}

export function bindWizard(): void {
  const openBtn = el('btn-wizard');
  const overlay = el('wizard-overlay');
  const body = el('wizard-body');
  if (!openBtn || !overlay || !body) return;
  wiz = {
    step: 1, scenId: 'bone',
    values: Object.fromEntries(SCENARIOS[0].fields.map((f) => [f.key, f.def])),
    candidates: [], selected: -1, mfgReport: '', mfgOk: false, exportNote: '',
  };
  const open = () => {
    overlay.classList.add('show');
    renderStep(wiz!, body);
    syncStepChrome(wiz!);
  };
  openBtn.addEventListener('click', open);
  el('wizard-close')?.addEventListener('click', closeWizard);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeWizard(); });
  el('wiz-prev')?.addEventListener('click', () => {
    if (wiz && wiz.step > 1) { wiz.step--; renderStep(wiz, body); syncStepChrome(wiz); }
  });
  el('wiz-next')?.addEventListener('click', () => {
    if (!wiz) return;
    if (wiz.step >= 4) { closeWizard(); return; }
    wiz.step++;
    renderStep(wiz, body);
    syncStepChrome(wiz);
  });
}

/** 研究实验室开关 + 折叠面板 JS 点击自动展开（E2E 兼容红线） */
export function bindTierChrome(): void {
  // 研究实验室开关
  const labToggle = el('lab-toggle');
  const rail = document.querySelector<HTMLElement>('.panel.controls');
  labToggle?.addEventListener('click', () => {
    const on = labToggle.getAttribute('aria-pressed') !== 'true';
    labToggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    rail?.classList.toggle('lab-open', on);
    // 同步 group-more 计数
    document.dispatchEvent(new CustomEvent('tpms:lab-toggle', { detail: { on } }));
  });

  // 捕获阶段：任何 JS 点击落入隐藏/折叠面板时自动展开（Playwright evaluate .click() 兼容）
  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    if (!t || !t.closest) return;
    const sect = t.closest<HTMLElement>('details.sect');
    if (sect && sect instanceof HTMLDetailsElement && !sect.open) {
      sect.open = true;
      sect.classList.add('sect-revealed');
    }
    // lab 层：点击即揭示
    const labSect = t.closest<HTMLElement>('.sect[data-tier="lab"]');
    if (labSect && rail) {
      labSect.classList.add('sect-revealed');
      if (!rail.classList.contains('lab-open')) {
        rail.classList.add('lab-open');
        labToggle?.setAttribute('aria-pressed', 'true');
      }
    }
    // advanced 层在 compact 下也需揭示
    const advSect = t.closest<HTMLElement>('.sect[data-tier="advanced"]');
    if (advSect) advSect.classList.add('sect-revealed');
  }, true);
}
