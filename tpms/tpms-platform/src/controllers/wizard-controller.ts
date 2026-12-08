/**
 * wizard-controller.ts — 3 分钟场景向导（M1 + Antigravity 返工修订）
 *
 * 四步闭环：① 场景+3 指标 → ② 真 Pareto/逆向引擎 Top-3 候选（点击经 deps.applyCandidate
 *          走 setState+syncUI+updateBadges+updateStructureDesc+scheduleRebuild 真重建链）
 *          → ③ 真制造几何检查 + 导出门矩阵水密预检（buildExportBlockRecommendations 程序化建议）
 *          → ④ deps.exportPackage 触发 handleExport('pkg') 交付包导出（关闭遮罩不挡拦截卡）。
 * 内核单源：forwardModel / paretoFront / nearestFrontCandidates + export-gate-recs 矩阵。
 */
import type { AppStatePatch } from '../state';
import { paretoFront, nearestFrontCandidates, type ParetoPoint } from '../physics/ml-surrogate';
import { forwardModel } from '../physics/inverse-design';
import { getExportGateMatrix, buildExportBlockRecommendations } from '../core/export-gate-recs';
import type { TpmType } from '../types';

export interface WizardDeps {
  /** 写回主界面并完成 3D 重建（setState+syncUI+updateBadges+updateStructureDesc+scheduleRebuild） */
  applyCandidate(patch: AppStatePatch): void;
  /** 关闭向导遮罩并触发交付包导出（handleExport('pkg')，不挡 #block-card） */
  exportPackage(): void;
  flashToast(msg: string): void;
}

export interface WizardScenario {
  id: string;
  title: string;
  desc: string;
  fields: { key: string; label: string; unit: string; def: number; min: number; max: number; step: number }[];
  toTargets(v: Record<string, number>): { ETarget: number; kappaTarget: number; porosityTarget: number };
  /** 场景偏好族（扫描结果优先呈现这些族，其余如实标注为补充候选） */
  preferTypes: TpmType[];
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
  candidates: { point: ParetoPoint; dist: number; preferred: boolean }[];
  selected: number;
  /** 第 3 步：制造检查结果文本 */
  mfgReport: string;
  mfgOk: boolean;
  /** 第 3 步：水密预检（矩阵实测）与壁厚判定 */
  watertightNote: string;
  watertightOk: boolean;
  wallNote: string;
  /** 第 3 步：程序化替代建议（buildExportBlockRecommendations，非硬编码） */
  recLines: string[];
  /** 第 4 步：导出触发说明（与第 3 步水密预检分账，防串台） */
  exportNote: string;
}

function el(id: string): HTMLElement | null { return document.getElementById(id); }

/** ParetoPoint.cellSize=物理单胞 mm；AppState.cellSize=周期数 k、specimenSizeMm=物理总宽 mm */
function candidateToPatch(scen: WizardScenario, p: ParetoPoint, values: Record<string, number>): AppStatePatch {
  const cellMm = p.cellSize;
  let periods = 3;
  let specimen: number | undefined = +(3 * cellMm).toFixed(2);
  if (scen.id === 'iso') {
    // 压缩试样场景：specimenSizeMm 同步用户填的 H（物理总宽/高度口径），周期数按 H/单胞 取整
    const h = values.h;
    specimen = Number.isFinite(h) && h > 0 ? h : +(3 * cellMm).toFixed(2);
    periods = Math.max(1, Math.min(5, Math.round(specimen / Math.max(0.5, cellMm))));
  }
  return {
    type: p.type as never,
    porosity: Math.round(p.porosity * 100),
    cellSize: periods,
    specimenSizeMm: specimen,
    customFormula: '',
  };
}

function scanPareto(scen: WizardScenario, values: Record<string, number>): { point: ParetoPoint; dist: number; preferred: boolean }[] {
  const t = scen.toTargets(values);
  const grid: ParetoPoint[] = [];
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
  const targetE = t.ETarget > 0 ? t.ETarget : 1;
  const targetK = t.kappaTarget > 0 ? t.kappaTarget : 1e-9;
  const raw = nearestFrontCandidates(front, targetE, targetK, 8);
  // preferTypes 消费：场景偏好族优先呈现，其余如实标注为补充候选（按距离稳定排序）
  const preferredSet = new Set(scen.preferTypes as string[]);
  const withFlag = raw.map((r) => ({ ...r, preferred: preferredSet.has(String(r.point.type)) }));
  withFlag.sort((a, b) => {
    if (a.preferred !== b.preferred) return a.preferred ? -1 : 1;
    return a.dist - b.dist;
  });
  return withFlag.slice(0, 3);
}

