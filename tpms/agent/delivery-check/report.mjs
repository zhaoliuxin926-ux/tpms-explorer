// delivery-check/report.mjs —— 场景报告（tpms.mjs scenario 输出的 *.report.json）识别、字段校验、
// 期望值推导与力学指标语义核对。只读报告与报告自述的模型；不调用平台核心重算几何。
import { FEA_STRENGTH_FAMILIES, MATERIALS, mk } from './common.mjs';

export const REPORT_LIMITS = Object.freeze({ maxBytes: 16 * 2 ** 20 });

/** 有“名义→实测密度映射”的 FEA 标定族——镜像自 gibson-ashby.ts NOMINAL_TO_MEASURED 的键（测试钉死） */
export const DENSITY_MAP_FAMILIES = Object.freeze(['gyroid', 'diamond']);

/** gyroid 强度双口径系数（gibson-ashby.ts FEA_STRENGTH + NOMINAL_TO_MEASURED）——给旧报告错标出具数值证据（测试对源码钉死） */
export const GYROID_STRENGTH = Object.freeze({ map: [1.01461, 1.02161], rp02: [0.54, 2.02] });

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = Number.isInteger;
const SEM_ID = 'report.mechanics_semantics';
const SEM_TITLE = '力学指标语义（数量/模型/数值一致）';

/** 'scenario-v2' | 'scenario-legacy' | null（不是场景报告） */
export function identifyReport(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  if (doc.command !== 'scenario' || !Array.isArray(doc.files)) return null;
  return doc.reportVersion === 2 ? 'scenario-v2' : 'scenario-legacy';
}

