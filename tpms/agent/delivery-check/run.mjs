// delivery-check/run.mjs —— 验收编排：入口读入 → 清单与路径安全 → 逐件完整性 → STL/INP 独立读回 → 报告语义 → 判定。
// 验收只读：不改名、不补文件、不在输入目录写任何东西。容差口径见各常量注释（与 TOLERANCES 表一致）。
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { BudgetError, MATERIALS, memberNameProblem, mk, resolveMember, sha16 } from './common.mjs';
import { analyzeStl, stlStructuralChecks, STL_LIMITS } from './stl.mjs';
import { readInp, INP_LIMITS } from './inp.mjs';
import { REPORT_LIMITS, identifyReport, reportChecks } from './report.mjs';

export const SIZE_REL_TOL = 0.02;   // STL 三轴跨度：±2%·L（G60：20±0.4 mm）
const POR_REPORT_TOL = 2e-5;        // STL 闭合体积孔隙率 vs 报告 meshPorosity（小数）
const LEGACY_BASIS_TOL = 0.01;      // 旧版报告（定向前口径）与 STL 真值的已知偏离带（实测最大 0.34pp）
const ROUND6 = 5.01e-7;             // 报告 6 位小数舍入
const REL_TOL = 1e-9;               // INP 坐标/棱长/材料相对容差（导出为 double 最短往返十进制）
const DISP_TOL = 5e-7;              // 位移导出精度 toFixed(6) 的半单位
const AXES = 'xyz';

/** 圆柱容器的体素中心计数（导出器 voxel-model.ts insideCount 的独立实现）：
 *  中心归一坐标 a_i = 2(i+0.5)/R − 1，判据 a_x² + a_y² < 1；|a_z| < 1 对全部中心恒成立 → 每层同数。 */
export function cylinderInsideCount(R) {
  let per = 0;
  for (let i = 0; i < R; i++) for (let j = 0; j < R; j++) {
    const ax = 2 * (i + 0.5) / R - 1, ay = 2 * (j + 0.5) / R - 1;
    if (ax * ax + ay * ay < 1) per++;
  }
  return per * R;
}

const fmt = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : String(v));
const pp = (v) => (v * 100).toFixed(3); // 小数差 → 百分点

/** 关键字序列摘要：连续重复合并（NSET×8），标注单元类型与输出种类 */
function kwSequence(list) {
  const out = [];
  for (const k of list) {
    const tag = k.name + (k.params.TYPE ? `:${k.params.TYPE}` : '') + (k.params.FIELD !== undefined ? '(FIELD)' : k.params.HISTORY !== undefined ? '(HISTORY)' : '');
    const last = out.at(-1);
    if (last && last.tag === tag) last.n++; else out.push({ tag, n: 1 });
  }
  return out.map((o) => o.tag + (o.n > 1 ? `×${o.n}` : '')).join(' → ');
}

/** STL 闭合体积孔隙率：分母 = 容器体积（立方体 L³ / 圆柱 π(L/2)²·L）。仅在网格闭合时调用。 */
function stlPorosity(stl, exp) {
  const cylinder = exp.container === 'cylinder';
  const envelope = cylinder ? Math.PI * (exp.L / 2) ** 2 * exp.L : exp.L ** 3;
  return { p: 1 - Math.abs(stl.signedVolume) / envelope, envelope, envLabel: cylinder ? `π(L/2)²·L=${fmt(envelope, 3)} mm³` : `L³=${fmt(envelope, 3)} mm³` };
}

