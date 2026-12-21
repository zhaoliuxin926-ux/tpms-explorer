#!/usr/bin/env node
// check-delivery.mjs —— TPMS 工程交付离线验收工具（只读）
//
// 收件人只有 Node.js 也能独立确认：文件是否齐全、STL 尺寸与孔隙率、INP 的材料/单元/压缩位移、
// 报告里的力学指标是什么口径、文件被截断/错配/改单位时是哪一项发现的。工具及其本地模块
// （delivery-check/）只依赖 Node 内置模块：不加载求解器、平台核心、浏览器或网络；不调用导出器
// 重新生成几何——所有读回都从交付文件本身独立完成。
//
// 用法：
//   node tpms/agent/check-delivery.mjs --report <前缀>.report.json [--json]   场景四件套（STL/INP/报告）
//   node tpms/agent/check-delivery.mjs --zip <交付包.zip> [--json]            Web 导出的 tpms-delivery/1.0 包
// 两种输入互斥。默认输出中文摘要与修复建议；--json 时 stdout 只有一个可解析对象，诊断走 stderr。
// 验收只读：不改名、不补文件、不在输入目录写缓存。完整性核对只说明文件与自带清单相符，
// 不能证明来源真实或适合制造。
//
// 退出码：0 通过（可带提示）｜2 调用/环境问题｜3 交付件不合格｜4 超出支持范围或必要证据不足｜1 工具内部异常
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { BudgetError, TOOL_VERSION, mk, summarize } from './delivery-check/common.mjs';
import { checkReport } from './delivery-check/run.mjs';

const USAGE = `用法:
  node tpms/agent/check-delivery.mjs --report <前缀>.report.json [--json]
  node tpms/agent/check-delivery.mjs --zip <交付包.zip> [--json]

选项:
  --report  scenario 命令生成的场景报告（同目录须有清单列出的 STL/INP）
  --zip     平台导出的交付包（tpms-delivery/1.0，仅 STORED）
  --json    stdout 只输出一个 JSON 对象
  --help    显示本说明
退出码: 0 通过 | 2 调用/环境问题 | 3 交付件不合格 | 4 超出支持范围或必要证据不足 | 1 工具内部异常`;

function usageProblem(msg) {
  console.error(`✗ ${msg}\n${USAGE}`);
  process.exit(2);
}

const opts = { json: false, help: false, report: null, zip: null };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const t = argv[i];
  if (t === '--json' || t === '--help') { opts[t.slice(2)] = true; continue; }
  if (t !== '--report' && t !== '--zip') usageProblem(`未知参数 "${t}"`);
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) usageProblem(`${t} 缺少路径`);
  if (opts[t.slice(2)]) usageProblem(`${t} 重复给出`);
  opts[t.slice(2)] = v;
  i++;
}
if (opts.help) { console.log(USAGE); process.exit(0); }
if (opts.report && opts.zip) usageProblem('--report 与 --zip 互斥，只能给一个入口');
if (!opts.report && !opts.zip) usageProblem('缺少入口：须给出 --report <场景报告.report.json> 或 --zip <交付包.zip>');

const kind = opts.report ? 'report' : 'zip';
const given = opts.report ?? opts.zip;
let entryReal;
try {
  const st = lstatSync(given);
  if (!st.isFile()) usageProblem(`入口不是普通文件：${path.resolve(given)}`);
  entryReal = realpathSync(given);
} catch (e) {
  usageProblem(`入口文件无法访问（${e.code ?? e.message}）：${path.resolve(given)}`);
}

const KIND_CN = { report: '场景报告（--report）', zip: 'Web 交付包（--zip）' };
const VERDICT_CN = { pass: '通过', fail: '不合格', unsupported: '超出支持范围或必要证据不足', error: '工具内部异常' };
const MARK = { pass: '✓', fail: '✗', warn: '!', unsupported: '?', not_applicable: '-' };
const KIND_METRIC = { analytic_prediction: '解析预测', empirical_estimate: '经验估计', not_available: '无模型' };
const pct = (v, d = 3) => (typeof v === 'number' && Number.isFinite(v) ? (v * 100).toFixed(d) + '%' : '—');
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '—');
const disp = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(6) : '—');