function renderStep(ws: WizardState, body: HTMLElement, deps: WizardDeps): void {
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
        ws.candidates = []; ws.selected = -1;
        ws.mfgReport = ''; ws.mfgOk = false;
        ws.watertightNote = ''; ws.watertightOk = false; ws.wallNote = '';
        ws.recLines = []; ws.exportNote = '';
        renderStep(ws, body, deps);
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
      run.type = 'button'; run.className = 'wbtn primary'; run.textContent = '扫描 Pareto 前沿取 Top-3';
      run.addEventListener('click', () => {
        run.disabled = true; run.textContent = '扫描中…';
        setTimeout(() => {
          try {
            const scen = SCENARIOS.find((s) => s.id === ws.scenId) ?? SCENARIOS[0];
            ws.candidates = scanPareto(scen, ws.values);
            ws.selected = ws.candidates.length ? 0 : -1;
          } catch (e) {
            ws.candidates = [];
            body.insertAdjacentHTML('beforeend', `<div class="wcheck-row fail">扫描失败：${e instanceof Error ? e.message : String(e)}</div>`);
          }
          renderStep(ws, body, deps);
          syncStepChrome(ws);
        }, 30);
      });
      body.appendChild(run);
      body.insertAdjacentHTML('beforeend', '<p class="wizard-sub" style="margin-top:12px">扫描 26 族 × 孔隙率 × 单胞网格，经非支配排序得前沿，再按 log 空间距离取 Top-3——与逆向求解器同源内核。场景偏好族优先呈现。</p>');
    } else {
      const grid = document.createElement('div');
      grid.className = 'wcand-grid';
      ws.candidates.forEach((c, i) => {
        const card = document.createElement('div');
        card.className = 'wcand' + (i === ws.selected ? ' active' : '');
        card.innerHTML = `<h5>#${i + 1} ${c.point.type} · p=${(c.point.porosity * 100).toFixed(0)}%${c.preferred ? ' <span class="tier-badge badge-eng">偏好</span>' : ' <span class="tier-badge badge-lab">补充</span>'}</h5>
          <div class="wmetric">E = <b>${c.point.E.toFixed(2)}</b> GPa<br>
          κ = <b>${c.point.kappa.toExponential(2)}</b> m²<br>
          Sv = <b>${c.point.sea.toFixed(2)}</b> /mm<br>
          单胞 = <b>${c.point.cellSize}</b> mm · 距离 = ${c.dist.toFixed(3)}</div>`;
        card.addEventListener('click', () => {
          ws.selected = i;
          // 真重建链：setState+syncUI+updateBadges+updateStructureDesc+scheduleRebuild（deps 注入）
          const scen = SCENARIOS.find((s) => s.id === ws.scenId) ?? SCENARIOS[0];
          deps.applyCandidate(candidateToPatch(scen, c.point, ws.values));
          renderStep(ws, body, deps);
          syncStepChrome(ws);
        });
        grid.appendChild(card);
      });
      body.appendChild(grid);
      body.insertAdjacentHTML('beforeend', '<p class="wizard-sub" style="margin-top:10px">点击卡片即写回主界面并完成 3D 重建（setState→syncUI→updateBadges→updateStructureDesc→scheduleRebuild）。偏好=场景推荐族，补充=前沿上其他可行妥协。</p>');
    }
  } else if (ws.step === 3) {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'wbtn primary'; btn.textContent = '一键制造检查 + 水密预检';
    btn.addEventListener('click', () => {
      btn.disabled = true; btn.textContent = '检查中…';
      // 清空旧结果防误读（Antigravity 返工 #3）
      const mfgOut = el('mfg-result');
      const prevText = mfgOut ? (mfgOut.textContent ?? '') : '';
      if (mfgOut) { mfgOut.textContent = ''; mfgOut.style.display = 'none'; }
      ws.mfgReport = ''; ws.watertightNote = ''; ws.wallNote = ''; ws.recLines = [];
      // 真制造检查：触发既有 btn-mfg（体素化 + manufacturing-audit 同路径）
      const mfgBtn = el('btn-mfg') as HTMLButtonElement | null;
      if (mfgBtn && mfgOut) {
        mfgBtn.click();
        const t0 = Date.now();
        const poll = () => {
          const txt = (mfgOut.textContent ?? '').trim();
          // 仅在文本变化且非空时采信（防旧结果串台）
          if (txt && txt.length > 20 && txt !== prevText) {
            ws.mfgReport = txt;
            ws.mfgOk = !/失败|不支持|暂不支持/.test(txt);
            // 壁厚判定（结合用户输入的最小打印壁厚）
            const scen = SCENARIOS.find((s) => s.id === ws.scenId) ?? SCENARIOS[0];
            const wall = ws.values.wall ?? scen.fields.find((f) => f.key === 'wall')?.def ?? 0.4;
            const wallMatch = /最小壁厚[^：]*：\s*([\d.]+)/.exec(txt);
            const measuredWall = wallMatch ? Number(wallMatch[1]) : null;
            ws.wallNote = measuredWall != null
              ? (measuredWall >= wall
                ? `壁厚判定：实测 ${measuredWall} mm ≥ 要求 ${wall} mm（合格）`
                : `壁厚判定：实测 ${measuredWall} mm < 要求 ${wall} mm（不合格）`)
              : `壁厚要求 ${wall} mm（制造检查输出未含 medial 壁厚字段，仅展示原始报告）`;
            // 水密预检：导出门矩阵实测（Antigravity 返工 #3 + M2 ISO periods 精确换算）
            const sel = ws.selected >= 0 ? ws.candidates[ws.selected] : null;
            if (sel) {
              const scen = SCENARIOS.find((s) => s.id === ws.scenId) ?? SCENARIOS[0];
              const patch = candidateToPatch(scen, sel.point, ws.values);
              const actualK = String(patch.cellSize ?? 3);
              const matrix = getExportGateMatrix();
              const fam = matrix.families[String(sel.point.type)];
              const passes = fam?.passByK[actualK] === true || fam?.passAllK === true;
              ws.watertightOk = passes;
              ws.watertightNote = passes
                ? `水密预判：${sel.point.type} k=${actualK} 在导出门矩阵实测通过（${matrix.generatedAt}，RES_CAP_HD=${matrix.resCapHd}）`
                : `水密预判：${sel.point.type} k=${actualK} 未通过导出门矩阵（${matrix.generatedAt} 实测）`;
              if (!passes) {
                ws.recLines = buildExportBlockRecommendations({ type: String(sel.point.type), cellSize: Number(actualK) });
              }
            } else {
              ws.watertightNote = '未选定候选，无法做矩阵水密预判';
              ws.watertightOk = false;
            }
            renderStep(ws, body, deps);
            syncStepChrome(ws);
            btn.disabled = false; btn.textContent = '重新检查';
          } else if (Date.now() - t0 < 120000) {
            setTimeout(poll, 200);
          } else {
            ws.mfgReport = '制造检查超时未返回结果';
            ws.mfgOk = false;
            renderStep(ws, body, deps);
            btn.disabled = false; btn.textContent = '重试';
          }
        };
        setTimeout(poll, 100);
      } else {
        ws.mfgReport = '制造检查入口未找到';
        ws.mfgOk = false;
        renderStep(ws, body, deps);
        btn.disabled = false; btn.textContent = '重试';
      }
    });
    body.appendChild(btn);
    if (ws.mfgReport) {
      body.insertAdjacentHTML('beforeend', `<div class="wcheck-row ${ws.mfgOk ? 'ok' : 'fail'}" style="white-space:pre-wrap;margin-top:12px">${ws.mfgReport}</div>`);
    }
    if (ws.wallNote) {
      body.insertAdjacentHTML('beforeend', `<div class="wcheck-row ${/合格/.test(ws.wallNote) ? 'ok' : 'warn'}" style="margin-top:6px">${ws.wallNote}</div>`);
    }
    if (ws.watertightNote) {
      body.insertAdjacentHTML('beforeend', `<div class="wcheck-row ${ws.watertightOk ? 'ok' : 'warn'}" style="margin-top:6px">${ws.watertightNote}</div>`);
    }
    for (const rec of ws.recLines) {
      body.insertAdjacentHTML('beforeend', `<div class="wcheck-row warn" style="margin-top:4px">${rec}</div>`);
    }
  } else if (ws.step === 4) {
    const info = document.createElement('div');
    const c = ws.selected >= 0 ? ws.candidates[ws.selected] : null;
    info.innerHTML = c
      ? `<p class="wizard-sub">交付包将包含当前设计（<b>${c.point.type}</b> · p=${(c.point.porosity * 100).toFixed(0)}% · 单胞 ${c.point.cellSize}mm）的水密 STL + 工程摘要 + 设计溯源 JSON。点击下方按钮触发 <b>handleExport('pkg')</b> 真交付包导出（含水密审计门）。</p>`
      : '<p class="wizard-sub">尚未选定候选。请回到第 ② 步选择一个候选后再导出。</p>';
    body.appendChild(info);
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'wbtn primary'; btn.textContent = '一键导出交付包';
    btn.disabled = !c;
    btn.addEventListener('click', () => {
      // 真交付包导出：deps 注入，关闭遮罩不挡 #block-card 拦截卡（Antigravity 返工 #2）
      deps.exportPackage();
      ws.exportNote = '已触发 handleExport(pkg) 交付包导出（含水密审计门与分辨率帽拦截卡）。';
      renderStep(ws, body, deps);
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
    else next.disabled = false;
  }
}

let wiz: WizardState | null = null;

function closeWizard(): void {
  el('wizard-overlay')?.classList.remove('show');
}

export function bindWizard(deps: WizardDeps): void {
  const openBtn = el('btn-wizard');
  const overlay = el('wizard-overlay');
  const body = el('wizard-body');
  if (!openBtn || !overlay || !body) return;
  wiz = {
    step: 1, scenId: 'bone',
    values: Object.fromEntries(SCENARIOS[0].fields.map((f) => [f.key, f.def])),
    candidates: [], selected: -1,
    mfgReport: '', mfgOk: false,
    watertightNote: '', watertightOk: false, wallNote: '',
    recLines: [], exportNote: '',
  };
  const open = () => {
    overlay.classList.add('show');
    renderStep(wiz!, body, deps);
    syncStepChrome(wiz!);
  };
  openBtn.addEventListener('click', open);
  el('wizard-close')?.addEventListener('click', closeWizard);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeWizard(); });
  // Esc 关闭向导（Antigravity 返工 #4）
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay.classList.contains('show')) closeWizard();
  });
  el('wiz-prev')?.addEventListener('click', () => {
    if (wiz && wiz.step > 1) {
      wiz.step--;
      // 进入第 3 步前确保候选状态已写回并完成重建（Antigravity 返工 #1）
      if (wiz.step === 3 && wiz.selected >= 0) {
        const scen = SCENARIOS.find((s) => s.id === wiz!.scenId) ?? SCENARIOS[0];
        deps.applyCandidate(candidateToPatch(scen, wiz.candidates[wiz.selected].point, wiz.values));
      }
      renderStep(wiz, body, deps);
      syncStepChrome(wiz);
    }
  });
  el('wiz-next')?.addEventListener('click', () => {
    if (!wiz) return;
    if (wiz.step >= 4) { closeWizard(); return; }
    wiz.step++;
    // 进入第 3 步前确保候选状态已写回并完成重建（Antigravity 返工 #1）
    if (wiz.step === 3 && wiz.selected >= 0) {
      const scen = SCENARIOS.find((s) => s.id === wiz!.scenId) ?? SCENARIOS[0];
      deps.applyCandidate(candidateToPatch(scen, wiz.candidates[wiz.selected].point, wiz.values));
    }
    renderStep(wiz, body, deps);
    syncStepChrome(wiz);
  });
}