// ── STL：结构/坐标/拓扑/几何 ──
function stlChecks(stl, doc, exp) {
  const g = doc.geometry ?? {};
  const { checks: c, usable } = stlStructuralChecks(stl, g.watertight);
  if (stl.fatal) {
    c.push(mk('stl.content', 'STL 坐标/拓扑/尺寸/孔隙率', 'unsupported', { reason: 'STL 文件级结构不合法，未执行读回' }));
    return c;
  }
  c.push(mk('stl.counts', 'STL 三角/顶点数与报告一致', stl.triCount !== g.triCount ? 'fail' : stl.vertexCount !== g.vertCount ? 'warn' : 'pass', {
    measured: `三角 ${stl.triCount} / 顶点 ${stl.vertexCount}`, expected: `三角 ${g.triCount} / 顶点 ${g.vertCount}`,
    reason: stl.triCount !== g.triCount ? '三角数与报告不符——STL 与报告不是同一版' : stl.vertexCount !== g.vertCount ? '重建顶点数与报告不同：存在重合顶点被归并或近重合顶点未归并' : undefined,
  }));
  const sizeTol = SIZE_REL_TOL * exp.L;
  const sizeBad = stl.spans.map((s, a) => ({ axis: AXES[a], span: s })).filter((o) => Math.abs(o.span - exp.L) > sizeTol);
  c.push(mk('stl.size', `STL 三轴跨度（L=${exp.L} mm，每轴 ±${fmt(sizeTol, 4)} mm）`, sizeBad.length ? 'fail' : 'pass', {
    measured: stl.spans.map((s) => fmt(s, 4)).join(' / ') + ' mm', expected: `${exp.L} / ${exp.L} / ${exp.L} mm`, unit: 'mm', tolerance: `±${(SIZE_REL_TOL * 100).toFixed(0)}%`,
    reason: sizeBad.length ? `${sizeBad.map((o) => `${o.axis} 轴 ${fmt(o.span, 4)} mm`).join('、')} 与报告总宽不符——尺寸错配（疑似混入另一版设计或缩放错误）` : undefined,
    next: sizeBad.length ? '核对设计文件的 specimenSizeMm，重新导出整套交付件' : undefined,
  }));
  if (!usable) {
    c.push(mk('stl.porosity', 'STL 孔隙率（闭合体积 / 容器体积）', 'unsupported', { reason: '网格存在坏边/退化面/非有限坐标，闭合体积不成立，孔隙率未核算' }));
    return c;
  }
  const { p, envLabel } = stlPorosity(stl, exp);
  const diff = Math.abs(p - g.meshPorosity);
  // 旧版报告（无 meshPorosityBasis）的 meshPorosity 在导出器全局定向传播之前计算：原始网格含绕向不一致
  // 三角时偏离 STL 真值（实测各族 0~0.34pp）。三角/顶点数逐位一致且差在 1pp 内 → 同一几何的报告口径偏差（提示）。
  const exactBasis = g.meshPorosityBasis === 'exported-stl-closed-volume';
  const sameGeometry = stl.triCount === g.triCount && stl.vertexCount === g.vertCount;
  const legacyOffset = !exactBasis && sameGeometry && diff < LEGACY_BASIS_TOL;
  c.push(mk('stl.porosity_vs_report', 'STL 孔隙率 vs 报告 meshPorosity', diff < POR_REPORT_TOL ? 'pass' : legacyOffset ? 'warn' : 'fail', {
    measured: fmt(p, 6), expected: g.meshPorosity, unit: '小数', tolerance: exactBasis || !legacyOffset ? `abs 差 < ${POR_REPORT_TOL}` : '旧版报告口径：三角/顶点数一致且 abs 差 < 0.01',
    source: `p = 1 − |闭合三角面体积| / ${envLabel}；体积 ${fmt(Math.abs(stl.signedVolume), 3)} mm³`,
    reason: diff < POR_REPORT_TOL ? `相差 ${pp(diff)} pp（报告 6 位小数舍入 ≤5e-7 + 文件 float32/1e-5 mm 量化）`
      : legacyOffset ? `相差 ${pp(diff)} pp：报告 meshPorosity 取自全局定向传播前的索引流（旧版 CLI 口径，原始网格含绕向不一致三角时偏离交付 STL 真值）；三角数/顶点数与报告逐位一致，判为同一几何的报告口径偏差——孔隙率以本工具的 STL 读回值为准`
        : `相差 ${pp(diff)} pp——STL 与报告不是同一版几何${sameGeometry ? '' : '（三角/顶点数亦不符）'}`,
    next: diff < POR_REPORT_TOL ? undefined : legacyOffset ? '用新版 CLI 重新导出可得到与文件一致的真实孔隙率' : '重新导出整套交付件（不要单独替换 STL 或报告）',
  }));
  const dev = Math.abs(p - exp.target);
  c.push(mk('stl.porosity_vs_target', `STL 孔隙率 vs 目标 ${fmt(exp.target, 4)}（${exp.enforced ? '显式硬门' : '默认参考线'} ${fmt(exp.tolerance, 4)}）`, dev > exp.tolerance ? (exp.enforced ? 'fail' : 'warn') : 'pass', {
    measured: fmt(p, 6), expected: `${fmt(exp.target, 4)} ± ${fmt(exp.tolerance, 4)}`, unit: '小数', tolerance: `abs 差 ≤ ${exp.tolerance}`,
    reason: dev > exp.tolerance ? (exp.enforced ? `超差 ${pp(dev)} pp（容差 ${pp(exp.tolerance)} pp）——显式硬门未过` : `超参考线 ${pp(dev)} pp；未显式设置容差，不构成硬门`) : `偏差 ${pp(dev)} pp`,
    next: dev > exp.tolerance && exp.enforced ? '重新导出；若该参数组合在当前分辨率不可达，提高 resolution 或调整 tolerance 后重导' : undefined,
  }));
  return c;
}