/** 字段类型/有限性/范围与跨字段一致性；返回问题清单（空=通过） */
export function fieldProblems(doc, version) {
  const p = [];
  const d = doc.design ?? {}, g = doc.geometry ?? {}, pa = doc.porosityAcceptance ?? {};
  const num = (o, k, lo, hi, where) => { if (!isNum(o[k]) || o[k] < lo || o[k] > hi) p.push(`${where}.${k} 须为 [${lo}, ${hi}] 内的有限数（实得 ${JSON.stringify(o[k])}）`); };
  const int = (o, k, lo, hi, where) => { if (!isInt(o[k]) || o[k] < lo || o[k] > hi) p.push(`${where}.${k} 须为 [${lo}, ${hi}] 内的整数（实得 ${JSON.stringify(o[k])}）`); };
  const oneOf = (o, k, list, where) => { if (!list.includes(o[k])) p.push(`${where}.${k} 须为 ${list.join('|')}（实得 ${JSON.stringify(o[k])}）`); };
  if (typeof d.type !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(d.type)) p.push(`design.type 非法（${JSON.stringify(d.type)}）`);
  num(d, 'porosity', 0.05, 0.999999, 'design');
  int(d, 'resolution', 48, 128, 'design');
  int(d, 'periods', 1, 12, 'design');
  oneOf(d, 'container', ['cube', 'cylinder'], 'design');
  oneOf(d, 'mode', ['solid_network', 'shell', 'gradient_shell'], 'design');
  num(d, 'tolerance', 1e-9, 0.2, 'design');
  num(d, 'nominalStrain', 1e-9, 0.2, 'design');
  num(d, 'specimenSizeMm', 1e-6, 1000, 'design');
  num(g, 'isoUsed', -10, 10, 'geometry');
  num(g, 'meshPorosity', 0, 1, 'geometry');
  num(g, 'meshPorosityDeviation', 0, 1, 'geometry');
  if (g.meshPorosityBasis !== undefined && g.meshPorosityBasis !== 'exported-stl-closed-volume') p.push(`geometry.meshPorosityBasis 非法（${JSON.stringify(g.meshPorosityBasis)}）`);
  if (g.preOrientationPorosity !== undefined && g.preOrientationPorosity !== null) num(g, 'preOrientationPorosity', 0, 1, 'geometry');
  if (g.voxelPorosity !== null && g.voxelPorosity !== undefined) num(g, 'voxelPorosity', 0, 1, 'geometry');
  int(g, 'vertCount', 0, 1e9, 'geometry');
  int(g, 'triCount', 1, 1e9, 'geometry');
  for (const k of ['openEdges', 'nonManifoldEdges', 'degenTris']) int(g.watertight ?? {}, k, 0, 1e9, 'geometry.watertight');
  num(pa, 'target', 0.05, 0.999999, 'porosityAcceptance');
  num(pa, 'measured', 0, 1, 'porosityAcceptance');
  num(pa, 'deviation', 0, 1, 'porosityAcceptance');
  num(pa, 'tolerance', 1e-9, 0.2, 'porosityAcceptance');
  if (typeof pa.enforced !== 'boolean') p.push('porosityAcceptance.enforced 须为布尔');
  if (typeof pa.pass !== 'boolean') p.push('porosityAcceptance.pass 须为布尔');
  if (!Array.isArray(doc.files) || doc.files.length === 0) p.push('files 须为非空数组');
  else doc.files.forEach((f, i) => {
    if (!f || typeof f !== 'object') { p.push(`files[${i}] 不是对象`); return; }
    if (typeof f.path !== 'string' || !f.path) p.push(`files[${i}].path 须为非空字符串`);
    if (!isInt(f.bytes) || f.bytes < 0) p.push(`files[${i}].bytes 须为非负整数`);
    if (!/^[0-9a-f]{16}$/.test(String(f.sha256_16))) p.push(`files[${i}].sha256_16 须为 16 位小写十六进制`);
    if (/\.(stl|inp)$/i.test(String(f.path)) && (!isInt(f.nodeCount ?? 0) || !isInt(f.elemCount ?? 0))) p.push(`files[${i}] 的 nodeCount/elemCount 须为整数`);
  });
  // 跨字段一致性
  if (isNum(pa.target) && isNum(d.porosity) && pa.target !== d.porosity) p.push('porosityAcceptance.target 与 design.porosity 不一致');
  if (isNum(pa.tolerance) && isNum(d.tolerance) && pa.tolerance !== d.tolerance) p.push('porosityAcceptance.tolerance 与 design.tolerance 不一致');
  if (isNum(g.meshPorosity) && isNum(pa.measured) && Math.abs(g.meshPorosity - pa.measured) > 5.01e-7) p.push('geometry.meshPorosity 与 porosityAcceptance.measured 不一致（应仅差 6 位小数舍入）');
  if (isNum(g.meshPorosityDeviation) && isNum(g.meshPorosity) && isNum(d.porosity)
    && Math.abs(g.meshPorosityDeviation - Math.abs(g.meshPorosity - d.porosity)) > 1.01e-6) p.push('geometry.meshPorosityDeviation 与 |meshPorosity − 目标| 不一致');
  if (isNum(pa.deviation) && isNum(pa.measured) && isNum(pa.target) && Math.abs(pa.deviation - Math.abs(pa.measured - pa.target)) > 1e-9) p.push('porosityAcceptance.deviation 与 |measured − target| 不一致');
  const ie = doc.mechanics?.inpElastic;
  if (ie) {
    if (isNum(ie.nominalStrain) && isNum(d.nominalStrain) && ie.nominalStrain !== d.nominalStrain) p.push('mechanics.inpElastic.nominalStrain 与 design.nominalStrain 不一致');
    if (isNum(ie.specimenSizeMm) && isNum(d.specimenSizeMm) && ie.specimenSizeMm !== d.specimenSizeMm) p.push('mechanics.inpElastic.specimenSizeMm 与 design.specimenSizeMm 不一致');
  }
  const m = doc.mechanics ?? {};
  if (!isNum(m.youngsModulusGPa) || m.youngsModulusGPa <= 0) p.push('mechanics.youngsModulusGPa 须为正有限数');
  if (!isNum(m.yieldStrengthMPa) || m.yieldStrengthMPa <= 0) p.push('mechanics.yieldStrengthMPa 须为正有限数');
  return p;
}