/** 研究实验室开关 + 折叠面板 JS 点击自动展开（E2E 兼容红线） */
export function bindTierChrome(): void {
  const labToggle = el('lab-toggle');
  const rail = document.querySelector<HTMLElement>('.panel.controls');
  labToggle?.addEventListener('click', () => {
    const on = labToggle.getAttribute('aria-pressed') !== 'true';
    labToggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    rail?.classList.toggle('lab-open', on);
    document.dispatchEvent(new CustomEvent('tpms:lab-toggle', { detail: { on } }));
  });

  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    if (!t || !t.closest) return;
    const sect = t.closest<HTMLElement>('details.sect');
    if (sect && sect instanceof HTMLDetailsElement && !sect.open) {
      sect.open = true;
      sect.classList.add('sect-revealed');
    }
    const labSect = t.closest<HTMLElement>('.sect[data-tier="lab"]');
    if (labSect && rail) {
      labSect.classList.add('sect-revealed');
      if (!rail.classList.contains('lab-open')) {
        rail.classList.add('lab-open');
        labToggle?.setAttribute('aria-pressed', 'true');
      }
    }
    const advSect = t.closest<HTMLElement>('.sect[data-tier="advanced"]');
    if (advSect) advSect.classList.add('sect-revealed');
  }, true);
}