// ── INP：结构/节点/单元/集合/材料/边界/步/体素孔隙率 ──
function inpChecks(r, doc, exp, stl) {
  const c = [];
  const g = doc.geometry ?? {};
  const L = exp.L, half = L / 2, h = exp.h;
  const tol = REL_TOL * Math.max(1, L);
  const kwNames = r.keywords.map((k) => k.name);
  const rest = (reason) => mk('inp.content', 'INP 节点/单元/集合/材料/边界/步核对', 'unsupported', { reason });
  const uns = [];
  if (r.elemType !== 'C3D8') uns.push(`单元类型 ${r.elemType ?? '未声明'}（仅支持 C3D8）`);
  if (Object.keys(r.elemTypeCounts).length > 1) uns.push('混合单元类型');
  if (r.unknownKeywords.length) uns.push(`含模板外关键字 ${[...new Set(r.unknownKeywords)].join('/')}`);
  if (r.nsetGenerate.length) uns.push('*NSET,GENERATE');
  if (r.continuationLines) uns.push(`续行 ${r.continuationLines} 行`);
  if (r.malformed.length) uns.push(`${r.malformed.length}+ 行记录无法解析（首例第 ${r.malformed[0].lineNo} 行）`);
  if (r.elemBadArity) uns.push(`${r.elemBadArity} 行单元记录字段数不是 9（被改写或截断，未计入单元）`);
  if (r.elasticUnsupported) uns.push(`*ELASTIC 含不支持的参数/数据（${r.elasticUnsupported}）`);
  if (r.boundaryUnsupported.length) uns.push(`*BOUNDARY 非标准记录（第 ${r.boundaryUnsupported[0].lineNo} 行）`);
  if (r.outputs.unknown) uns.push('*OUTPUT 未指明 FIELD/HISTORY');
  if (r.elastic.length > 1) uns.push('*ELASTIC 多行数据');
  if (uns.length) {
    // 本项目模板的 INP 结构不完整/被改写（如截断、插入 *EQUATION）= 交付件不合格；外来 INP 才是“超出支持范围”
    const ownTemplate = /^TPMS lattice volumetric mesh/.test(r.heading ?? '');
    c.push(mk('inp.format', 'INP 结构（本项目 C3D8 体素压缩模板）', ownTemplate ? 'fail' : 'unsupported', {
      measured: ownTemplate ? `模板标题在位，但结构异常：${uns.join('；')}` : `非本项目模板：${uns.join('；')}`,
      reason: ownTemplate ? 'INP 疑似被截断或改写（缺关键字/含模板外关键字/记录不完整）' : '仅支持 scenario 命令导出的 C3D8 体素压缩模板',
      next: ownTemplate ? '重新导出 INP（不要手改或拼接）' : '仅支持 scenario 命令导出的 C3D8 体素压缩模板',
    }));
    // 已证实错误优先于未覆盖项：INP 实况与报告声明矛盾可直接判失败
    if (/EQUATION|MPC|TIE|COUPLING/.test(r.unknownKeywords.join(' ')) && /未施加/.test(doc.simulation?.inp?.periodic ?? '')) {
      c.push(mk('inp.periodic_claim', '周期边界声明与 INP 实况一致', 'fail', { measured: `INP 含 ${r.unknownKeywords.join('/')}`, expected: '报告称“周期边界方程未施加”', reason: 'INP 已含约束方程，报告的“未施加”声明与文件不符', next: '重新导出整套交付件' }));
    }
    c.push(ownTemplate ? mk('inp.content', 'INP 节点/单元/集合/材料/边界/步核对', 'unsupported', { reason: 'INP 结构不完整，其余核对无法执行（上述结构项已判不合格）' }) : rest('INP 结构超出模板，其余核对未执行'));
    return { checks: c, facts: {} };
  }
  const bad = [];
  if (!kwNames.includes('NODE') || !kwNames.includes('ELEMENT')) bad.push('缺 *NODE 或 *ELEMENT');
  if (!r.elset) bad.push('*ELEMENT 未指定 ELSET');
  if (!r.sectionMaterial || !r.materials.includes(r.sectionMaterial)) bad.push(`*SOLID SECTION 引用的材料 ${r.sectionMaterial ?? '(空)'} 未由 *MATERIAL 定义`);
  const si = kwNames.indexOf('STEP');
  if (si < 0) bad.push('缺 *STEP');
  else if (kwNames[si + 1] !== 'STATIC') bad.push(`*STEP 后应为 *STATIC（实为 ${kwNames[si + 1] ?? '无'}）`);
  if (kwNames.at(-1) !== 'END STEP') bad.push('缺 *END STEP');
  c.push(mk('inp.format', 'INP 结构（本项目 C3D8 体素压缩模板）', bad.length ? 'fail' : 'pass', { measured: bad.length ? undefined : kwSequence(r.keywords), reason: bad.join('；'), next: bad.length ? '重新导出 INP' : undefined }));

  const n = r.nodeIds.count, xyz = r.nodeXyz.array, idx = r.nodeIndexById;
  let offGrid = 0, outOfBox = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const faceIds = { xm: [], xp: [], ym: [], yp: [], zm: [], zp: [] };
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) {
    const v = xyz[i * 3 + a];
    const k = Math.round((v + half) / h);
    if (k < 0 || k > exp.R) { offGrid++; outOfBox++; }
    else if (Math.abs(v - (k * h - half)) > tol) offGrid++;
    else {
      const id = r.nodeIds.array[i];
      if (Math.abs(v + half) <= tol) faceIds[AXES[a] + 'm'].push(id);
      else if (Math.abs(v - half) <= tol) faceIds[AXES[a] + 'p'].push(id);
    }
    if (v < lo[a]) lo[a] = v;
    if (v > hi[a]) hi[a] = v;
  }
  const spans = lo.map((v, a) => hi[a] - v);
  c.push(mk('inp.nodes', `INP 节点（ID 唯一、落在 −L/2+i·h 网格、不越出 ±L/2）`, (r.duplicateNodeIds || offGrid) ? 'fail' : 'pass', {
    measured: `${n} 个节点；重复 ID ${r.duplicateNodeIds}；离格坐标 ${offGrid}（越界 ${outOfBox}）`, expected: '重复 0 / 离格 0', unit: 'mm', tolerance: `${REL_TOL}·L`,
    reason: r.duplicateNodeIds || offGrid ? '节点编号或坐标被破坏/改写，网格不再是规则体素栅格' : undefined, next: r.duplicateNodeIds || offGrid ? '重新导出 INP' : undefined,
  }));

  const conn = r.elemConn.array, E = r.elemConn.count;
  const P = new Float64Array(24), expect = new Float64Array(24);
  const NI = new Int32Array(8);
  let dangling = 0, repeated = 0, geomBad = 0, example = null;
  for (let e = 0; e < E; e++) {
    const o = e * 8;
    let ok = true;
    for (let a = 0; a < 8; a++) {
      const ni = idx.get(conn[o + a]);
      if (ni === undefined) { ok = false; break; }
      NI[a] = ni;
      P[a * 3] = xyz[ni * 3]; P[a * 3 + 1] = xyz[ni * 3 + 1]; P[a * 3 + 2] = xyz[ni * 3 + 2];
    }
    if (!ok) { dangling++; continue; }
    let rep = false;
    for (let a = 0; a < 8 && !rep; a++) for (let b = a + 1; b < 8; b++) if (conn[o + a] === conn[o + b]) { rep = true; break; }
    if (rep) { repeated++; continue; }
    // 标准 C3D8 角点序：1-4 底面逆时针、5-8 顶面同序；e1=p2−p1=(h,0,0)、e2=p4−p1=(0,h,0)、e3=p5−p1=(0,0,h) ⇒ Jacobian 恒正
    expect.set([P[0] + h, P[1], P[2], P[0] + h, P[1] + h, P[2], P[0], P[1] + h, P[2], P[0], P[1], P[2] + h,
      P[0] + h, P[1], P[2] + h, P[0] + h, P[1] + h, P[2] + h, P[0], P[1] + h, P[2] + h], 3);
    let good = true;
    for (let q = 3; q < 24 && good; q++) if (Math.abs(P[q] - expect[q]) > tol) good = false;
    if (!good) { geomBad++; if (!example) example = { element: r.elemIds.array[e], nodes: Array.from(conn.subarray(o, o + 8)) }; }
  }
  const elemBad = dangling + repeated + geomBad;
  c.push(mk('inp.elements', 'INP 单元连接（C3D8：8 个互异且存在的角点、标准顺序、棱长 h=L/R）', elemBad ? 'fail' : 'pass', {
    measured: `${E} 个 C3D8；节点引用不存在 ${dangling}；重复角点 ${repeated}；角点顺序/棱长不符 ${geomBad}`, expected: `全部 0；棱长 h=${fmt(h, 9)} mm`, unit: 'mm', tolerance: `${REL_TOL}·L`,
    reason: elemBad ? [dangling ? '存在引用不存在节点的单元' : '', repeated ? '存在重复角点的退化单元' : '', geomBad ? `单元角点不构成棱长 h 的正六面体（首例单元 ${example?.element}：${example?.nodes.join(',')}）` : ''].filter(Boolean).join('；') : undefined,
    next: elemBad ? '重新导出 INP' : undefined,
  }));

  const sizeTol = SIZE_REL_TOL * L;
  const spanWarn = spans.map((s, a) => ({ axis: AXES[a], span: s }))
    .filter((o) => exp.container === 'cube' && stl && !stl.fatal && o.span < L - sizeTol && stl.spans[AXES.indexOf(o.axis)] >= L - sizeTol);
  c.push(mk('inp.grid', `INP 网格步长与节点跨度（h=L/R=${fmt(h, 6)} mm，节点盒 ±${fmt(half, 4)} mm）`, outOfBox ? 'fail' : spanWarn.length ? 'warn' : 'pass', {
    measured: `节点跨度 ${spans.map((s) => fmt(s, 4)).join(' / ')} mm；越界坐标 ${outOfBox}`, expected: `≤ ${L} / ${L} / ${L} mm`, unit: 'mm',
    reason: outOfBox ? '节点越出 ±L/2：INP 尺度与报告总宽不符' : spanWarn.length ? `${spanWarn.map((o) => `${o.axis} 轴 ${fmt(o.span, 4)} mm`).join('、')}小于 STL 同轴跨度——体素模型与网格在该轴覆盖不一致` : undefined,
    next: outOfBox ? '重新导出 INP' : undefined,
  }));

  const fe = exp.inpEntry;
  c.push(mk('inp.counts', 'INP 节点/单元数与报告清单一致', (n !== fe.nodeCount || E !== fe.elemCount) ? 'fail' : 'pass', {
    measured: `节点 ${n} / C3D8 ${E}`, expected: `节点 ${fe.nodeCount} / C3D8 ${fe.elemCount}`, reason: (n !== fe.nodeCount || E !== fe.elemCount) ? '与报告 files 清单不符——INP 被改写或与报告不是同一版' : undefined, next: (n !== fe.nodeCount || E !== fe.elemCount) ? '重新导出整套交付件' : undefined,
  }));

  const faceMap = { NSET_PBC_X0: 'xm', NSET_PBC_X1: 'xp', NSET_PBC_Y0: 'ym', NSET_PBC_Y1: 'yp', NSET_BOTTOM: 'zm', NSET_PBC_Z0: 'zm', NSET_TOP: 'zp', NSET_PBC_Z1: 'zp' };
  if (offGrid) c.push(mk('inp.nsets', 'INP 节点集（BOTTOM/TOP 非空且不漏不多；PBC 面集完整）', 'unsupported', { reason: '节点不在规则网格上，面归属无法判定' }));
  else {
    const sp = [];
    for (const req of ['NSET_BOTTOM', 'NSET_TOP']) if (!r.nsets.has(req)) sp.push(`缺 ${req}`);
    for (const [name, ids] of r.nsets) {
      if (!faceMap[name]) continue;
      const expectIds = new Set(faceIds[faceMap[name]]);
      const actual = new Set(ids);
      let miss = 0, extra = 0, gone = 0;
      for (const v of ids) { if (!idx.has(v)) gone++; else if (!expectIds.has(v)) extra++; }
      for (const v of expectIds) if (!actual.has(v)) miss++;
      if (miss || extra || gone) sp.push(`${name}：该面应有 ${expectIds.size} 个节点，实得 ${actual.size}（漏 ${miss} / 多 ${extra} / 不存在 ${gone}）`);
    }
    c.push(mk('inp.nsets', 'INP 节点集（BOTTOM/TOP 非空且不漏不多；PBC 面集完整）', sp.length ? 'fail' : 'pass', {
      measured: [...r.nsets].map(([k, v]) => `${k}=${v.length}`).join('，'), expected: '各面集 = 该坐标面上全部被引用节点',
      reason: sp.length ? sp.join('；') : undefined, next: sp.length ? '重新导出 INP' : undefined,
    }));
  }

  if (!exp.material) c.push(mk('inp.material', 'INP 材料（*ELASTIC 与材料表一致）', 'unsupported', { reason: `材料 "${doc.design?.material}" 不在工具材料表 {${Object.keys(MATERIALS).join('/')}}，无期望值` }));
  else if (!r.elastic.length) c.push(mk('inp.material', 'INP 材料（*ELASTIC 与材料表一致）', 'fail', { measured: '无 *ELASTIC 数据', expected: `${exp.material.modulusGPa * 1000} MPa, ${exp.material.poisson}` }));
  else {
    const [Em, nu] = r.elastic[0];
    const E0 = exp.material.modulusGPa * 1000, nu0 = exp.material.poisson;
    const okE = Math.abs(Em - E0) <= REL_TOL * E0, okNu = Math.abs(nu - nu0) <= REL_TOL;
    const ie = doc.mechanics?.inpElastic;
    const reportOk = !ie || (ie.youngModulusMPa === E0 && ie.poisson === nu0);
    let why = '';
    if (!okE) why = Math.abs(Em - E0 / 1000) <= REL_TOL * E0 / 1000 ? '（疑似把 GPa 数值当 MPa 写入，缩小 1000 倍）'
      : Math.abs(Em - E0 * 1000) <= REL_TOL * E0 * 1000 ? '（疑似把 Pa 当 MPa，放大 1000 倍）' : `（材料表 ${doc.design?.material}：Es=${exp.material.modulusGPa} GPa）`;
    c.push(mk('inp.material', `INP 材料（*ELASTIC = ${doc.design?.material} 材料表）`, (okE && okNu && reportOk) ? 'pass' : 'fail', {
      measured: `E=${Em} MPa，ν=${nu}`, expected: `E=${E0} MPa，ν=${nu0}`, unit: 'MPa', tolerance: '相对 1e-9',
      source: `材料表 ${exp.material.label}（mm-N-MPa 单位制）`,
      reason: !(okE && okNu) ? `E 或 ν 与材料表不符${why}` : !reportOk ? '报告 mechanics.inpElastic 与材料表不符' : undefined,
      next: !(okE && okNu && reportOk) ? '重新导出 INP（材料单位 mm-N-MPa：E 应为 GPa×1000）' : undefined,
    }));
  }

  const bc = r.boundary;
  const bp = [];
  for (const b of bc) if (!/^\d+$/.test(b.label) && !r.nsets.has(b.label)) bp.push(`*BOUNDARY 引用了不存在的集合 ${b.label}（第 ${b.lineNo} 行）`);
  const u3 = (label) => { for (const b of bc) { if (b.label !== label) continue; if (b.type) return 0; if (b.first <= 3 && b.last >= 3) return b.mag; } return null; };
  const dTol = DISP_TOL + 1e-9 * L;
  const bot = u3('NSET_BOTTOM'), top = u3('NSET_TOP');
  if (bot === null) bp.push('NSET_BOTTOM 未约束 U3');
  else if (Math.abs(bot) > dTol) bp.push(`NSET_BOTTOM 的 U3=${bot}，应为 0`);
  if (top === null) bp.push('NSET_TOP 未约束 U3');
  else if (Math.abs(top - exp.topU3) > dTol) bp.push(top > 0 && exp.topU3 < 0
    ? `压缩方向错误：NSET_TOP 的 U3=+${Math.abs(top).toFixed(6)} mm（压缩应为负位移 ${exp.topU3.toFixed(6)} mm）`
    : `NSET_TOP 的 U3=${top} mm，应为 ${exp.topU3.toFixed(6)}（−名义应变 ${exp.nominalStrain} × L ${L} mm）`);
  c.push(mk('inp.boundary', '压缩边界（底面 U3=0、顶面 U3=−ε·L、集合引用存在）', bp.length ? 'fail' : 'pass', {
    measured: bc.map((b) => b.raw).join('；'), expected: `NSET_BOTTOM, 3, 3, 0.0；NSET_TOP, 3, 3, ${exp.topU3.toFixed(6)}`, unit: 'mm', tolerance: `±${DISP_TOL}（导出 toFixed(6) 末位舍入）`,
    reason: bp.length ? bp.join('；') : undefined, next: bp.length ? '重新导出 INP；不要手改位移符号' : undefined,
  }));
  const dofs = (label) => { const s = new Set(); for (const b of bc) { if (b.label !== label) continue; if (b.type) { for (let d = 1; d <= 6; d++) s.add(d); } else for (let d = b.first; d <= b.last; d++) s.add(d); } return s; };
  const bd = dofs('NSET_BOTTOM'), td = dofs('NSET_TOP');
  const lateralFixed = (bd.has(1) && bd.has(2)) || (td.has(1) && td.has(2));
  c.push(mk('inp.lateral_dof', '横向刚体自由度（模板只列 U3 约束）', lateralFixed ? 'pass' : 'warn', {
    measured: `BOTTOM 约束自由度 {${[...bd].join(',') || '无'}}；TOP {${[...td].join(',') || '无'}}`, expected: '压缩模型通常还需消除 U1/U2 平移与绕 z 轴转动',
    reason: lateralFixed ? undefined : '仅约束轴向 U3：横向平移与绕轴刚体转动未消除，静力求解可能数值奇异——这是模板既有口径，须在求解前复核并补充约束；本工具不添加约束，也不验证可解性',
  }));
  const pbcSets = [...r.nsets.keys()].filter((k) => k.startsWith('NSET_PBC_'));
  c.push(mk('inp.periodic', '周期边界（NSET_PBC_* 仅为命名分组）', pbcSets.length ? 'warn' : 'not_applicable', {
    measured: pbcSets.length ? `${pbcSets.length} 个 PBC 命名节点集；文件内无 *EQUATION` : '无 PBC 节点集',
    reason: pbcSets.length ? '周期边界方程未施加：如需周期均匀化，须在求解前基于这些节点集自行添加' : undefined,
  }));

  const sp2 = [];
  const feSet = r.outputs.field.element, fnSet = r.outputs.field.node;
  if (!(feSet.has('S') && feSet.has('E'))) sp2.push(`FIELD *ELEMENT OUTPUT 缺 S/E（实得 ${[...feSet].join(',') || '空'}）`);
  if (!(fnSet.has('U') && fnSet.has('RF'))) sp2.push(`FIELD *NODE OUTPUT 缺 U/RF（实得 ${[...fnSet].join(',') || '空'}）`);
  const hist = r.outputs.history.node.get('NSET_TOP');
  if (!hist || !(hist.has('RF') && hist.has('U'))) sp2.push(`HISTORY 缺 NSET_TOP 的 RF/U（实得 ${hist ? [...hist].join(',') : '无'}）`);
  c.push(mk('inp.step', '分析步与输出（*STATIC；FIELD S/E + U/RF；HISTORY 顶面 RF/U）', sp2.length ? 'fail' : 'pass', {
    measured: sp2.length ? undefined : `*STATIC；FIELD 元量 {${[...feSet].join(',')}} 节点量 {${[...fnSet].join(',')}}；HISTORY NSET_TOP {${[...hist].join(',')}}`,
    reason: sp2.length ? sp2.join('；') : undefined, next: sp2.length ? '重新导出 INP' : undefined,
  }));

  const cube = exp.container !== 'cylinder';
  const inside = cube ? exp.R ** 3 : cylinderInsideCount(exp.R);
  const rule = cube ? `立方体 1 − C3D8 数 / R³，R=${exp.R}` : `圆柱 1 − C3D8 数 / 柱内体素中心计数，R=${exp.R}（独立实现）`;
  const vp = 1 - E / inside;
  const vpp = [];
  if (g.voxelSolidCount !== undefined && g.voxelSolidCount !== null && E !== g.voxelSolidCount) vpp.push(`C3D8 数 ${E} ≠ 报告 voxelSolidCount ${g.voxelSolidCount}`);
  if (g.voxelInsideCount !== undefined && g.voxelInsideCount !== null && inside !== g.voxelInsideCount) vpp.push(`容器内体素数 ${inside} ≠ 报告 voxelInsideCount ${g.voxelInsideCount}`);
  if (typeof g.voxelPorosity === 'number' && Math.abs(vp - g.voxelPorosity) > ROUND6 + 1e-12) vpp.push(`按分母独立计算 = ${fmt(vp, 6)} ≠ 报告 voxelPorosity ${g.voxelPorosity}`);
  c.push(mk('inp.voxel_porosity', `体素孔隙率分母核对（${rule}）`, vpp.length ? 'fail' : 'pass', {
    measured: `C3D8 ${E} / 容器内体素 ${inside} → ${fmt(vp, 6)}`, expected: `报告 voxelPorosity ${g.voxelPorosity}（solid ${g.voxelSolidCount} / inside ${g.voxelInsideCount}）`, unit: '小数', tolerance: '±5.01e-7（6 位小数舍入）',
    reason: vpp.length ? vpp.join('；') : undefined, next: vpp.length ? '重新导出整套交付件' : undefined,
  }));
  return { checks: c, facts: { inp: { nodeCount: n, elemCount: E, h, spans, elastic: r.elastic[0], topU3: top, bottomU3: bot, lateralFixed, periodicApplied: false, nsets: Object.fromEntries([...r.nsets].map(([k, v]) => [k, v.length])) },
    voxel: { porosity: vp, solidCount: E, insideCount: inside, rule: cube ? 'R³' : '圆柱内体素中心计数', target: exp.target } } };
}