function renderFacts(f, kind) {
  const L = [];
  const d = f.design;
  if (kind === 'zip') {
    if (d) {
      L.push(`  设计    ${d.type}，目标孔隙率 ${pct(d.target, 1)}，材料 ${d.material}，${d.periods} 周期 × ${num(d.cellSizeMm, 4)} mm，${d.mode}/${d.container}，总宽 ${num(d.sizeMm, 4)} mm${d.explicitWidth != null ? `（界面显式设定 ${d.explicitWidth} mm）` : '（1 周期 = 1 mm）'}`);
      L.push(`          清单记录的实际构建分辨率 R${d.buildResolution ?? '—'}；界面请求的分辨率不随包保存，无法对照`);
    }
    if (f.stl) {
      const s = f.stl;
      L.push(`  STL     ${s.file}：${s.bytes} 字节，${s.triCount ?? '—'} 三角 / ${s.vertexCount ?? '—'} 顶点`);
      if (s.spans) L.push(`          三轴跨度 ${s.spans.map((v) => num(v, 4)).join(' / ')} mm（清单总宽 ${num(d?.sizeMm, 4)} ±${num((d?.sizeMm ?? 0) * 0.02, 4)}）；开放边 ${s.openEdges} / 非流形 ${s.nonManifoldEdges} / 定向错 ${s.misorientedEdges}`);
    }
    if (f.porosity) L.push(`          STL 孔隙率 ${pct(f.porosity.stl, 3)}（实体体积 ${num(f.porosity.volume, 2)} mm³ / ${f.porosity.envelope} mm³）；与设计目标差 ${num(f.porosity.devPp, 3)} pp——Web 包无显式目标容差，仅披露`);
    if (f.metricsClaim) L.push(`  清单指标  E*/Es=${f.metricsClaim.gibsonAshbyE.toExponential(6)}，隐含孔隙率 ${pct(f.metricsClaim.impliedPorosity, 3)}（${f.metricsClaim.law}）；与 STL 实测差 ${num(f.metricsClaim.devPp, 3)} pp`);
    L.push('  尚未取得  求解结果（交付包不含 INP，也未运行求解器）；实体压缩试验数据');
    if (f.sizeContract) L.push(`  尺寸    ${f.sizeContract}`);
    return L;
  }
  if (d) L.push(`  设计    ${d.type}，目标孔隙率 ${num(d.target, 4)}，${d.material}${d.materialLabel && d.materialLabel !== d.material ? `（${d.materialLabel}）` : ''}，R${d.resolution} × ${d.periods} 周期，${d.mode}/${d.container}，总宽 ${d.sizeMm} mm，名义应变 ${d.nominalStrain}${d.isoGrad ? '，渐变等值场' : ''}`);
  if (f.stl) {
    const s = f.stl;
    L.push(`  STL     ${s.file}：${s.bytes} 字节，${s.triCount ?? '—'} 三角 / ${s.vertexCount ?? '—'} 顶点`);
    if (s.spans) {
      L.push(`          三轴跨度 ${s.spans.map((v) => num(v, 4)).join(' / ')} mm（期望 ${d?.sizeMm} ±${num((d?.sizeMm ?? 0) * 0.02, 4)}）；开放边 ${s.openEdges} / 非流形 ${s.nonManifoldEdges} / 定向错 ${s.misorientedEdges}`);
      L.push(`          孔隙率 ${pct(s.porosity)}（闭合体积 ${num(s.volume, 2)} mm³；与报告 ${pct(s.reportMeshPorosity)} 差 ${typeof s.porosity === 'number' && typeof s.reportMeshPorosity === 'number' ? Math.abs((s.porosity - s.reportMeshPorosity) * 100).toFixed(3) : '—'}pp；目标 ${pct(d?.target, 1)}）`);
    }
  }
  if (f.voxel) {
    const v = f.voxel;
    L.push(`  体素    ${pct(v.porosity)}（C3D8 ${v.solidCount} / ${v.rule === 'R³' ? `R³=${v.insideCount}` : `圆柱内体素 ${v.insideCount}`}；与目标差 ${typeof v.porosity === 'number' ? Math.abs((v.porosity - v.target) * 100).toFixed(3) : '—'}pp——网格与体素分别求解等值参数，两口径允许不同）`);
  }
  if (f.inp) {
    const i = f.inp;
    L.push(`  INP     ${f.inpFile ?? ''}：节点 ${i.nodeCount} / C3D8 ${i.elemCount}，棱长 ${num(i.h, 6)} mm，节点跨度 ${i.spans.map((v) => num(v, 4)).join(' / ')} mm`);
    L.push(`          材料 E=${i.elastic?.[0] ?? '—'} MPa，ν=${i.elastic?.[1] ?? '—'}；NSET_TOP 的 U3=${disp(i.topU3)} mm，NSET_BOTTOM 的 U3=${disp(i.bottomU3)}${i.lateralFixed ? '' : '（仅约束 U3）'}；周期边界方程：未施加`);
  }
  if (f.mechanics?.metrics) {
    const m = f.mechanics;
    const vals = Object.values(m.metrics).map((x) => `${x.name} ${x.value === null ? '无模型' : `${x.value} ${x.unit}`}（${KIND_METRIC[x.kind] ?? x.kind}）`);
    L.push(`  力学    基体：Es=${m.matrix?.modulusGPa} GPa，σs=${m.matrix?.yieldMPa} MPa（材料表工程近似值）；密度：名义 ρ̄=${num(m.density?.nominal, 6)}，模型映射 ${m.density?.mapped === null ? '无' : num(m.density?.mapped, 6)}`);
    L.push(`          ${vals.join('；')}——均为解析预测，不是求解结果`);
  } else if (f.mechanics?.legacy) {
    const m = f.mechanics.legacy;
    L.push(`  力学    旧版报告：E*=${m.youngsModulusGPa} GPa，yieldStrengthMPa=${m.yieldStrengthMPa} MPa（口径见 report.mechanics_semantics）`);
  }
  L.push('  尚未取得  求解结果（INP 只是输入，未运行求解器）；实体压缩试验数据');
  if (f.sizeContract) L.push(`  尺寸    ${f.sizeContract}`);
  return L;
}