/** v2 报告的力学指标语义：逐项按报告自述模型复算 + 族规则 + 旧字段别名同值 + 文案一致 */
function v2Mechanics(doc) {
  const m = doc.mechanics ?? {};
  const type = doc.design?.type;
  const mat = MATERIALS[doc.design?.material];
  const problems = [];
  const M = m.metrics ?? {};
  const need = ['youngsModulus', 'yieldStrength', 'plateauStress'];
  for (const k of need) if (!M[k] || typeof M[k] !== 'object') problems.push(`metrics.${k} 缺失`);
  if (problems.length) return mk(SEM_ID, SEM_TITLE, 'fail', { reason: problems.join('；'), next: '用新版 CLI 重新导出报告' });
  const decOf = (u) => (u === 'GPa' ? 4 : 2);
  const evidence = [];
  for (const k of need) {
    const x = M[k];
    if (x.value === null) {
      if (x.kind !== 'not_available' || typeof x.reason !== 'string' || !x.reason) problems.push(`metrics.${k}：数值为空却未标 not_available 或未给缺项原因`);
      else evidence.push(`${x.name}=无模型`);
      continue;
    }
    if (!isNum(x.value) || x.value <= 0) { problems.push(`metrics.${k}.value 须为正有限数`); continue; }
    if (x.unit !== 'GPa' && x.unit !== 'MPa') { problems.push(`metrics.${k}.unit 须为 GPa|MPa`); continue; }
    if (x.kind !== 'analytic_prediction' && x.kind !== 'empirical_estimate') { problems.push(`metrics.${k}.kind 非法（${x.kind}）`); continue; }
    const mod = x.model;
    if (!mod || !isNum(mod.C) || !isNum(mod.n) || !['mapped', 'nominal'].includes(mod.density)) { problems.push(`metrics.${k}.model 缺少 C/n/density，无法复算`); continue; }
    const rho = mod.density === 'mapped' ? m.density?.mapped : m.density?.nominal;
    const base = x.unit === 'GPa' ? m.matrix?.modulusGPa : m.matrix?.yieldMPa;
    if (!isNum(rho) || !isNum(base)) { problems.push(`metrics.${k}：缺少密度（${mod.density}）或基体常数，无法复算`); continue; }
    const expected = mod.C * Math.pow(rho, mod.n) * base;
    const tol = 0.5 * 10 ** -decOf(x.unit) + 1e-9 * Math.max(1, expected);
    if (Math.abs(x.value - expected) > tol) problems.push(`metrics.${k}：数值 ${x.value} ${x.unit} 与自述模型 C·ρ^n·基体 = ${expected.toFixed(decOf(x.unit))} 不符（C=${mod.C}, n=${mod.n}, ρ=${rho}, 基体=${base}）`);
    else evidence.push(`${x.quantity ?? k}=${x.value} ${x.unit}`);
  }
  if (problems.length) return mk(SEM_ID, SEM_TITLE, 'fail', { reason: problems.join('；'), next: '报告内部不一致——用新版 CLI 重新导出整套交付件' });
  const fea = FEA_STRENGTH_FAMILIES.includes(type);
  const [e, y, pl] = need.map((k) => M[k]);
  if (fea) {
    if (y.quantity !== 'Rp0.2' || y.kind !== 'analytic_prediction') problems.push(`${type} 的屈服口径应标为 Rp0.2 解析预测（实得 quantity=${y.quantity}, kind=${y.kind}）`);
    if (!(pl.value !== null && pl.kind === 'analytic_prediction' && pl.quantity === 'plateau')) problems.push(`${type} 应另有独立的平台应力预测`);
  } else {
    if (y.quantity === 'Rp0.2' || y.kind === 'analytic_prediction') problems.push(`${type} 无 FEA 屈服标定，不得标为 Rp0.2/解析预测`);
    if (pl.value !== null) problems.push(`${type} 无平台应力模型，plateauStress 不得给出数值（实得 ${pl.value}）`);
  }
  if (DENSITY_MAP_FAMILIES.includes(type) ? !(e.model.density === 'mapped' && isNum(m.density?.mapped)) : !(e.model.density === 'nominal' && m.density?.mapped === null)) problems.push('密度映射标注与曲面族不符');
  if (m.youngsModulusGPa !== e.value) problems.push('mechanics.youngsModulusGPa 与 metrics.youngsModulus.value 不一致');
  if (m.yieldStrengthMPa !== y.value) problems.push('mechanics.yieldStrengthMPa 与 metrics.yieldStrength.value 不一致');
  const note = String(m.sigmaNote ?? '');
  if (fea ? !(/Rp0\.2/.test(note) && !/平台 C2=0\.3/.test(note)) : /Rp0\.2/.test(note)) problems.push('sigmaNote 与屈服口径不一致（把屈服数值解释成平台应力=指标错标）');
  if (/折中上界|为带下界/.test(JSON.stringify(m))) problems.push('含无文献出处的“经典下界/折中上界”表述');
  if (!/不参与验收/.test(m.engineeringReference?.note ?? '')) problems.push('历史比较区间未标为工程对照/不参与验收');
  if (mat && (m.matrix?.modulusGPa !== mat.modulusGPa || m.matrix?.yieldMPa !== mat.yieldMPa || m.matrix?.poisson !== mat.poisson)) problems.push('mechanics.matrix 与材料表不符');
  if (problems.length) return mk(SEM_ID, SEM_TITLE, 'fail', { reason: problems.join('；'), next: '报告内部不一致——用新版 CLI 重新导出整套交付件' });
  return mk(SEM_ID, SEM_TITLE, 'pass', { measured: evidence.join('；'), expected: '各项数值 = 自述模型 C·ρ^n × 基体常数（显示精度内）', source: '报告 mechanics.metrics 自述模型 + 材料表', evidence });
}