// ── 入口：--report ──
export async function checkReport(reportReal) {
  const checks = [];
  const facts = {};
  const input = { kind: 'report', path: reportReal, sha256_16: null };
  const entryDir = path.dirname(reportReal);
  let doc;
  try {
    const buf = readFileSync(reportReal);
    if (buf.length > REPORT_LIMITS.maxBytes) throw new BudgetError(`报告 ${buf.length} 字节超过上限 ${REPORT_LIMITS.maxBytes}`);
    input.sha256_16 = sha16(buf);
    doc = JSON.parse(buf.toString('utf8'));
  } catch (e) {
    if (e instanceof BudgetError) throw e;
    return { input, checks: [mk('report.format', '场景报告识别', 'unsupported', { reason: `入口不是合法 JSON（${e.message}）`, next: '请指定 scenario 命令生成的 *.report.json；Web 交付包请用 --zip' })], facts: {} };
  }
  const version = identifyReport(doc);
  if (!version) {
    return { input, checks: [mk('report.format', '场景报告识别', 'unsupported', { reason: '不是场景报告（须 command="scenario" 且含 files 清单）', next: '请指定 scenario 命令生成的 *.report.json；Web 交付包请用 --zip' })], facts: {} };
  }
  checks.push(...reportChecks(doc, version));
  const d = doc.design ?? {};
  const pm = path.basename(reportReal).match(/^(.+)\.report\.json$/i);
  const prefix = pm ? pm[1] : null;
  const material = MATERIALS[d.material] ?? null;
  const exp = {
    L: d.specimenSizeMm, R: d.resolution, h: d.specimenSizeMm / d.resolution, container: d.container,
    target: d.porosity, tolerance: d.tolerance, enforced: doc.porosityAcceptance?.enforced === true,
    nominalStrain: d.nominalStrain, topU3: -d.nominalStrain * d.specimenSizeMm, material, expectInp: !doc.isoGrad,
  };

  // 清单：安全文件名、角色唯一、同前缀、应有哪些文件
  const listProblems = [];
  const stlEntries = [], inpEntries = [], others = [];
  const seenName = new Set();
  for (const f of doc.files) {
    const name = f.path;
    const np = memberNameProblem(name);
    if (np) { listProblems.push(`${name}：${np}`); continue; }
    if (seenName.has(name)) { listProblems.push(`重复列出 ${name}`); continue; }
    seenName.add(name);
    if (prefix && !name.toLowerCase().startsWith((prefix + '.').toLowerCase())) listProblems.push(`${name} 与报告前缀“${prefix}”不一致——疑似混入另一版设计`);
    const res = resolveMember(entryDir, name);
    if (res.problem) { listProblems.push(`${name} ${res.problem}`); continue; }
    const entry = { ...f, file: res.file, size: res.size };
    if (/\.stl$/i.test(name)) stlEntries.push(entry);
    else if (/\.inp$/i.test(name)) inpEntries.push(entry);
    else others.push(entry);
  }
  if (stlEntries.length !== 1) listProblems.push(`应恰有 1 个 STL，实得 ${stlEntries.length}`);
  if (inpEntries.length > 1) listProblems.push(`应至多 1 个 INP，实得 ${inpEntries.length}（重复角色）`);
  if (exp.expectInp && inpEntries.length === 0) listProblems.push('非渐变设计应有 INP，清单未列出');
  if (!exp.expectInp && inpEntries.length > 0) listProblems.push('渐变等值场设计不应交付 INP（体素模型不支持渐变），清单却列出');
  const unverified = others.length ? `；未识别角色的文件 ${others.map((o) => o.path).join('、')} 未核对` : '';
  checks.push(mk('report.file_list', '文件清单（同目录单段文件名、角色唯一、同前缀、应交文件齐备）', listProblems.length ? 'fail' : (others.length ? 'unsupported' : 'pass'), {
    measured: doc.files.map((f) => f.path).join('、'), expected: `${prefix ?? '<前缀>'}.stl${exp.expectInp ? ` + ${prefix ?? '<前缀>'}.inp` : '（渐变设计：无 INP）'}`,
    reason: listProblems.join('；') || (others.length ? `存在未支持角色的文件${unverified}` : undefined) || (!prefix ? '入口文件名不是 <前缀>.report.json，同前缀规则未执行' : undefined),
    next: listProblems.length ? '按清单补齐/更正文件，或重新导出整套交付件（只允许报告所在目录内的普通文件）' : undefined,
  }));

  // 完整性 + STL
  let stl = null;
  if (stlEntries.length === 1) {
    const f = stlEntries[0];
    try {
      if (f.size > STL_LIMITS.maxBytes) throw new BudgetError(`STL ${f.size} 字节超过读取上限 ${STL_LIMITS.maxBytes}（512 MiB），未读入`); // 先验证边界再分配内存
      const buf = readFileSync(f.file);
      const actual = sha16(buf);
      const ok = buf.length === f.bytes && actual === f.sha256_16;
      checks.push(mk('file.stl.integrity', 'STL 字节数与 sha256_16', ok ? 'pass' : 'fail', { measured: `${buf.length} 字节，sha256_16=${actual}`, expected: `${f.bytes} 字节，sha256_16=${f.sha256_16}`, source: '报告 files 清单', reason: ok ? undefined : '与报告清单不符——文件被改动/截断或与报告不是同一版', next: ok ? undefined : '重新导出整套交付件' }));
      stl = analyzeStl(buf);
      facts.stl = { file: f.path, bytes: buf.length };
    } catch (e) {
      if (e instanceof BudgetError) { checks.push(mk('file.stl.integrity', 'STL 字节数与 sha256_16', 'unsupported', { reason: e.message })); checks.push(mk('stl.content', 'STL 读回', 'unsupported', { reason: e.message })); }
      else throw e;
    }
    if (stl) {
      checks.push(...stlChecks(stl, doc, exp));
      if (!stl.fatal) {
        const { p } = stlPorosity(stl, exp);
        Object.assign(facts.stl, { triCount: stl.triCount, vertexCount: stl.vertexCount, spans: stl.spans, openEdges: stl.openEdges, nonManifoldEdges: stl.nonManifoldEdges, misorientedEdges: stl.misorientedEdges, volume: Math.abs(stl.signedVolume), porosity: p, reportMeshPorosity: doc.geometry?.meshPorosity });
      }
    }
  } else checks.push(mk('file.stl.integrity', 'STL 字节数与 sha256_16', 'unsupported', { reason: '清单没有唯一的 STL 可核对' }));

  // INP
  if (inpEntries.length === 1) {
    const f = inpEntries[0];
    exp.inpEntry = f;
    try {
      if (f.size > INP_LIMITS.maxBytes) throw new BudgetError(`INP ${f.size} 字节超过读取上限 ${INP_LIMITS.maxBytes}（1 GiB），未读入`);
      const buf = readFileSync(f.file);
      const actual = sha16(buf);
      const ok = buf.length === f.bytes && actual === f.sha256_16;
      checks.push(mk('file.inp.integrity', 'INP 字节数与 sha256_16', ok ? 'pass' : 'fail', { measured: `${buf.length} 字节，sha256_16=${actual}`, expected: `${f.bytes} 字节，sha256_16=${f.sha256_16}`, source: '报告 files 清单', reason: ok ? undefined : '与报告清单不符——文件被改动/截断或与报告不是同一版（注意：完整性相符不代表内容正确，下方仍逐项读回）', next: ok ? undefined : '重新导出整套交付件' }));
      const r = await readInp(f.file);
      const { checks: ic, facts: inf } = inpChecks(r, doc, exp, stl);
      checks.push(...ic);
      Object.assign(facts, inf);
      facts.inpFile = f.path;
    } catch (e) {
      if (e instanceof BudgetError) checks.push(mk('inp.content', 'INP 读回', 'unsupported', { reason: e.message }));
      else throw e;
    }
  } else if (!exp.expectInp) {
    checks.push(mk('inp.delivered', 'INP 仿真交付', 'not_applicable', { reason: '渐变等值场设计：体素模型不支持渐变，scenario 不交付 INP（报告 simulation.inp.delivered=false）' }));
  } else checks.push(mk('inp.delivered', 'INP 仿真交付', 'unsupported', { reason: '清单没有唯一的 INP 可核对' }));

  // Markdown 伴随文件：清单本就不覆盖它（无哈希），只核对它与 JSON 同源
  const mdFile = prefix ? path.join(entryDir, `${prefix}.report.md`) : null;
  let mdCheck;
  if (!mdFile) mdCheck = mk('report.markdown_companion', 'Markdown 伴随文件', 'not_applicable', { reason: '入口文件名不是 <前缀>.report.json，未定位伴随文件' });
  else {
    const res = resolveMember(entryDir, `${prefix}.report.md`);
    if (res.problem) mdCheck = mk('report.markdown_companion', 'Markdown 伴随文件', 'warn', { measured: '不存在', reason: '现有 files 清单不含 Markdown（无哈希可核）；JSON 报告与文件足以验收，但收件人少了可读版', next: '如需可读报告，重新导出整套交付件' });
    else {
      const md = readFileSync(res.file, 'utf8');
      const mp = [];
      for (const f of doc.files) if (!md.includes(f.sha256_16)) mp.push(`未包含 ${f.path} 的 sha256_16`);
      const v2 = doc.reportVersion === 2;
      if (v2) {
        const m = doc.mechanics ?? {};
        if (!md.includes(String(m.youngsModulusGPa)) || !md.includes(String(m.yieldStrengthMPa))) mp.push('力学预测数值与 JSON 不同源');
        const pl = m.metrics?.plateauStress;
        if (pl && !(pl.value === null ? /无模型/.test(md) : md.includes(String(pl.value)))) mp.push('平台应力行与 JSON 不同源');
      }
      if (md.includes('undefined')) mp.push('含 undefined 字样（渲染缺陷）');
      // v2 JSON 配旧文案 = 两份文件不是同一版；旧版报告配旧文案 = 既有口径，只提示
      const oldWording = /预置 PBC/.test(md);
      if (v2 && oldWording) mp.push('含旧文案“预置 PBC 周期节点集”——与 reportVersion 2 的 JSON 不是同一版');
      mdCheck = mp.length
        ? mk('report.markdown_companion', 'Markdown 伴随文件（与 JSON 同源；清单本不覆盖它）', 'fail', { measured: `${prefix}.report.md`, reason: `${mp.join('；')}——Markdown 与 JSON 不是同一版`, next: '重新导出整套交付件' })
        : mk('report.markdown_companion', 'Markdown 伴随文件（与 JSON 同源；清单本不覆盖它）', oldWording ? 'warn' : 'pass', {
          measured: `${prefix}.report.md 与 JSON 清单摘要${v2 ? '、力学数值' : ''}一致`,
          reason: oldWording ? '旧文案“预置 PBC 周期节点集”易被误读为已施加周期边界；实际 INP 只含命名节点集、无 *EQUATION（见 inp.periodic）' : undefined,
        });
    }
  }
  checks.push(mdCheck);

  facts.design = { type: d.type, target: exp.target, material: d.material, materialLabel: material?.label ?? d.material, resolution: exp.R, periods: d.periods, mode: d.mode, container: exp.container, sizeMm: exp.L, nominalStrain: d.nominalStrain, isoGrad: !!doc.isoGrad, tolerancePolicy: doc.porosityAcceptance?.enforced ? 'explicit_tolerance' : 'default_reference_line' };
  const m = doc.mechanics ?? {};
  facts.mechanics = doc.reportVersion === 2
    ? { matrix: m.matrix, density: m.density, metrics: Object.fromEntries(Object.entries(m.metrics ?? {}).map(([k, v]) => [k, { name: v.name, quantity: v.quantity, value: v.value, unit: v.unit, kind: v.kind }])), crossDomainNotes: m.crossDomainNotes }
    : { legacy: { youngsModulusGPa: m.youngsModulusGPa, yieldStrengthMPa: m.yieldStrengthMPa, sigmaNote: m.sigmaNote } };
  return { input, checks, facts };
}