function renderText(res) {
  const { counts, verdict, exitCode } = summarize(res.checks);
  const L = [];
  L.push(`TPMS 交付离线验收 v${TOOL_VERSION}｜输入类型：${KIND_CN[res.input.kind]}`);
  L.push(`入口：${res.input.path}`);
  L.push(`总判定：${VERDICT_CN[verdict]}（退出码 ${exitCode}）｜pass ${counts.pass} · fail ${counts.fail} · warn ${counts.warn} · 不适用 ${counts.not_applicable} · 不支持 ${counts.unsupported}｜耗时 ${(res.elapsedMs / 1000).toFixed(1)} s`);
  L.push('', '读回事实', ...renderFacts(res.facts ?? {}, res.input.kind), '', `检查项（${res.checks.length}）`);
  for (const c of res.checks) {
    L.push(`  ${MARK[c.status]} ${c.id}  ${c.title}${c.status === 'pass' && c.measured !== undefined ? `｜${c.measured}` : ''}`);
    if (c.status === 'pass') continue;
    if (c.measured !== undefined) L.push(`        实测：${c.measured}`);
    if (c.expected !== undefined) L.push(`        期望：${c.expected}${c.unit ? `（单位 ${c.unit}）` : ''}${c.tolerance ? `｜容差 ${c.tolerance}` : ''}`);
    if (c.reason) L.push(`        原因：${c.reason}`);
    if (c.note) L.push(`        说明：${c.note}`);
    if (c.next) L.push(`        下一步：${c.next}`);
  }
  if (counts.fail) L.push('', '结论：交付件不合格——按上面 ✗ 项的“下一步”处理后重新导出，再跑一次本工具。');
  else if (counts.unsupported) L.push('', '结论：存在超出支持范围或证据不足的项（?），不能判为通过——见各项说明。');
  else if (counts.warn) L.push('', '结论：必检项全部通过；! 项为提示（不影响交付完整性，但求解/引用前须知晓）。');
  else L.push('', '结论：已声明范围内全部必检项通过。完整性核对不证明来源真实或适合制造。');
  return L.join('\n');
}

const t0 = Date.now();
let result;
try {
  if (kind === 'zip') {
    const { checkZip } = await import('./delivery-check/zip.mjs');
    result = await checkZip(entryReal);
  } else result = await checkReport(entryReal);
} catch (e) {
  if (e instanceof BudgetError) {
    result = { input: { kind, path: entryReal }, checks: [mk('budget', '读取预算（文件大小/三角数/节点数/成员数上限）', 'unsupported', { reason: e.message })], facts: {} };
  } else {
    const err = { name: e?.name, message: e?.message, stack: e?.stack };
    if (opts.json) console.log(JSON.stringify({ tool: 'tpms-check-delivery', version: TOOL_VERSION, input: { kind, path: entryReal }, verdict: 'error', exitCode: 1, error: err }, null, 2));
    else { console.error('✗ 工具内部异常（不是输入不合格）——请把下面的定位信息反馈给维护者：'); console.error(err.stack ?? err.message); }
    process.exit(1);
  }
}
const { counts, verdict, exitCode } = summarize(result.checks);
const out = { tool: 'tpms-check-delivery', version: TOOL_VERSION, input: result.input, verdict, exitCode, counts, checks: result.checks, facts: result.facts ?? {}, elapsedMs: Date.now() - t0 };
if (opts.json) console.log(JSON.stringify(out, null, 2));
else console.log(renderText(out));
process.exitCode = exitCode;