/** 旧版报告：只能核对“数值是否等于报告自述公式”；gyroid 错标可由数值不符实锤 */
function legacyMechanics(doc) {
  const m = doc.mechanics ?? {};
  const type = doc.design?.type;
  const mat = MATERIALS[doc.design?.material];
  const claimed = String(m.sigmaNote ?? '').match(/C2=([0-9.]+)·ρ̄\^([0-9.]+)/);
  if (!mat || !isNum(m.yieldStrengthMPa) || !isNum(m.relativeDensity) || !claimed) {
    return mk(SEM_ID, SEM_TITLE, 'unsupported', { reason: '旧版报告未给出可核对的模型公式（或材料不在表内），强度指标语义无法核实', next: '用 reportVersion 2 的 CLI 重新导出报告' });
  }
  const rho = m.relativeDensity;
  const expected = Number(claimed[1]) * Math.pow(rho, Number(claimed[2])) * mat.yieldMPa;
  const tol = 0.005 + 1e-9;
  if (Math.abs(m.yieldStrengthMPa - expected) <= tol) {
    return mk(SEM_ID, SEM_TITLE, 'warn', { measured: `${m.yieldStrengthMPa} MPa`, expected: `${expected.toFixed(2)} MPa（报告自述 C2=${claimed[1]}·ρ̄^${claimed[2]}×σs）`, unit: 'MPa', tolerance: '±0.005（显示舍入）',
      reason: '数值与自述公式一致；但旧版报告未声明屈服/平台的数量口径、E* 模型来源与适用域，未按 v2 契约核实', next: '如需可核实的指标语义，用新版 CLI 重新导出报告' });
  }
  let evidence = '';
  if (FEA_STRENGTH_FAMILIES.includes(type)) {
    const s = GYROID_STRENGTH;
    const rp = s.rp02[0] * Math.pow(s.map[0] * Math.pow(rho, s.map[1]), s.rp02[1]) * mat.yieldMPa;
    if (Math.abs(m.yieldStrengthMPa - rp) <= tol) {
      evidence = `；该数值等于 Rp0.2 模型 ${s.rp02[0]}·ρ̂^${s.rp02[1]}·σs = ${rp.toFixed(2)} MPa（ρ̂=${s.map[0]}·ρ̄^${s.map[1]}）——数值是 Rp0.2 屈服预测，文案却按平台应力描述，属指标错标`;
    }
  }
  return mk(SEM_ID, SEM_TITLE, 'fail', { measured: `${m.yieldStrengthMPa} MPa`, expected: `${expected.toFixed(2)} MPa（报告自述 C2=${claimed[1]}·ρ̄^${claimed[2]}×σs）`, unit: 'MPa', tolerance: '±0.005（显示舍入）',
    source: '报告 mechanics.sigmaNote 自述公式 × 材料表', reason: `yieldStrengthMPa 与报告自述公式不符${evidence}`,
    next: '用 reportVersion 2 的 CLI 重新导出整套交付件（node tpms.mjs scenario --design …）；旧报告的强度指标文案不可引用' });
}

/** 报告自身可判定的检查项（不含文件读回）：格式、字段、力学语义、容差门、仿真声明 */
export function reportChecks(doc, version) {
  const checks = [];
  const d = doc.design ?? {}, g = doc.geometry ?? {}, pa = doc.porosityAcceptance ?? {};
  const legacy = version === 'scenario-legacy';
  checks.push(mk('report.format', '场景报告识别', legacy ? 'warn' : 'pass', legacy
    ? { measured: '旧版场景报告（无 reportVersion / mechanics.metrics / simulation）', reason: '兼容提示：旧版 gyroid 报告存在已知文案风险——yieldStrengthMPa 实为 Rp0.2 预测而 sigmaNote 按平台应力描述；本工具不会把旧文案当作已核实', next: '用新版 CLI 重新导出以获得可核实的指标语义' }
    : { measured: '场景报告 reportVersion 2', source: 'report.command=scenario + reportVersion=2' }));
  const fp = fieldProblems(doc, version);
  checks.push(mk('report.fields', '报告字段类型/有限性/范围/跨字段一致', fp.length ? 'fail' : 'pass', fp.length
    ? { reason: fp.slice(0, 6).join('；') + (fp.length > 6 ? `；另 ${fp.length - 6} 项` : ''), next: '报告损坏或被改写——重新导出整套交付件' }
    : { measured: 'design / geometry / porosityAcceptance / mechanics / files 全部合法', source: 'tpms.mjs cmdScenario 报告契约' }));
  checks.push(legacy ? legacyMechanics(doc) : v2Mechanics(doc));
  // 容差门：scenario 的显式硬门 / 默认参考线（verify 的 3pp 判定下限是另一条路径，报告 policy 已分列）
  const tp = [];
  if (pa.enforced && !pa.pass) tp.push('显式容差未过（porosityAcceptance.pass=false）却仍生成交付件');
  if (typeof pa.pass === 'boolean' && typeof pa.deviation === 'number' && typeof pa.tolerance === 'number' && pa.pass !== (pa.deviation <= pa.tolerance)) tp.push('porosityAcceptance.pass 与 deviation ≤ tolerance 不一致');
  if (!legacy && pa.policy?.mode !== (pa.enforced ? 'explicit_tolerance' : 'default_reference_line')) tp.push('porosityAcceptance.policy.mode 与 enforced 不一致');
  checks.push(mk('report.tolerance_gate', '孔隙率容差门（scenario 路径）', tp.length ? 'fail' : (!pa.enforced && !pa.pass ? 'warn' : 'pass'), tp.length
    ? { reason: tp.join('；') }
    : { measured: pa.enforced ? `显式硬门 tolerance=${pa.tolerance}，pass=${pa.pass}` : `默认参考线 ${pa.tolerance}（非硬门），pass=${pa.pass}`,
      note: pa.enforced ? undefined : '未显式设置容差：超参考线只提示不拒绝；verify 命令另按 3pp 判定下限并单列 withinRequestedTolerance，二者不是同一判据' }));
  // 仿真声明（v2）
  if (legacy) checks.push(mk('report.simulation_claims', '仿真交付声明与清单一致', 'not_applicable', { reason: '旧版报告无 simulation 字段，无可核对的声明' }));
  else {
    const sim = doc.simulation ?? {};
    const inp = doc.files.find((f) => /\.inp$/i.test(f.path));
    const sp = [];
    if (sim.inp?.delivered !== !!inp) sp.push(`simulation.inp.delivered=${sim.inp?.delivered} 与清单${inp ? '含' : '不含'} INP 不一致`);
    if (inp && (sim.inp?.nodeCount !== inp.nodeCount || sim.inp?.elemCount !== inp.elemCount)) sp.push('simulation.inp 的节点/单元数与 files 清单不一致');
    if (sim.solverRun !== false || sim.results !== 'none') sp.push('报告声称存在求解结果——scenario 不运行求解器，该声明不可信');
    checks.push(mk('report.simulation_claims', '仿真交付声明与清单一致（INP 只是输入、无求解结果）', sp.length ? 'fail' : 'pass', sp.length
      ? { reason: sp.join('；') } : { measured: `INP ${inp ? '已交付（仅为求解输入）' : '未交付'}；求解结果：无；实体试验：无` }));
  }
  return checks;
}
