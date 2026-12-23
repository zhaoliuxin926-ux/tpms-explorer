// node tpms/.verify/check_delivery_test.mjs
// 工程交付离线验收回归：① 场景报告力学语义守卫（W1）② check-delivery.mjs 故障注入（W2–W4）。
// 零外部依赖（仅 Node 内置模块）；样本全部写入 os.tmpdir() 下本次独立目录，退出时清理，不改仓库。
// 每个负例断言「退出码 + 检查 ID + 失败原因」，不满足于「非零退出」。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INP_LIMITS } from '../agent/delivery-check/inp.mjs';
import { analyzeStl, STL_LIMITS } from '../agent/delivery-check/stl.mjs';
import { E_LAW_FEA, ZIP_LIMITS } from '../agent/delivery-check/zip.mjs';
import { DENSITY_MAP_FAMILIES, GYROID_STRENGTH } from '../agent/delivery-check/report.mjs';
import { FEA_STRENGTH_FAMILIES, MATERIALS } from '../agent/delivery-check/common.mjs';
import { cylinderInsideCount } from '../agent/delivery-check/run.mjs';
import { buildStoredZip, crc32 } from './stored_zip_fixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = path.join(ROOT, 'tpms', 'agent', 'tpms.mjs');
const TOOL = path.join(ROOT, 'tpms', 'agent', 'check-delivery.mjs');
const G60_DESIGN = path.join(ROOT, 'tpms', 'agent', 'examples', 'gyroid-g60-reference.json');
const work = mkdtempSync(path.join(tmpdir(), 'tpms-check-delivery-'));
// TPMS_KEEP_WORK=1：退出时保留样本目录（排查失败样本用），并打印其路径
process.on('exit', () => {
  if (process.env.TPMS_KEEP_WORK) { console.error('保留样本目录：' + work); return; }
  try { rmSync(work, { recursive: true, force: true }); } catch { /* 最佳努力 */ }
});

let pass = 0;
const failures = [];
function check(name, fn) {
  try { fn(); pass++; console.log('PASS', name); }
  catch (e) { failures.push(name + ' — ' + String(e?.message ?? e).split('\n')[0]); console.log('FAIL', name, '—', String(e?.message ?? e).split('\n')[0]); }
}
const safeJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
/** 在 cwd 目录运行 CLI / 工具，返回 { status, json, stdout, stderr } */
function run(script, args, cwd, env) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', timeout: 240_000, maxBuffer: 256 * 1024 * 1024, env: env ? { ...process.env, ...env } : process.env });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json: safeJson(r.stdout) };
}
const scenario = (designFile, cwd) => run(CLI, ['scenario', '--design', designFile, '--json'], cwd);
const tool = (args, cwd, env) => run(TOOL, args, cwd, env);
const sha16 = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 16);
const writeJson = (file, obj) => writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');

// ══ S1 · 场景报告力学语义（W1）：Rp0.2 / 平台应力 / 经验估计分列，JSON 与 Markdown 同源 ══
{
  const S1 = path.join(work, 's1');
  mkdirSync(S1);
  const design = (name, obj) => { const p = path.join(S1, name + '.json'); writeJson(p, obj); return p; };
  // 手写常数独立复算（与 gibson-ashby.ts 源码口径一致；不经 CLI 输出反推）
  const rhoHatG = 1.01461 * Math.pow(0.4, 1.02161);
  const rp02 = 0.54 * Math.pow(rhoHatG, 2.02) * 880;
  const plateau = 1.64 * Math.pow(rhoHatG, 2.41) * 880;
  const eStar = 0.9914 * Math.pow(rhoHatG, 2.2028) * 110;

  const gy = scenario(design('gy', { type: 'gyroid', porosity: 0.6, material: 'tc4', resolution: 48, periods: 2, tolerance: 0.01, out: 'gy' }), S1);
  check('S1-1 gyroid：yieldStrength=Rp0.2，平台应力为独立指标，数值与手算一致', () => {
    assert.equal(gy.status, 0, gy.stderr);
    assert.equal(gy.json.reportVersion, 2, 'reportVersion 缺失——旧报告的指标语义不可核实');
    const m = gy.json.mechanics;
    assert.equal(m.schemaVersion, 2);
    const y = m.metrics?.yieldStrength, p = m.metrics?.plateauStress, e = m.metrics?.youngsModulus;
    assert.ok(y && p && e, 'metrics 三项（youngsModulus/yieldStrength/plateauStress）须齐备');
    assert.equal(y.quantity, 'Rp0.2', 'gyroid 的 yieldStrengthMPa 实为 Rp0.2 预测，必须如实标注');
    assert.ok(Math.abs(y.value - rp02) <= 0.005 + 1e-9, `Rp0.2 应≈${rp02.toFixed(2)}，实得 ${y.value}`);
    assert.equal(y.unit, 'MPa');
    assert.equal(y.kind, 'analytic_prediction');
    assert.equal(p.quantity, 'plateau');
    assert.ok(Math.abs(p.value - plateau) <= 0.005 + 1e-9, `平台应力应≈${plateau.toFixed(2)}，实得 ${p.value}`);
    assert.ok(Math.abs(e.value - eStar) <= 0.00005 + 1e-9, `E* 应≈${eStar.toFixed(4)}，实得 ${e.value}`);
    assert.equal(e.unit, 'GPa');
    // 旧字段保留且与新指标同值（旧消费者不受影响）
    assert.equal(m.yieldStrengthMPa, y.value);
    assert.equal(m.youngsModulusGPa, e.value);
    assert.equal(typeof m.inLiteratureBand, 'boolean');
    // 名义密度与模型内部映射密度分开披露
    assert.equal(m.density.nominal, 0.4);
    assert.ok(Math.abs(m.density.mapped - rhoHatG) < 5e-7, '映射密度 ρ̂ 须披露');
  });
  check('S1-2 gyroid：sigmaNote/对照区间不再把 Rp0.2 解释成平台应力，对照区间声明不参与验收', () => {
    const m = gy.json.mechanics;
    assert.ok(!/平台 C2=0\.3/.test(m.sigmaNote), 'sigmaNote 仍把该数值描述为平台应力');
    assert.ok(/Rp0\.2/.test(m.sigmaNote), 'sigmaNote 须点明 Rp0.2');
    const all = JSON.stringify(m);
    assert.ok(!/折中上界|为带下界/.test(all), '“经典下界/折中上界”无文献出处，须清理');
    assert.ok(m.engineeringReference && /不参与验收/.test(m.engineeringReference.note), '历史比较区间须标为工程对照且不参与验收');
    // 跨域提示：强度律标定基于示例 PLA 本构 → tc4 属跨材料外推
    assert.ok(Array.isArray(m.crossDomainNotes) && m.crossDomainNotes.some((s) => /跨材料/.test(s)), '材料跨域使用须有提示');
    // 求解结果状态：只有输入，没有结果
    assert.equal(gy.json.simulation.solverRun, false);
    assert.equal(gy.json.simulation.results, 'none');
  });
  check('S1-3 gyroid：Markdown 与 JSON 同源（Rp0.2、平台应力、工程对照、未施加周期方程）', () => {
    const md = readFileSync(path.join(S1, 'gy.report.md'), 'utf8');
    const m = gy.json.mechanics;
    assert.ok(/Rp0\.2/.test(md), 'MD 须出现 Rp0.2');
    assert.ok(md.includes(m.metrics.plateauStress.value.toFixed(2)), 'MD 须列出平台应力数值');
    assert.ok(/工程对照/.test(md) && /不参与验收/.test(md), 'MD 须把历史带标为工程对照');
    assert.ok(!/为带下界|折中上界/.test(md));
    assert.ok(!/预置 PBC 周期节点集/.test(md), 'MD 不得把仅命名的 PBC 节点集写成已施加周期边界');
    assert.ok(/未施加/.test(md) && /\*EQUATION|周期边界方程/.test(md), 'MD 须说明周期边界方程未施加');
    assert.ok(/横向/.test(md) && /刚体/.test(md), 'MD 须提示仅约束 U3、横向刚体自由度未约束');
    assert.ok(!md.includes('undefined'), 'MD 不得出现 undefined（渲染表漏项）');
    assert.ok(/解析预测/.test(md) && !/文献带/.test(md), '数值种类须标为解析预测，不再称文献带');
    const j = gy.json;
    assert.equal(j.simulation.inp.delivered, true);
    assert.ok(/未施加/.test(j.simulation.inp.periodic));
  });
  const gyInp = readFileSync(path.join(S1, 'gy.inp'), 'utf8');
  check('S1-4 gyroid：INP 实况与报告一致（无 *EQUATION，仅 U3 约束，位移 −ε·L）', () => {
    assert.ok(!/^\*EQUATION/m.test(gyInp), 'INP 内不应存在 *EQUATION（报告也不得声称已施加）');
    const bc = gyInp.split(/^\*BOUNDARY\r?$/m)[1]?.split(/^\*/m)[0] ?? '';
    assert.deepEqual(bc.trim().split(/\r?\n/), ['NSET_BOTTOM, 3, 3, 0.0', 'NSET_TOP, 3, 3, -0.100000']);
    assert.ok(!/\b(1|2),\s*[123],/.test(bc), 'BOTTOM 不得写成全固定');
  });

  const sw = scenario(design('sw', { type: 'schwarz', porosity: 0.7, material: 'polymer', resolution: 48, periods: 2, out: 'sw' }), S1);
  check('S1-5 非 Gyroid（schwarz/polymer）：屈服为 GA 经验估计，平台应力留空不以 0 或屈服值代替', () => {
    assert.equal(sw.status, 0, sw.stderr);
    const m = sw.json.mechanics;
    const rho = 1 - 0.7;
    const y = m.metrics?.yieldStrength, p = m.metrics?.plateauStress, e = m.metrics?.youngsModulus;
    assert.equal(y.kind, 'empirical_estimate', '非标定族的屈服只能标为经验估计');
    assert.equal(y.quantity, 'yield_estimate');
    assert.equal(y.model.C, 0.3);
    assert.equal(y.model.n, 1.5);
    assert.ok(Math.abs(y.value - 0.3 * Math.pow(rho, 1.5) * 50) <= 0.005 + 1e-9, `GA 屈服估计应≈${(0.3 * Math.pow(rho, 1.5) * 50).toFixed(2)}，实得 ${y.value}`);
    assert.equal(e.model.C, 0.35);
    assert.equal(e.model.n, 2);
    assert.equal(e.model.density, 'nominal', '非标定族不得套用 gyroid 的密度映射');
    assert.equal(p.value, null, '无平台模型时 plateauStress.value 必须为 null');
    assert.equal(p.kind, 'not_available');
    assert.ok(typeof p.reason === 'string' && p.reason.length > 0, '缺项须给原因');
    assert.equal(m.density.mapped, null);
    assert.ok(m.crossDomainNotes.some((s) => /无 FEA 标定|经验/.test(s)), '须提示该族无 FEA 标定');
    assert.ok(!m.crossDomainNotes.some((s) => /跨材料/.test(s)), 'GA 经验式非 FEA 标定，不应误贴“跨材料外推”标定提示');
  });
  check('S1-6 schwarz：Markdown 同源（无平台应力行数值、经验估计标注）', () => {
    const md = readFileSync(path.join(S1, 'sw.report.md'), 'utf8');
    assert.ok(/经验估计/.test(md));
    assert.ok(/无平台应力模型|不给出/.test(md), 'MD 须说明该族无平台应力模型');
    assert.ok(!/\|\s*0\.00\s*\|/.test(md), 'MD 不得把平台应力写成 0');
  });

  check('S1-7 容差双路径：scenario 显式硬门 / 默认参考线 与 verify 的 3pp 判定下限分列', () => {
    const pa = gy.json.porosityAcceptance;
    assert.equal(pa.enforced, true);
    assert.equal(pa.policy.mode, 'explicit_tolerance');
    const swPa = sw.json.porosityAcceptance; // 未给 tolerance
    assert.equal(swPa.enforced, false);
    assert.equal(swPa.policy.mode, 'default_reference_line');
    assert.ok(/3pp/.test(swPa.policy.verifyPathNote), '须说明 verify 另有 3pp 判定下限，二者不是同一路径');
    assert.ok(/verify/.test(swPa.policy.verifyPathNote));
    const md = readFileSync(path.join(S1, 'sw.report.md'), 'utf8');
    assert.ok(/默认参考线/.test(md) && /3pp/.test(md), 'MD 须区分两条路径');
  });

  const gr = scenario(design('gr', { type: 'gyroid', porosity: 0.6, material: 'tc4', resolution: 48, periods: 2, isoGrad: { values: [-0.1, 0, 0.1] }, out: 'gr' }), S1);
  check('S1-8 渐变（isoGrad）：INP 明确缺席，材料模板不得写成已交付模型', () => {
    assert.equal(gr.status, 0, gr.stderr);
    assert.equal(gr.json.files.length, 1);
    assert.ok(gr.json.files[0].path.endsWith('.stl'));
    assert.ok(!existsSync(path.join(S1, 'gr.inp')));
    const sim = gr.json.simulation;
    assert.equal(sim.inp.delivered, false);
    assert.ok(/渐变|isoGrad/.test(sim.inp.reason));
    assert.equal(gr.json.mechanics.inpElastic.delivered, false, '无 INP 时 inpElastic 只是模板值');
    assert.equal(gr.json.geometry.voxelPorosity, null);
    assert.ok(gr.json.mechanics.crossDomainNotes.some((s) => /渐变|isoGrad/.test(s)), '渐变设计须提示力学预测按名义密度代入');
    const md = readFileSync(path.join(S1, 'gr.report.md'), 'utf8');
    assert.ok(/未交付|未生成/.test(md) && /INP/.test(md));
    assert.ok(!/预置/.test(md));
  });
}

// ══ 工具测试公共夹具 ══
const byId = (j) => Object.fromEntries((j?.checks ?? []).map((c) => [c.id, c]));
/** 递归复制目录。不用 fs.cpSync：Node 25.2.1/Windows 下 cpSync 递归复制到含中文的目标路径会生成乱码目录且不复制文件（本轮实测）。 */
function copyTree(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src)) {
    const s = path.join(src, name), d = path.join(dst, name);
    if (statSync(s).isDirectory()) copyTree(s, d); else copyFileSync(s, d);
  }
}
/** 负例断言：进程退出码 + JSON exitCode + 指定检查项为 fail + 原因关键词 + 有下一步 */
function expectFail(reportFile, exitCode, failId, reasonRe, extra) {
  const r = tool(['--report', reportFile, '--json'], path.dirname(reportFile));
  assert.equal(r.json?.exitCode, exitCode, `exitCode 应为 ${exitCode}（stderr: ${r.stderr.slice(0, 200)}；stdout: ${r.stdout.slice(0, 200)}）`);
  assert.equal(r.status, exitCode, '进程退出码须与 JSON exitCode 一致');
  const c = byId(r.json)[failId];
  assert.ok(c, `缺检查项 ${failId}（实有：${r.json.checks.map((x) => x.id).join(',')}）`);
  assert.equal(c.status, 'fail', `${failId} 应为 fail（实得 ${c.status}：${c.reason ?? c.measured}）`);
  const text = `${c.reason ?? ''} ${c.measured ?? ''}`;
  if (reasonRe) assert.ok(reasonRe.test(text), `${failId} 原因应匹配 ${reasonRe}（实得：${text}）`);
  assert.ok(c.next, `${failId} 须给出下一步`);
  if (extra) extra(r.json, byId(r.json));
  return r.json;
}
/** 复制样件目录 → 就地变异 →（sync）把报告 files[] 的 bytes/sha256_16 与 Markdown 里的摘要同步为变异后的事实——
 *  模拟“文件错了但清单自洽”，确保抓到问题的是实质检查而不是浅层的摘要不符 */
function mutated(srcDir, name, mutate, sync = true) {
  const dir = path.join(work, 'mut', name);
  copyTree(srcDir, dir);
  const reportFile = path.join(dir, 's.report.json');
  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  const ctx = { dir, report, reportFile, stl: path.join(dir, 's.stl'), inp: path.join(dir, 's.inp'), md: path.join(dir, 's.report.md') };
  mutate(ctx);
  if (sync) {
    let md = readFileSync(ctx.md, 'utf8');
    for (const f of report.files) { const b = readFileSync(path.join(dir, f.path)); md = md.split(f.sha256_16).join(sha16(b)); f.bytes = b.length; f.sha256_16 = sha16(b); }
    writeFileSync(ctx.md, md, 'utf8');
  }
  writeJson(reportFile, report);
  return reportFile;
}
// STL 变异
function rewriteStl(file, mapTri) { // mapTri(50 字节三角, i) → 新 Buffer；返回 null 表示删除该三角
  const buf = readFileSync(file);
  const n = buf.readUInt32LE(80);
  const out = [Buffer.from(buf.subarray(0, 84))];
  for (let i = 0; i < n; i++) { const t = mapTri(Buffer.from(buf.subarray(84 + i * 50, 84 + (i + 1) * 50)), i); if (t) out.push(t); }
  const b = Buffer.concat(out);
  b.writeUInt32LE(out.length - 1, 80);
  writeFileSync(file, b);
  return out.length - 1;
}
const scaleStl = (s) => (file) => rewriteStl(file, (t) => { for (let v = 0; v < 3; v++) for (let c = 0; c < 3; c++) { const o = 12 + v * 12 + c * 4; t.writeFloatLE(t.readFloatLE(o) * s, o); } return t; });
// INP 变异（行级）
function editInp(file, fn) {
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  fn(lines);
  assert.notEqual(lines.join('\n'), text, 'INP 变异未生效');
  writeFileSync(file, lines.join('\n'), 'utf8');
}
const lineAfter = (lines, kw) => { const i = lines.findIndex((l) => l.startsWith(kw)); assert.ok(i >= 0, `INP 缺 ${kw}`); return i + 1; };
const setElemNodes = (lines, fn) => { const i = lineAfter(lines, '*ELEMENT, TYPE=C3D8'); const f = lines[i].split(', '); fn(f); lines[i] = f.join(', '); };
/** 由新版报告合成“旧版报告”（W0 原版形态）：删 v2 字段、恢复旧 sigmaNote、meshPorosity 取定向前内部值 */
function toLegacy(report) {
  const { reportVersion, simulation, ...rest } = JSON.parse(JSON.stringify(report));
  void reportVersion; void simulation;
  const geo = rest.geometry;
  geo.meshPorosity = geo.preOrientationPorosity;
  geo.meshPorosityDeviation = +Math.abs(geo.meshPorosity - rest.design.porosity).toFixed(6);
  delete geo.meshPorosityBasis; delete geo.preOrientationPorosity;
  const { policy, ...pa } = rest.porosityAcceptance;
  void policy;
  pa.measured = geo.meshPorosity; pa.deviation = Math.abs(pa.measured - pa.target); pa.pass = pa.deviation <= pa.tolerance;
  rest.porosityAcceptance = pa;
  const m = rest.mechanics;
  const { delivered, ...inpElastic } = m.inpElastic;
  void delivered;
  rest.mechanics = { method: 'Gibson-Ashby 解析工程口径（非 FEA）', relativeDensity: m.relativeDensity, youngsModulusGPa: m.youngsModulusGPa,
    literatureBandGPa: m.literatureBandGPa, inLiteratureBand: m.inLiteratureBand, yieldStrengthMPa: m.yieldStrengthMPa,
    sigmaNote: '平台 C2=0.3·ρ̄^1.5（网格泡沫折中上界）；经典开孔泡沫 0.23·ρ̄^1.5 为带下界', inpElastic };
  rest.files = rest.files.map((f) => (/\.inp$/i.test(f.path) ? { ...f, role: 'Abaqus 体素压缩模型（C3D8，预置周期边界节点集）' } : f));
  return rest;
}

// ══ S2 · 工具正例：新版小样 / 定向前口径族 / 非 Gyroid / 圆柱 / 渐变 / 旧版兼容 ══
{
  const S2 = path.join(work, 's2');
  mkdirSync(S2);
  const sample = (name, designObj) => {
    const dir = path.join(S2, name);
    mkdirSync(dir);
    writeJson(path.join(dir, 'd.json'), { ...designObj, out: 's' });
    const r = scenario(path.join(dir, 'd.json'), dir);
    return { dir, r, report: r.json, reportFile: path.join(dir, 's.report.json') };
  };
  const base = sample('base', { type: 'gyroid', porosity: 0.6, material: 'tc4', resolution: 48, periods: 2 });
  const ok = sample('iwp', { type: 'iwp', porosity: 0.6, material: 'tc4', resolution: 48, periods: 2 });
  const sw = sample('sw', { type: 'schwarz', porosity: 0.7, material: 'polymer', resolution: 48, periods: 2 });
  const cyl = sample('cyl', { type: 'gyroid', porosity: 0.6, material: 'tc4', resolution: 64, periods: 2, container: 'cylinder' });
  const grad = sample('grad', { type: 'gyroid', porosity: 0.6, material: 'tc4', resolution: 48, periods: 2, isoGrad: { values: [-0.1, 0, 0.1] } });
  check('S2-0 夹具：五个小样由当前 CLI 生成（gyroid/iwp/schwarz/圆柱/渐变）', () => {
    for (const s of [base, ok, sw, cyl, grad]) assert.equal(s.r.status, 0, `${path.basename(s.dir)}: ${s.r.stderr}`);
  });
  check('S2-1 生产侧口径：报告 meshPorosity = 导出 STL 闭合体积；定向前内部值如实披露', () => {
    for (const s of [base, ok]) {
      assert.equal(s.report.geometry.meshPorosityBasis, 'exported-stl-closed-volume');
      assert.ok(Number.isFinite(s.report.geometry.preOrientationPorosity));
    }
    // iwp R48k2 的原始网格含 0.5% 绕向不一致三角：定前后口径相差 ~0.34pp（本轮实测机制，防回退）
    assert.ok(Math.abs(ok.report.geometry.preOrientationPorosity - ok.report.geometry.meshPorosity) > 2e-3, 'iwp 定向前/后口径差应 >0.2pp');
    const md = readFileSync(path.join(ok.dir, 's.report.md'), 'utf8');
    assert.ok(/定向前的索引流/.test(md), 'MD 须披露定向前内部测量值');
    assert.ok(/导出 STL 闭合体积口径/.test(md));
  });
  const t = tool(['--report', base.reportFile, '--json'], S2);
  check('S2-2 新版小样：--json 下 stdout 恰为一个对象，退出 0，必检项全过', () => {
    assert.equal(t.stderr, '', '通过路径不应有 stderr 诊断');
    assert.equal(t.json?.exitCode, 0);
    assert.equal(t.json.verdict, 'pass');
    assert.equal(t.json.counts.fail, 0);
    assert.equal(t.json.counts.unsupported, 0);
    const ids = byId(t.json);
    for (const id of ['report.format', 'report.fields', 'report.mechanics_semantics', 'report.tolerance_gate', 'report.simulation_claims', 'report.file_list',
      'file.stl.integrity', 'file.inp.integrity', 'stl.format', 'stl.coordinates', 'stl.topology', 'stl.degenerate', 'stl.normals', 'stl.counts', 'stl.size',
      'stl.porosity_vs_report', 'stl.porosity_vs_target', 'inp.format', 'inp.nodes', 'inp.elements', 'inp.grid', 'inp.counts', 'inp.nsets', 'inp.material',
      'inp.boundary', 'inp.step', 'inp.voxel_porosity', 'report.markdown_companion']) assert.equal(ids[id]?.status, 'pass', `${id} 应 pass（实得 ${ids[id]?.status}）`);
    assert.deepEqual(t.json.counts, { pass: 29, fail: 0, warn: 2, not_applicable: 0, unsupported: 0 });
  });
  check('S2-3 读回事实与期望一致（尺寸/两种孔隙率/材料/−ε·L 位移/输入与预测分列）', () => {
    const f = t.json.facts;
    for (const s of f.stl.spans) assert.ok(Math.abs(s - 2) <= 0.04, `跨度 ${s}`);
    assert.ok(Math.abs(f.stl.porosity - f.stl.reportMeshPorosity) < 2e-5);
    assert.ok(Math.abs(f.stl.porosity - 0.6) <= 0.01);
    assert.equal(f.voxel.insideCount, 48 ** 3);
    assert.ok(Math.abs(f.voxel.porosity - (1 - f.voxel.solidCount / 48 ** 3)) < 1e-12);
    const inpEntry = base.report.files.find((x) => /\.inp$/.test(x.path));
    assert.equal(f.inp.nodeCount, inpEntry.nodeCount);
    assert.equal(f.inp.elemCount, inpEntry.elemCount);
    assert.equal(f.inp.elastic[0], 110000); assert.equal(f.inp.elastic[1], 0.34);
    assert.ok(Math.abs(f.inp.topU3 + 0.05 * 2) <= 5e-7 + 1e-12);
    assert.equal(f.inp.bottomU3, 0);
    assert.equal(f.inp.lateralFixed, false);
    assert.equal(f.inp.periodicApplied, false);
    assert.equal(f.mechanics.metrics.plateauStress.value, 156.58);
    assert.equal(f.mechanics.metrics.yieldStrength.quantity, 'Rp0.2');
  });
  const text = tool(['--report', base.reportFile], S2);
  check('S2-4 默认文本输出含可读事实，不含 undefined', () => {
    assert.equal(text.status, 0);
    assert.ok(/三轴跨度 2\.00\d\d \/ 2\.00\d\d \/ 2\.00\d\d mm/.test(text.stdout), text.stdout.slice(0, 400));
    assert.ok(/U3=-0\.100000 mm/.test(text.stdout));
    assert.ok(/E=110000 MPa/.test(text.stdout));
    assert.ok(/Rp0\.2 屈服强度 73\.86 MPa/.test(text.stdout));
    assert.ok(/尚未取得\s+求解结果/.test(text.stdout));
    assert.ok(!text.stdout.includes('undefined'));
    assert.ok(/总判定：通过（退出码 0）/.test(text.stdout));
  });
  check('S2-5 非 Gyroid（schwarz/polymer）：材料表 E=3500 MPa、ν=0.4，平台应力无模型', () => {
    const r = tool(['--report', sw.reportFile, '--json'], S2);
    assert.equal(r.json.exitCode, 0);
    assert.equal(r.json.facts.inp.elastic[0], 3500);
    assert.equal(r.json.facts.inp.elastic[1], 0.4);
    assert.equal(r.json.facts.mechanics.metrics.plateauStress.value, null);
    assert.equal(byId(r.json)['inp.material'].status, 'pass');
  });
  check('S2-6 定向前口径族（iwp）：新版报告与 STL 真值一致，工具退出 0', () => {
    const r = tool(['--report', ok.reportFile, '--json'], S2);
    assert.equal(r.json.exitCode, 0);
    assert.equal(byId(r.json)['stl.porosity_vs_report'].status, 'pass');
    assert.ok(Math.abs(r.json.facts.stl.porosity - r.json.facts.stl.reportMeshPorosity) < 2e-5);
  });
  check('S2-7 圆柱：体素分母=柱内体素中心计数（独立实现），STL 分母=π(L/2)²·L', () => {
    const r = tool(['--report', cyl.reportFile, '--json'], S2);
    assert.equal(r.json.exitCode, 0, r.stdout.slice(0, 300));
    assert.equal(r.json.facts.voxel.rule, '圆柱内体素中心计数');
    assert.equal(r.json.facts.voxel.insideCount, cyl.report.geometry.voxelInsideCount);
    assert.ok(Math.abs(cyl.report.geometry.voxelInsideCount / 64 ** 3 - Math.PI / 4) <= 0.02, '柱内占比应≈π/4');
    assert.equal(byId(r.json)['stl.porosity_vs_report'].status, 'pass');
    assert.ok(Math.abs(r.json.facts.stl.porosity - 0.6) <= 0.01);
  });
  check('S2-7b 圆柱分母独立实现的穷举验证：小网格逐格枚举 + 导出器原式（-π+(i+0.5)·2π/R 再 /π）对拍', () => {
    // 穷举：对每个格点显式算中心坐标并判定，不调用被测函数的任何内部结构
    const brute = (R) => {
      let count = 0;
      for (let k = 0; k < R; k++) for (let j = 0; j < R; j++) for (let i = 0; i < R; i++) {
        const px = -Math.PI + ((i + 0.5) / R) * 2 * Math.PI, py = -Math.PI + ((j + 0.5) / R) * 2 * Math.PI, pz = -Math.PI + ((k + 0.5) / R) * 2 * Math.PI;
        if (Math.max((px / Math.PI) ** 2 + (py / Math.PI) ** 2 - 1, Math.abs(pz / Math.PI) - 1) < 0) count++;
      }
      return count;
    };
    for (const R of [3, 4, 5, 7, 8, 12, 16, 31, 48, 64]) assert.equal(cylinderInsideCount(R), brute(R), `R=${R}`);
    assert.equal(cylinderInsideCount(64), 206592, 'R=64 锚值（与圆柱样件 voxelInsideCount 相同）');
    assert.equal(cylinderInsideCount(2), 8, 'R=2：中心 (±0.5,±0.5) 距原点 0.707<1 → 每层 4 个 × 2 层');
    assert.equal(cylinderInsideCount(4), 48, 'R=4：16 个中心里 4 个角 (±0.75,±0.75) 在圆外 → 每层 12 个 × 4 层');
  });
  check('S2-8 渐变：INP 不适用（非失败），仅 STL 交付', () => {
    const r = tool(['--report', grad.reportFile, '--json'], S2);
    assert.equal(r.json.exitCode, 0);
    assert.equal(byId(r.json)['inp.delivered'].status, 'not_applicable');
    assert.equal(r.json.facts.design.isoGrad, true);
    assert.equal(r.json.counts.fail, 0);
  });
  const legacyDir = path.join(work, 'legacy');
  copyTree(base.dir, legacyDir);
  const legacyReport = toLegacy(base.report);
  writeJson(path.join(legacyDir, 's.report.json'), legacyReport);
  check('S2-9 旧版 gyroid 报告：指标错标可见且判不合格（退出 3，附数值证据）', () => {
    expectFail(path.join(legacyDir, 's.report.json'), 3, 'report.mechanics_semantics', /等于 Rp0\.2 模型/, (j, b) => {
      assert.equal(b['report.format'].status, 'warn');
      assert.equal(j.counts.fail, 1, '旧版 gyroid 的唯一硬失败应是指标错标');
    });
  });
  const legacySwDir = path.join(work, 'legacy-sw');
  copyTree(sw.dir, legacySwDir);
  writeJson(path.join(legacySwDir, 's.report.json'), toLegacy(sw.report));
  check('S2-10 旧版非 Gyroid 报告：数值与自述公式一致 → 兼容提示（退出 0），不显示为已核实', () => {
    const r = tool(['--report', path.join(legacySwDir, 's.report.json'), '--json'], work);
    assert.equal(r.json.exitCode, 0);
    const b = byId(r.json);
    assert.equal(b['report.format'].status, 'warn');
    assert.equal(b['report.mechanics_semantics'].status, 'warn');
    assert.ok(/不会把旧文案当作已核实/.test(b['report.format'].reason));
  });
}

// ══ S3 · 故障注入 B：缺件 / 截断 / 摘要 / 非有限坐标 / 去面 / 绕向 / 尺寸 / 报告篡改 ══
{
  const src = path.join(work, 's2', 'base');
  check('B1 缺已声明文件（INP 被删）→ 定位缺件，退出 3', () => {
    expectFail(mutated(src, 'b1', (c) => unlinkSync(c.inp), false), 3, 'report.file_list', /s\.inp 无法访问/);
  });
  check('B2 截断 STL（清单同步）→ stl.format 判截断，退出 3', () => {
    expectFail(mutated(src, 'b2', (c) => { const b = readFileSync(c.stl); writeFileSync(c.stl, b.subarray(0, b.length - 137)); }), 3, 'stl.format', /截断/);
  });
  check('B3 摘要错误（改动 STL 一字节、清单未同步）→ file.stl.integrity，退出 3', () => {
    expectFail(mutated(src, 'b3', (c) => { const b = readFileSync(c.stl); b.writeUInt16LE(1, 84 + 100 * 50 + 48); writeFileSync(c.stl, b); }, false), 3, 'file.stl.integrity', /与报告清单不符/);
  });
  check('B4 非有限坐标（清单同步）→ stl.coordinates，退出 3', () => {
    expectFail(mutated(src, 'b4', (c) => rewriteStl(c.stl, (t, i) => { if (i === 100) t.writeFloatLE(NaN, 12); return t; })), 3, 'stl.coordinates', /NaN/);
  });
  check('B5 去掉一面（清单与三角数同步）→ stl.topology 开放边=3，退出 3', () => {
    expectFail(mutated(src, 'b5', (c) => { c.report.geometry.triCount = rewriteStl(c.stl, (t, i) => (i === 100 ? null : t)); }), 3, 'stl.topology', /开放边 3 /, (j, b) => {
      assert.equal(j.facts.stl.openEdges, 3);
      assert.equal(b['stl.counts'].status, 'pass', '三角数已同步时计数项应通过——说明是拓扑检查抓到的');
    });
  });
  check('B6 单个三角绕向翻转（清单同步）→ 定向错边，退出 3', () => {
    expectFail(mutated(src, 'b6', (c) => rewriteStl(c.stl, (t, i) => { if (i === 100) { const v1 = Buffer.from(t.subarray(24, 36)); t.copy(t, 24, 36, 48); v1.copy(t, 36); } return t; })), 3, 'stl.topology', /定向错边 [1-9]/);
  });
  check('B7 坐标整体放大 2 倍（清单同步）→ 尺寸错配 stl.size，退出 3', () => {
    expectFail(mutated(src, 'b7', (c) => scaleStl(2)(c.stl)), 3, 'stl.size', /尺寸错配/);
  });
  check('B8 报告总宽被改（4 mm，文件未动）→ STL 尺寸与 INP 位移同时抓到', () => {
    expectFail(mutated(src, 'b8', (c) => { c.report.design.specimenSizeMm = 4; c.report.design.cellSizeMm = 2; c.report.mechanics.inpElastic.specimenSizeMm = 4; }), 3, 'stl.size', /尺寸错配/, (j, b) => {
      assert.equal(b['inp.boundary'].status, 'fail');
      assert.equal(b['inp.nodes'].status, 'fail');
    });
  });
  check('B9 报告 meshPorosity 被改 → STL 与报告不是同一版几何', () => {
    expectFail(mutated(src, 'b9', (c) => {
      const g = c.report.geometry, pa = c.report.porosityAcceptance;
      g.meshPorosity = +(g.meshPorosity - 0.01).toFixed(6); g.meshPorosityDeviation = +Math.abs(g.meshPorosity - c.report.design.porosity).toFixed(6);
      pa.measured = g.meshPorosity; pa.deviation = Math.abs(pa.measured - pa.target); pa.pass = pa.deviation <= pa.tolerance;
    }), 3, 'stl.porosity_vs_report', /不是同一版几何/);
  });
  check('B10 清单路径越界（../ 与绝对路径）→ 安全拒绝', () => {
    const p1 = mutated(src, 'b10a', (c) => { c.report.files[0].path = '../s.stl'; }, false);
    expectFail(p1, 3, 'report.file_list', /路径分隔符/);
    const p2 = mutated(src, 'b10b', (c) => { c.report.files[0].path = path.join(src, 's.stl'); }, false);
    expectFail(p2, 3, 'report.file_list', /绝对路径/);
  });
  check('B11 重复角色（两个 STL）/ 前缀不符 → 清单不合格', () => {
    expectFail(mutated(src, 'b11a', (c) => { copyFileSync(c.stl, path.join(c.dir, 's.v2.stl')); c.report.files.push({ ...c.report.files[0], path: 's.v2.stl' }); }, false), 3, 'report.file_list', /应恰有 1 个 STL，实得 2/);
    expectFail(mutated(src, 'b11b', (c) => { copyFileSync(c.stl, path.join(c.dir, 'other.stl')); c.report.files[0].path = 'other.stl'; }), 3, 'report.file_list', /前缀“s”不一致/);
  });
  check('B12 ASCII STL → 超出支持范围（退出 4），不冒充不合格', () => {
    const f = mutated(src, 'b12', (c) => { writeFileSync(c.stl, 'solid s\n facet normal 0 0 1\n  outer loop\n   vertex 0 0 0\n   vertex 1 0 0\n   vertex 0 1 0\n  endloop\n endfacet\nendsolid s\n'); });
    const r = tool(['--report', f, '--json'], work);
    assert.equal(r.json.exitCode, 4);
    assert.equal(byId(r.json)['stl.format'].status, 'unsupported');
    assert.equal(r.json.verdict, 'unsupported');
  });
}

// ══ S4 · 故障注入 C：INP 连接 / 集合 / 材料 / 位移（清单摘要均同步） ══
{
  const src = path.join(work, 's2', 'base');
  const inp = (name, fn, id, re, extra) => expectFail(mutated(src, name, (c) => editInp(c.inp, fn)), 3, id, re, extra);
  check('C1 单元引用不存在的节点 → inp.elements', () => inp('c1', (l) => setElemNodes(l, (f) => { f[8] = '99999999'; }), 'inp.elements', /引用不存在 1/));
  check('C2 重复角点 → inp.elements', () => inp('c2', (l) => setElemNodes(l, (f) => { f[3] = f[1]; }), 'inp.elements', /重复角点 1/));
  check('C3 角点顺序错（n2↔n4 互换）→ inp.elements', () => inp('c3', (l) => setElemNodes(l, (f) => { [f[2], f[4]] = [f[4], f[2]]; }), 'inp.elements', /顺序\/棱长不符 1/));
  check('C4 NSET_TOP 漏点 → inp.nsets', () => inp('c4', (l) => { const i = lineAfter(l, '*NSET, NSET=NSET_TOP'); const f = l[i].split(', '); f.pop(); l[i] = f.join(', '); }, 'inp.nsets', /NSET_TOP：该面应有 \d+ 个节点，实得 \d+（漏 [1-9]/));
  check('C5 E 缩小 1000 倍 → inp.material（GPa 当 MPa 提示）', () => inp('c5', (l) => { const i = l.indexOf('110000, 0.34'); assert.ok(i >= 0); l[i] = '110, 0.34'; }, 'inp.material', /GPa 数值当 MPa/));
  check('C6 顶面位移变号 → inp.boundary（压缩方向错误）', () => inp('c6', (l) => { const i = l.indexOf('NSET_TOP, 3, 3, -0.100000'); assert.ok(i >= 0); l[i] = 'NSET_TOP, 3, 3, 0.100000'; }, 'inp.boundary', /压缩方向错误/));
  check('C7 顶面位移幅值错 → inp.boundary', () => inp('c7', (l) => { const i = l.indexOf('NSET_TOP, 3, 3, -0.100000'); l[i] = 'NSET_TOP, 3, 3, -0.200000'; }, 'inp.boundary', /应为 -0\.200000|U3=-0\.2/));
  check('C8 载荷引用不存在的集合 → inp.boundary', () => inp('c8', (l) => { const i = l.indexOf('NSET_TOP, 3, 3, -0.100000'); l[i] = 'NSET_TOOP, 3, 3, -0.100000'; }, 'inp.boundary', /不存在的集合 NSET_TOOP/));
  check('C9 节点坐标放大 10 倍 → inp.nodes（离格/越界）', () => inp('c9', (l) => {
    const a = lineAfter(l, '*NODE'), b = l.findIndex((x) => x.startsWith('*ELEMENT'));
    for (let i = a; i < b; i++) { const f = l[i].split(', ').map(Number); l[i] = `${f[0]}, ${f[1] * 10}, ${f[2] * 10}, ${f[3] * 10}`; }
  }, 'inp.nodes', /离格|越界/));
  check('C10 删 *STATIC → inp.format', () => inp('c10', (l) => { const i = l.indexOf('*STATIC'); l.splice(i, 1); }, 'inp.format', /STEP 后应为 \*STATIC/));
  check('C11 FIELD 输出删 RF → inp.step', () => inp('c11', (l) => { const i = l.indexOf('U, RF'); l[i] = 'U'; }, 'inp.step', /缺 U\/RF/));
  check('C12 加入 *EQUATION 而报告称未施加 → 结构判不合格 + 声明矛盾判失败', () => {
    inp('c12', (l) => { const i = l.indexOf('*STEP'); l.splice(i, 0, '*EQUATION', '1, 1, NSET_PBC_X0, 1, NSET_PBC_X1, 1, 1.0'); }, 'inp.periodic_claim', /声明与文件不符/, (j, b) => {
      assert.equal(b['inp.format'].status, 'fail');
    });
  });
  check('C13 INP 截断至 60%（清单同步）→ 判不合格（非“不支持”），退出 3', () => {
    expectFail(mutated(src, 'c13', (c) => { const t = readFileSync(c.inp, 'utf8'); writeFileSync(c.inp, t.slice(0, Math.floor(t.length * 0.6)), 'utf8'); }), 3, 'inp.format', /截断|缺 |不完整|结构异常/, (j, b) => {
      assert.equal(b['inp.format'].status, 'fail', '本项目模板被截断应判不合格');
    });
  });
  check('C14 报告单元数被改 → inp.counts', () => {
    expectFail(mutated(src, 'c14', (c) => { c.report.files[1].elemCount += 1; }), 3, 'inp.counts', /与报告 files 清单不符/);
  });
  check('C15 单元记录少一个字段（清单单元数同步）→ inp.format（坏记录不得被静默丢弃）', () => {
    expectFail(mutated(src, 'c15', (c) => { editInp(c.inp, (l) => setElemNodes(l, (f) => { f.pop(); })); c.report.files[1].elemCount -= 1; }), 3, 'inp.format', /字段数不是 9/);
  });
}

// ══ S5 · D 容差路径 + F 路径/只读/互斥/复跑 ══
{
  const src = path.join(work, 's2', 'base');
  const D = path.join(work, 's5');
  mkdirSync(D);
  check('D1 默认容差超参考线：仍交付 + 提示；工具 tolerance_gate 与 porosity_vs_target 均 warn，退出 0', () => {
    const file = path.join(D, 'loose.json');
    writeJson(file, { type: 'gyroid', porosity: 0.65, resolution: 48, periods: 4, material: 'tc4', out: 'loose' });
    const r = scenario(file, D);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json.porosityAcceptance.enforced, false);
    assert.equal(r.json.porosityAcceptance.pass, false);
    assert.equal(r.json.porosityAcceptance.policy.mode, 'default_reference_line');
    assert.ok(r.json.warnings.length > 0);
    const t = tool(['--report', path.join(D, 'loose.report.json'), '--json'], D);
    assert.equal(t.json.exitCode, 0);
    assert.equal(byId(t.json)['report.tolerance_gate'].status, 'warn');
    assert.equal(byId(t.json)['stl.porosity_vs_target'].status, 'warn');
  });
  check('D2 显式 1pp 超差：硬拒绝（退出 3，不写任何产物）', () => {
    const file = path.join(D, 'strict.json');
    writeJson(file, { type: 'gyroid', porosity: 0.65, resolution: 48, periods: 4, material: 'tc4', tolerance: 0.01, out: 'strict' });
    const r = scenario(file, D);
    assert.equal(r.status, 3);
    assert.equal(r.json.stage, 'porosity_deviation');
    assert.equal(r.json.porosityAcceptance.enforced, true);
    assert.equal(r.json.porosityAcceptance.pass, false);
    assert.deepEqual(r.json.files, []);
    assert.ok(!readdirSync(D).some((n) => /^strict\.(stl|inp|report\.)/.test(n)), '不得留下半套产物');
  });
  check('D3 非法 tolerance：参数层拒绝（退出 3，stage=parameter）', () => {
    for (const [i, tolerance] of ['bad', 0, 0.201].entries()) {
      const file = path.join(D, `bad${i}.json`);
      writeJson(file, { type: 'gyroid', porosity: 0.6, resolution: 48, periods: 2, material: 'tc4', tolerance, out: `bad${i}` });
      const r = scenario(file, D);
      assert.equal(r.status, 3);
      assert.equal(r.json.stage, 'parameter');
      assert.ok(r.json.paramErrors.some((e) => e.includes('tolerance')));
    }
  });
  check('D4 verify 请求严于 3pp：实际门 3pp 通过，用户要求未满足单列', () => {
    const file = path.join(D, 'tight.json');
    writeJson(file, { type: 'diamond', porosity: 0.65, resolution: 48, periods: 2, material: 'tc4', tolerance: 1e-8, out: path.join(D, 'tight.stl') });
    const r = run(CLI, ['verify', '--design', file, '--json'], D);
    assert.equal(r.status, 0, r.stderr);
    const pv = r.json.attempts.at(-1).checks.porosity_deviation;
    assert.equal(pv.effectiveTolerance, 0.03);
    assert.equal(pv.requestedTolerance, 1e-8);
    assert.equal(pv.withinRequestedTolerance, false);
    assert.equal(pv.pass, true);
  });
  const F = path.join(work, '中文 目录 空格', '样件 A');
  copyTree(src, F);
  const fReport = path.join(F, 's.report.json');
  check('F1 中文与空格路径：正常验收', () => {
    const r = tool(['--report', fReport, '--json'], work);
    assert.equal(r.json?.exitCode, 0, r.stderr);
  });
  check('F2 只读输入：结果不变，输入目录内容与摘要不变（工具不写任何东西）', () => {
    const snap = () => Object.fromEntries(readdirSync(F).sort().map((n) => [n, sha16(readFileSync(path.join(F, n)))]));
    const before = snap();
    for (const n of readdirSync(F)) chmodSync(path.join(F, n), 0o444);
    let r;
    try { r = tool(['--report', fReport, '--json'], work); } finally { for (const n of readdirSync(F)) chmodSync(path.join(F, n), 0o666); }
    assert.equal(r.json.exitCode, 0);
    assert.deepEqual(snap(), before, '输入目录被改动');
  });
  check('F3 两入口互斥 / 缺参 / 未知参数 / 入口不存在或不是文件 → 退出 2，stdout 无 JSON', () => {
    const cases = [
      ['--report', fReport, '--zip', fReport], [], ['--report'], ['--bogus', 'x'], ['--report', path.join(F, 'nope.report.json')], ['--report', F], ['--report', fReport, '--report', fReport],
    ];
    for (const args of cases) {
      const r = tool(args, work);
      assert.equal(r.status, 2, `${args.join(' ')} 应退出 2（实得 ${r.status}）`);
      assert.equal(r.json, null, '调用错误不得在 stdout 输出对象');
      assert.ok(/用法:|退出码/.test(r.stderr), '须给出用法');
    }
    const h = tool(['--help'], work);
    assert.equal(h.status, 0);
    assert.ok(/--report/.test(h.stdout) && /--zip/.test(h.stdout));
  });
  check('F4 连续运行两遍：除耗时外输出一致（文本与 JSON）', () => {
    const a = tool(['--report', fReport, '--json'], work), b = tool(['--report', fReport, '--json'], work);
    const strip = (j) => { const { elapsedMs, ...rest } = j; void elapsedMs; return JSON.stringify(rest); };
    assert.equal(strip(a.json), strip(b.json));
    const ta = tool(['--report', fReport], work).stdout.replace(/耗时 [\d.]+ s/, '耗时 X s');
    const tb = tool(['--report', fReport], work).stdout.replace(/耗时 [\d.]+ s/, '耗时 X s');
    assert.equal(ta, tb);
  });
  check('F5 读取预算：上限常量对 G60 规模（727,776 三角 / 532,936 节点 / 344,064 单元 / 56 MB INP）留有 ≥10× 余量', () => {
    assert.ok(STL_LIMITS.maxTriangles >= 10 * 727776 && STL_LIMITS.maxBytes >= 10 * 36388884, JSON.stringify(STL_LIMITS));
    assert.ok(INP_LIMITS.maxNodes >= 10 * 532936 && INP_LIMITS.maxElements >= 10 * 344064 && INP_LIMITS.maxBytes >= 10 * 56026035, JSON.stringify(INP_LIMITS));
  });
}

// ══ S6 · 故障注入 E：Web 交付包（tpms-delivery/1.0；测试侧用与平台 buildStoredZip 同构的夹具合成）══
// 真实浏览器下载的包由 delivery_zip_e2e.mjs 覆盖；这里只验证读取器与判定逻辑，不代表浏览器通过。
{
  const S6 = path.join(work, 's6-交付包 验收');
  mkdirSync(S6);
  /** 把中央目录截到 cut 字节并改写结束记录使其自洽（注入“目录截断但记录相符”） */
  const truncateDirectory = (zip, cut) => { const cdOff = zip.readUInt32LE(zip.length - 6); const e = Buffer.from(zip.subarray(zip.length - 22)); e.writeUInt32LE(cut, 12); return Buffer.concat([zip.subarray(0, cdOff + cut), e]); };
  // 平台刚度律（gibson-ashby.ts）源码侧读取：钉死工具镜像常数，并独立算出清单应声称的 E*/Es
  const gaSrc = readFileSync(path.join(ROOT, 'tpms/tpms-platform/src/physics/gibson-ashby.ts'), 'utf8');
  const blockOf = (name) => new RegExp(`const ${name}[^=]*=[\\s\\S]*?\\n\\}`).exec(gaSrc)?.[0];
  function srcLaw(type) {
    const c1 = blockOf('C1_MAP'), exp = blockOf('GA_EXPONENT_MAP'), map = blockOf('NOMINAL_TO_MEASURED');
    assert.ok(c1 && exp && map, 'gibson-ashby.ts 结构变化：找不到 C1_MAP / GA_EXPONENT_MAP / NOMINAL_TO_MEASURED');
    const C1 = Number(new RegExp(`\\b${type}:\\s*([\\d.]+)`).exec(c1)?.[1]);
    assert.ok(Number.isFinite(C1), `C1_MAP 无 ${type}`);
    const e = new RegExp(`\\b${type}:\\s*([\\d.]+)`).exec(exp);
    const m = new RegExp(`\\b${type}:\\s*\\{\\s*k:\\s*([\\d.]+),\\s*g:\\s*([\\d.]+)`).exec(map);
    return e && m ? { C1, n: Number(e[1]), map: [Number(m[1]), Number(m[2])] } : { C1, n: 2 };
  }
  const lawE = (type, porosity) => { const L = srcLaw(type); const rho = 1 - porosity; return L.map ? L.C1 * Math.pow(L.map[0] * Math.pow(rho, L.map[1]), L.n) : L.C1 * rho * rho; };
  const stlOf = (sample) => readFileSync(path.join(work, 's2', sample, 's.stl'));
  /** 由 CLI 小样 STL 合成交付包三件（design.json / STL / manifest.json），字段结构同真实浏览器包。
   *  envelope = 孔隙率分母（立方体默认 L³；圆柱传 πL³/4；外部容器传原文件体积），container = 清单 container 段（仅外部容器包有） */
  function packageParts({ type = 'gyroid', pct = 60, periods = 2, stl = stlOf('base'), state = {}, size = {}, prov = {}, metrics, designPatch = {}, envelope = null, container = null }) {
    const a = analyzeStl(stl);
    const porosity = 1 - Math.abs(a.signedVolume) / (envelope ?? periods ** 3);
    const stlName = `tpms-${type}-p${pct}-solid_network.stl`;
    const design = { format: 'tpms-design/1.0', platform: 'TPMS Explorer v1.5.0', savedAt: '2026-12-20T00:00:00.000Z', state: {
      type, model: 'surface', structureMode: 'solid_network', containerShape: 'cube', porosity: pct, cellSize: periods, material: 'tc4', endplateMm: 0,
      isoGrad: { enabled: false }, hybrid: { enabled: false }, manifold: { kind: 'identity' }, stress: { preset: 'none' }, hierarchical: { enabled: false }, customFormula: '', ...state }, ...designPatch };
    const designBuf = Buffer.from(JSON.stringify(design, null, 2));
    const manifest = {
      format: 'tpms-delivery/1.0', platform: 'TPMS Explorer v1.5.0', savedAt: '2026-12-20T00:00:00.000Z',
      sizeContract: { totalWidthMm: periods, periods, cellSizeMm: 1, convention: 'UI「1 周期=1mm」', ...size },
      ...(container ? { container } : {}),
      meshAudit: { openEdges: 0, nonManifoldEdges: 0, degenTris: 0, note: '交付门=与 CLI 同口径，任一非零不交付（此包已通过）' },
      modelProvenance: { type, structureMode: 'solid_network', containerShape: 'cube', material: 'tc4', resolution: 48, isoUsed: 0, exactSolver: true,
        meshHash: `abc123-${a.vertexCount}`, porosityMesh: porosity, metrics: metrics === undefined ? { svRatio: 1, gibsonAshbyE: lawE(type, porosity), C1: srcLaw(type).C1, permeability_mm2: 0 } : metrics, note: '', ...prov },
      importHint: '', files: [
        { name: 'design.json', bytes: designBuf.length, sha256_16: sha16(designBuf) },
        { name: stlName, bytes: stl.length, sha256_16: sha16(stl) }],
    };
    return { design: designBuf, stl, stlName, manifest, porosity };
  }
  const membersOf = (p, manifest = p.manifest) => [{ name: 'design.json', data: p.design }, { name: p.stlName, data: p.stl }, { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) }];
  const save = (name, buf) => { const file = path.join(S6, `${name}.zip`); writeFileSync(file, buf); return file; };
  const zipTool = (file, extra = []) => tool(['--zip', file, ...extra], work);
  /** 断言：退出码 + 各 [检查 ID, 状态, 原因正则] */
  function expectZip(file, exitCode, want) {
    const r = zipTool(file, ['--json']);
    const briefJson = r.json ? `${r.json.verdict}：${r.json.checks.map((c) => `${c.id}=${c.status}`).join(',')}；${r.json.checks.filter((c) => c.status !== 'pass').map((c) => c.reason ?? c.measured).join(' | ').slice(0, 500)}` : r.stdout.slice(0, 300) + r.stderr.slice(0, 300);
    assert.equal(r.json?.exitCode, exitCode, `${path.basename(file)}：exitCode 应为 ${exitCode}（实得 ${briefJson}）`);
    assert.equal(r.status, exitCode, '进程退出码须与 JSON exitCode 一致');
    const ids = byId(r.json);
    for (const [id, status, reasonRe] of want) {
      const c = ids[id];
      assert.ok(c, `缺检查项 ${id}（实有：${r.json.checks.map((x) => x.id).join(',')}）`);
      assert.equal(c.status, status, `${id} 应为 ${status}（实得 ${c.status}：${c.reason ?? c.measured}）`);
      const text = `${c.reason ?? ''} ${c.measured ?? ''}`;
      if (reasonRe) assert.ok(reasonRe.test(text), `${id} 原因应匹配 ${reasonRe}（实得：${text}）`);
      if (status === 'fail') assert.ok(c.next, `${id} 须给出下一步`);
    }
    return r.json;
  }
  const base = packageParts({});
  const good = save('真包 标准立方体', buildStoredZip(membersOf(base)));

  check('E0 镜像常数与平台源码逐项一致：材料表 / FEA 强度族 / 幂律 C1·指数·密度映射 / gyroid Rp0.2；测试侧 CRC32 为标准值', () => {
    for (const t of ['gyroid', 'diamond']) assert.deepEqual({ C1: E_LAW_FEA[t].C1, n: E_LAW_FEA[t].n, map: [...E_LAW_FEA[t].map] }, srcLaw(t), t);
    assert.deepEqual([...DENSITY_MAP_FAMILIES], [...(blockOf('NOMINAL_TO_MEASURED') ?? '').matchAll(/^\s*([a-z]+):\s*\{\s*k:/gm)].map((m) => m[1]));
    const fea = blockOf('FEA_STRENGTH') ?? '';
    const rp = /gyroid:\s*\{\s*rp02:\s*\[([0-9.]+),\s*([0-9.]+)\]/.exec(fea);
    assert.ok(rp, 'gibson-ashby.ts 的 FEA_STRENGTH 结构变化');
    assert.deepEqual([...GYROID_STRENGTH.rp02], [Number(rp[1]), Number(rp[2])]);
    assert.deepEqual([...FEA_STRENGTH_FAMILIES], [...fea.matchAll(/^\s*([a-z]+):\s*\{\s*rp02:/gm)].map((m) => m[1]));
    // 材料表：模量与屈服强度在 gibson-ashby.ts，泊松比在 tpms.mjs
    const numIn = (block, key) => { const m = new RegExp(`\\b${key}:\\s*([0-9.]+)`).exec(block ?? ''); assert.ok(m, `源码缺 ${key}`); return Number(m[1]); };
    const pois = /POISSON_BY_MATERIAL\s*=\s*\{([^}]*)\}/.exec(readFileSync(path.join(ROOT, 'tpms/agent/tpms.mjs'), 'utf8'))?.[1];
    assert.ok(pois, 'tpms.mjs 缺 POISSON_BY_MATERIAL');
    for (const [key, m] of Object.entries(MATERIALS)) assert.deepEqual([m.modulusGPa, m.yieldMPa, m.poisson], [numIn(blockOf('BASE_MODULUS'), key), numIn(blockOf('BASE_YIELD_STRENGTH'), key), numIn(pois, key)], key);
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  });
  check('E1 真 ZIP（合成标准立方体包）：退出 0，17 项全部 pass，输入摘要可追溯', () => {
    const j = expectZip(good, 0, [['zip.structure', 'pass'], ['zip.crc', 'pass'], ['zip.manifest', 'pass'], ['zip.design_vs_manifest', 'pass'], ['stl.size', 'pass'], ['stl.porosity_disclosure', 'pass'], ['zip.metrics_claim', 'pass']]);
    assert.equal(j.checks.length, 17);
    assert.ok(j.checks.every((c) => c.status === 'pass'), JSON.stringify(j.checks.filter((c) => c.status !== 'pass').map((c) => [c.id, c.status])));
    assert.ok(Math.abs(j.facts.metricsClaim.devPp) < 1e-6, `清单指标隐含孔隙率应与 STL 实测一致（差 ${j.facts.metricsClaim.devPp} pp）`);
    assert.equal(j.input.kind, 'zip');
    assert.equal(j.input.sha256_16, sha16(readFileSync(good)));
  });
  check('E2 目录截断：尾部丢失（无结束记录）/ 中央目录中途截断（结束记录自洽）/ 包前多出未声明字节 → zip.structure fail，退出 3', () => {
    const zip = buildStoredZip(membersOf(base));
    expectZip(save('截断 尾部', zip.subarray(0, zip.length - 30)), 3, [['zip.structure', 'fail', /截断/], ['zip.content', 'unsupported']]);
    expectZip(save('截断 目录', truncateDirectory(zip, 58 + 10)), 3, [['zip.structure', 'fail', /中央目录在条目中途截断/]]);
    // 前缀 4 字节：① 结束记录未改 → 目录偏移失配；② 各偏移已同步 +4（结构自洽）→ 只能靠“数据区须自 0 起连续排布”抓出
    const junk = Buffer.from('junk');
    expectZip(save('前缀垃圾', Buffer.concat([junk, zip])), 3, [['zip.structure', 'fail', /未紧接结束记录/]]);
    expectZip(save('前缀自洽', buildStoredZip(membersOf(base), { prefix: junk, adjustOffsets: true })), 3, [['zip.structure', 'fail', /偏移 4 ≠ 期望 0/]]);
  });
  check('E3 CRC 错：改 1 字节并同步清单字节数与摘要 → zip.manifest 仍 pass，zip.crc fail，退出 3', () => {
    const stl = Buffer.from(base.stl);
    stl[10] ^= 0x01; // 头部保留字节：几何不变，只有 CRC 与清单摘要受影响
    const manifest = JSON.parse(JSON.stringify(base.manifest));
    manifest.files[1] = { name: base.stlName, bytes: stl.length, sha256_16: sha16(stl) };
    const zip = buildStoredZip([{ name: 'design.json', data: base.design }, { name: base.stlName, data: stl, crc: crc32(base.stl) }, { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) }]);
    expectZip(save('CRC 错', zip), 3, [['zip.crc', 'fail', /实算/], ['zip.manifest', 'pass'], ['stl.topology', 'pass']]);
  });
  check('E4 重复条目：同名 design.json 出现两次 → zip.structure fail，退出 3', () => {
    expectZip(save('重复条目', buildStoredZip([{ name: 'design.json', data: base.design }, { name: 'design.json', data: base.design }, { name: base.stlName, data: base.stl }, { name: 'manifest.json', data: membersOf(base)[2].data }])),
      3, [['zip.structure', 'fail', /重复条目“design.json”/]]);
  });
  check('E5 设计换版：换入另一版 design.json（CRC 有效、清单摘要已更新）→ zip.crc/zip.manifest pass，zip.design_vs_manifest fail，退出 3', () => {
    const other = packageParts({ periods: 3, state: { cellSize: 3 } });
    const manifest = JSON.parse(JSON.stringify(base.manifest));
    manifest.files[0] = { name: 'design.json', bytes: other.design.length, sha256_16: sha16(other.design) };
    const zip = buildStoredZip([{ name: 'design.json', data: other.design }, { name: base.stlName, data: base.stl }, { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) }]);
    expectZip(save('设计换版', zip), 3, [['zip.crc', 'pass'], ['zip.manifest', 'pass'], ['zip.design_vs_manifest', 'fail', /周期数：清单 2 ≠ 设计 3/]]);
  });
  check('E6 外部容器（旧格式：清单总宽为空且无 container 段）→ 不按周期推断；zip.scope/stl.size/zip.metrics_claim 均 unsupported，退出 4', () => {
    const p = packageParts({ state: { containerShape: 'mesh' }, size: { totalWidthMm: null, cellSizeMm: null, convention: '外部 STL 容器口径' }, prov: { containerShape: 'mesh' } });
    const j = expectZip(save('外部容器', buildStoredZip(membersOf(p))), 4, [['zip.design_vs_manifest', 'pass'], ['zip.scope', 'unsupported', /外部 STL 容器/], ['stl.size', 'unsupported', /总宽不可核对/], ['stl.porosity_disclosure', 'unsupported'], ['zip.metrics_claim', 'unsupported']]);
    assert.equal(j.facts.design.sizeMm, null);
    assert.equal(j.counts.fail, 0);
    // 有 container 段但字段不全（缺体积）同样不猜：仍是退出 4，且提示缺哪些字段
    const partial = packageParts({ state: { containerShape: 'mesh' }, size: { totalWidthMm: null, cellSizeMm: null, convention: '外部 STL 容器口径' }, prov: { containerShape: 'mesh' },
      container: { source: 'external-stl', file: 'box2.stl', fingerprint: '0123456789abcdef', extentsMm: [2, 2, 2] } });
    expectZip(save('外部容器 段不全', buildStoredZip(membersOf(partial))), 4, [['zip.scope', 'unsupported', /container 段字段不全或非法/], ['stl.size', 'unsupported']]);
  });
  const CYL_L = 2, CYL_ENV = (Math.PI * CYL_L ** 3) / 4; // 圆柱小样：直径 = 高度 = 清单总宽 2 mm（CLI R64 gyroid 60% k2）
  check('E6b 圆柱容器交付包：按圆柱口径验收（直径 × 2 与高度 = 总宽、截面圆、包络 πL³/4），退出 0；清单未记录 porosityMesh 时该项 not_applicable', () => {
    const p = packageParts({ stl: stlOf('cyl'), envelope: CYL_ENV, state: { containerShape: 'cylinder' }, prov: { containerShape: 'cylinder', resolution: 64 } });
    const j = expectZip(save('圆柱包', buildStoredZip(membersOf(p))), 0, [['zip.scope', 'pass', /圆柱容器/], ['stl.size', 'pass'], ['stl.cross_section', 'pass'], ['stl.porosity_manifest', 'pass'], ['zip.metrics_claim', 'pass']]);
    assert.equal(j.checks.length, 19, `圆柱包检查项数：${j.checks.map((c) => c.id).join(',')}`);
    assert.ok(j.checks.every((c) => c.status === 'pass'), JSON.stringify(j.checks.filter((c) => c.status !== 'pass').map((c) => [c.id, c.status])));
    assert.match(byId(j)['stl.size'].title, /圆柱直径 × 2 与高度均为清单总宽 2 mm/, '尺寸项须按圆柱口径命名');
    assert.match(byId(j)['stl.porosity_manifest'].title, /分母 πL³\/4 = /, '孔隙率一致性项须写明分母口径');
    const cyl = j.facts.cylinder;
    assert.ok(Math.abs(cyl.envelopeMm3 - CYL_ENV) <= 1e-12 && cyl.diameterMm === CYL_L && cyl.heightMm === CYL_L, JSON.stringify(cyl));
    assert.match(j.facts.porosity.envelope, /^πL³\/4 = 6\.283（L = 2\.000000 mm）/, `孔隙率分母口径须写明 πL³/4：${j.facts.porosity.envelope}`);
    assert.ok(Math.abs(cyl.maxRadialMm - CYL_L / 2) <= (3 * CYL_L) / 64, `径向最大距离 ${cyl.maxRadialMm} 应 ≈ 半径`);
    const noPm = expectZip(save('圆柱包 无 porosityMesh', buildStoredZip(membersOf(packageParts({ stl: stlOf('cyl'), envelope: CYL_ENV, state: { containerShape: 'cylinder' }, prov: { containerShape: 'cylinder', resolution: 64, porosityMesh: undefined } })))),
      0, [['stl.porosity_manifest', 'not_applicable'], ['stl.cross_section', 'pass']]);
    assert.equal(noPm.counts.fail, 0);
  });
  check('E6c 圆柱包的清单孔隙率与 E*/Es 误按立方体分母 L³（平台分母口径写错）→ stl.porosity_manifest 与 zip.metrics_claim fail，几何各项仍 pass，退出 3', () => {
    const p = packageParts({ stl: stlOf('cyl'), state: { containerShape: 'cylinder' }, prov: { containerShape: 'cylinder', resolution: 64 } }); // 默认分母 = 周期数³ = L³
    const j = expectZip(save('圆柱包 立方体分母', buildStoredZip(membersOf(p))), 3, [['stl.size', 'pass'], ['stl.cross_section', 'pass'], ['stl.porosity_manifest', 'fail', /分母口径或几何不一致/], ['zip.metrics_claim', 'fail', /隐含孔隙率与这份 STL 相差/]]);
    assert.deepEqual(j.checks.filter((c) => c.status === 'fail').map((c) => c.id), ['stl.porosity_manifest', 'zip.metrics_claim']);
  });
  check('E6d 立方体几何标成圆柱容器 → stl.cross_section fail（截面不是该直径的圆），stl.size 仍 pass（三轴跨度相同，仅凭跨度抓不出），退出 3', () => {
    // 指标与清单孔隙率不在本案核对范围（置空），只看几何
    const p = packageParts({ state: { containerShape: 'cylinder' }, prov: { containerShape: 'cylinder', resolution: 48, porosityMesh: undefined }, metrics: null });
    const j = expectZip(save('圆柱包 实为立方体', buildStoredZip(membersOf(p))), 3, [['stl.size', 'pass'], ['stl.cross_section', 'fail', /截面不是该直径的圆/]]);
    assert.deepEqual(j.checks.filter((c) => c.status === 'fail').map((c) => c.id), ['stl.cross_section']);
  });
  check('E7 目录穿越与绝对路径成员名 → zip.structure fail，退出 3', () => {
    expectZip(save('目录穿越', buildStoredZip([...membersOf(base), { name: '../evil.txt', data: Buffer.from('x') }, { name: '/etc/passwd', data: Buffer.from('x') }])),
      3, [['zip.structure', 'fail', /\.\.\/evil\.txt.*被拒绝/], ['zip.structure', 'fail', /\/etc\/passwd.*被拒绝/]]);
  });
  check('E8 压缩存储（method 8）：格式合法但超出实现 → 退出 4，无 fail', () => {
    const m = membersOf(base);
    const j = expectZip(save('压缩存储', buildStoredZip([{ ...m[0], method: 8 }, m[1], m[2]])), 4, [['zip.compression', 'unsupported', /压缩方式 8/], ['zip.crc', 'unsupported'], ['zip.content', 'unsupported']]);
    assert.equal(j.counts.fail, 0);
  });
  check('E9 非 ZIP → 退出 4；缺 manifest.json / 缺 design.json → 退出 3', () => {
    const notZip = path.join(S6, '不是包.zip');
    writeFileSync(notZip, '这不是 ZIP 文件，只是文本');
    expectZip(notZip, 4, [['zip.structure', 'unsupported'], ['zip.content', 'unsupported']]);
    const m = membersOf(base);
    expectZip(save('缺清单', buildStoredZip(m.slice(0, 2))), 3, [['zip.manifest', 'fail', /无 manifest\.json/]]);
    // 缺设计而清单在位：不得内部异常；尺寸/孔隙率因核对基准缺失而 unsupported
    expectZip(save('缺设计', buildStoredZip([m[1], m[2]])), 3, [['zip.design', 'fail', /无 design\.json/], ['zip.manifest', 'fail', /design\.json 在包内缺失/], ['stl.size', 'unsupported', /设计文件缺失/], ['stl.porosity_disclosure', 'unsupported']]);
  });
  check('E10 清单未声明的成员 / 清单声明但包内缺失 → zip.manifest fail，退出 3', () => {
    expectZip(save('未声明成员', buildStoredZip([...membersOf(base), { name: 'notes.txt', data: Buffer.from('x') }])), 3, [['zip.manifest', 'fail', /未声明的成员 notes\.txt/]]);
    const manifest = JSON.parse(JSON.stringify(base.manifest));
    manifest.files.push({ name: 'extra.txt', bytes: 1, sha256_16: '0'.repeat(16) });
    expectZip(save('声明缺失', buildStoredZip(membersOf(base, manifest))), 3, [['zip.manifest', 'fail', /extra\.txt 在包内缺失/]]);
  });
  check('E11 清单物理指标与几何不符（按 98% 孔隙率算出的 E*/Es）→ zip.metrics_claim fail，几何 stl.size/stl.topology 仍 pass，退出 3', () => {
    const p = packageParts({ metrics: { gibsonAshbyE: lawE('gyroid', 0.98), C1: 0.9914 } });
    expectZip(save('指标不符', buildStoredZip(membersOf(p))), 3, [['zip.metrics_claim', 'fail', /隐含孔隙率/], ['stl.size', 'pass'], ['stl.topology', 'pass']]);
  });
  check('E11b 非 FEA 标定族（iwp，C1·ρ̄²）按清单自身 C1 自洽通过；gyroid 清单 C1 与镜像不一致 → unsupported；清单无指标 → not_applicable', () => {
    const iwp = packageParts({ type: 'iwp', stl: stlOf('iwp') });
    const j = expectZip(save('iwp 真包', buildStoredZip(membersOf(iwp))), 0, [['zip.metrics_claim', 'pass']]);
    assert.match(j.facts.metricsClaim.law, /C1=0\.44/);
    const drift = packageParts({ metrics: { gibsonAshbyE: base.manifest.modelProvenance.metrics.gibsonAshbyE, C1: 0.95 } });
    expectZip(save('C1 漂移', buildStoredZip(membersOf(drift))), 4, [['zip.metrics_claim', 'unsupported', /标定常数/]]);
    expectZip(save('无指标', buildStoredZip(membersOf(packageParts({ metrics: null })))), 0, [['zip.metrics_claim', 'not_applicable']]);
  });
  // 外部 STL 容器 = 2 mm 立方盒（与第三轮真实样件同构：容器原文件不随包，清单 container 段记录外形 / 体积 / 指纹；wc 域全宽 = 最长轴 ÷ 0.95）
  const CONT = Object.freeze({ source: 'external-stl', file: 'box2.stl', fingerprint: '0123456789abcdef', extentsMm: [2, 2, 2], centerMm: [0, 0, 0], volumeMm3: 8,
    mmPerPhys: (2 / 0.95) / 2, mmPerWc: (2 / 0.95) / (2 * Math.PI), note: '外部 STL 容器口径：原文件不在交付包内，导入后需重新上传同一容器文件' });
  const CONT_SIZE = Object.freeze({ totalWidthMm: null, periods: 2, cellSizeMm: (2 / 0.95) / 2, domainWidthMm: 2 / 0.95, mmPerWc: CONT.mmPerWc, convention: '外部 STL 容器口径：几何按容器原文件毫米尺度换算（mm/wc = domain.scale/π）' });
  const CONT_NOT_CAPTURED = 'customContainerStl：自定义容器 STL 原文件不在设计文件内——导入后需重新上传容器';
  const contPkg = (over = {}) => {
    const { stl = stlOf('base'), container = CONT, size = CONT_SIZE, prov = {}, designPatch = {}, ...rest } = over;
    return packageParts({ stl, envelope: container.volumeMm3, container, size, state: { containerShape: 'mesh' }, prov: { containerShape: 'mesh', ...prov },
      designPatch: { notCaptured: [CONT_NOT_CAPTURED], ...designPatch }, ...rest });
  };
  const failsOf = (j) => j.checks.filter((c) => c.status === 'fail').map((c) => c.id);
  /** 整体缩放 STL 字节（几何 × s；三角数与拓扑不变） */
  const scaleBuf = (buf, s) => { const out = Buffer.from(buf); const n = out.readUInt32LE(80); for (let i = 0; i < n; i++) for (let v = 0; v < 3; v++) for (let c = 0; c < 3; c++) { const o = 84 + i * 50 + 12 + v * 12 + c * 4; out.writeFloatLE(out.readFloatLE(o) * s, o); } return out; };
  check('E11c 外部 STL 容器包（清单带 container 段）：按原文件外形与体积验收（跨度 ≤ 外形 + 2 体素 / 孔隙率分母 = 容器体积 / 追溯字段自洽），退出 0', () => {
    const p = contPkg();
    const j = expectZip(save('外部容器包', buildStoredZip(membersOf(p))), 0, [['zip.scope', 'pass', /外部 STL 容器/], ['zip.design_vs_manifest', 'pass', /外部容器不记总宽/], ['zip.container_trace', 'pass', /box2\.stl/],
      ['stl.size', 'pass'], ['stl.porosity_disclosure', 'pass'], ['stl.porosity_manifest', 'pass'], ['zip.metrics_claim', 'pass']]);
    assert.equal(j.checks.length, 19, `容器包检查项数：${j.checks.map((c) => c.id).join(',')}`);
    assert.ok(j.checks.every((c) => c.status === 'pass'), JSON.stringify(j.checks.filter((c) => c.status !== 'pass').map((c) => [c.id, c.status])));
    assert.match(byId(j)['stl.size'].title, new RegExp(`vs 容器原文件外形 2\\.0000 / 2\\.0000 / 2\\.0000 mm（外凸 ≤ ${(2 * (2 / 0.95) / 48).toFixed(4)} mm（2 体素）`), '尺寸项须按容器外形 + 2 体素命名');
    assert.match(byId(j)['stl.porosity_disclosure'].source, /分母 容器体积 8\.000/, '孔隙率分母须为容器体积');
    assert.equal(j.facts.design.sizeMm, null, '外部容器包不按周期推断总宽');
    assert.equal(j.facts.container.volumeMm3, 8, JSON.stringify(j.facts.container));
    assert.match(j.facts.porosity.envelope, /^容器体积 8\.000（清单 container\.volumeMm3/, `孔隙率分母须为容器体积：${j.facts.porosity.envelope}`);
    assert.ok(Math.abs(j.facts.container.domainWidthMm - 2 / 0.95) <= 1e-12 && Math.abs(j.facts.container.mmPerWc - CONT.mmPerWc) <= 1e-12, JSON.stringify(j.facts.container));
  });
  check('E11d 容器包尺度错配：几何按周期数 ÷ π 换算（缩到 1/π）→ stl.size fail「不足外形的 80%」；按 π 倍放大 → 「超出外形」；其余几何项仍 pass，退出 3', () => {
    // 指标与清单孔隙率不在本案核对范围（置空），只看几何
    const small = contPkg({ stl: scaleBuf(stlOf('base'), 1 / Math.PI), prov: { porosityMesh: undefined }, metrics: null });
    const js = expectZip(save('容器包 缩小到 π 分之一', buildStoredZip(membersOf(small))), 3, [['zip.container_trace', 'pass'], ['stl.size', 'fail', /不足外形的 80%/], ['stl.topology', 'pass']]);
    assert.deepEqual(failsOf(js), ['stl.size']);
    const big = contPkg({ stl: scaleBuf(stlOf('base'), Math.PI), prov: { porosityMesh: undefined }, metrics: null });
    const jb = expectZip(save('容器包 放大 π 倍', buildStoredZip(membersOf(big))), 3, [['stl.size', 'fail', /超出外形 .*——尺度错配/]]);
    assert.deepEqual(failsOf(jb), ['stl.size']);
  });
  check('E11e 容器包清单字段不实 / 追溯不全：外形与 wc 域全宽矛盾、mm/wc 错、单胞错、指纹格式错、设计文件未声明容器不在包内、清单孔隙率不实 → 对应项 fail，退出 3', () => {
    // [名称, 包, 期望的失败项（有序）, [[检查 ID, 原因正则], …]]
    const cases = [
      ['外形与域宽矛盾', contPkg({ container: { ...CONT, extentsMm: [2, 2, 3] } }), ['zip.container_trace', 'stl.size'], [['zip.container_trace', /最长轴 3\.0+ mm ≠ 0\.95 × wc 域全宽/], ['stl.size', /不足外形的 80%/]]],
      ['mmPerWc 错', contPkg({ size: { ...CONT_SIZE, mmPerWc: 1 } }), ['zip.container_trace'], [['zip.container_trace', /mmPerWc ≠ wc 域全宽 ÷ 2π/]]],
      ['单胞与域宽矛盾', contPkg({ size: { ...CONT_SIZE, cellSizeMm: 1 } }), ['zip.container_trace'], [['zip.container_trace', /cellSizeMm ≠ wc 域全宽 ÷ 周期/]]],
      ['指纹格式错', contPkg({ container: { ...CONT, fingerprint: 'abc' } }), ['zip.container_trace'], [['zip.container_trace', /fingerprint 不是 16 位十六进制/]]],
      ['设计未声明', contPkg({ designPatch: { notCaptured: [] } }), ['zip.container_trace'], [['zip.container_trace', /design\.json 未声明容器原文件/]]],
      ['清单孔隙率不实', contPkg({ prov: { porosityMesh: 0.05 } }), ['stl.porosity_manifest'], [['stl.porosity_manifest', /分母口径或几何不一致/]]],
    ];
    for (const [name, p, failIds, want] of cases) {
      const j = expectZip(save(`容器包 ${name}`, buildStoredZip(membersOf(p))), 3, want.map(([id, re]) => [id, 'fail', re]));
      assert.deepEqual(failsOf(j), failIds, `${name}：失败项应精确为 ${failIds.join(',')}（实得 ${j.checks.filter((c) => c.status === 'fail').map((c) => `${c.id}：${c.reason}`).join(' | ')}）`);
    }
  });
  check('E12 读取预算：清单声明 5 MiB 非网格成员 / manifest.json 自身超 4 MiB → budget unsupported，退出 4（分配前拒绝，不误判为坏 JSON）', () => {
    const big = Buffer.alloc(5 * 2 ** 20);
    const manifest = JSON.parse(JSON.stringify(base.manifest));
    manifest.files.push({ name: 'big.bin', bytes: big.length, sha256_16: sha16(big) });
    const m = membersOf(base, manifest);
    const j = expectZip(save('超预算', buildStoredZip([m[0], m[1], { name: 'big.bin', data: big }, m[2]])), 4, [['budget', 'unsupported', /big\.bin.*超过上限/]]);
    assert.equal(j.checks.length, 1);
    const fat = membersOf(base, JSON.parse(JSON.stringify(base.manifest)));
    fat[2] = { name: 'manifest.json', data: Buffer.concat([Buffer.from(JSON.stringify(base.manifest)), Buffer.alloc(5 * 2 ** 20, 0x20)]) };
    expectZip(save('清单超预算', buildStoredZip(fat)), 4, [['budget', 'unsupported', /manifest\.json.*超过上限/]]);
  });
  check('E13 中文与空格路径 + 连续两遍：--zip 结果除耗时外一致，文本摘要含读回事实，输入目录内容不变', () => {
    const snap = () => Object.fromEntries(readdirSync(S6).sort().map((n) => [n, sha16(readFileSync(path.join(S6, n)))]));
    const before = snap();
    const a = zipTool(good, ['--json']), b = zipTool(good, ['--json']);
    const strip = (j) => { const { elapsedMs, ...rest } = j; void elapsedMs; return JSON.stringify(rest); };
    assert.equal(strip(a.json), strip(b.json));
    const ta = zipTool(good).stdout.replace(/耗时 [\d.]+ s/, '耗时 X s'), tb = zipTool(good).stdout.replace(/耗时 [\d.]+ s/, '耗时 X s');
    assert.equal(ta, tb);
    assert.ok(/输入类型：Web 交付包/.test(ta) && /清单总宽/.test(ta) && /隐含孔隙率/.test(ta) && /交付包不含 INP/.test(ta), '文本摘要应含设计/尺寸/指标读回事实');
    assert.deepEqual(snap(), before, '输入目录被改动');
  });
  check('E14 --zip 入口为目录 / 不存在 / 缺路径 → 退出 2 且 stdout 无对象；ZIP 预算对真实包规模（3 成员 / 清单 1.5 KiB）留有余量', () => {
    for (const args of [['--zip', S6], ['--zip', path.join(S6, 'nope.zip')], ['--zip']]) {
      const r = tool(args, work);
      assert.equal(r.status, 2, `${args.join(' ')} 应退出 2（实得 ${r.status}）`);
      assert.equal(r.json, null, '调用错误不得在 stdout 输出对象');
    }
    assert.ok(ZIP_LIMITS.maxEntries >= 10 * 3 && ZIP_LIMITS.maxSmallMemberBytes >= 100 * 1536, JSON.stringify(ZIP_LIMITS));
  });
  check('E15 STRUT-1 桁架族交付包（strutoctet & strutbcc）：焊接后顶点紧缩无孤儿，check-delivery --zip 退出 0 且 stl.mesh_hash pass', () => {
    for (const ty of ['strutoctet', 'strutbcc']) {
      const stlPath = path.join(S6, `${ty}-k3-R48.stl`);
      const mr = run(CLI, ['mesh', '--type', ty, '--porosity', '0.7', '--periods', '3', '--resolution', '48', '--out', stlPath, '--json'], S6);
      assert.equal(mr.status, 0, `${ty} CLI mesh 应退出 0：${mr.stderr}`);
      const stlBuf = readFileSync(stlPath);
      const memVerts = mr.json.vertCount;
      assert.ok(Number.isInteger(memVerts) && memVerts > 0, `缺少 vertCount: ${JSON.stringify(mr.json)}`);
      const p = packageParts({ type: ty, pct: 70, periods: 3, stl: stlBuf, prov: { resolution: 48, meshHash: `strut-${memVerts}` } });
      const j = expectZip(save(`桁架包-${ty}`, buildStoredZip(membersOf(p))), 0, [['stl.mesh_hash', 'pass'], ['stl.topology', 'pass'], ['stl.degenerate', 'pass'], ['zip.metrics_claim', 'pass']]);
      assert.equal(j.facts.stl.vertexCount, memVerts, `${ty}: STL 重建顶点 ${j.facts.stl.vertexCount} ≠ 内存顶点 ${memVerts}`);
    }
  });
  check('E16 C1 圆柱容器短边焊接解锁交付包（diamond k1 p60 R48 & gyroid k2 p80 R64）：CLI 水密导出 + check-delivery --zip 退出 0', () => {
    for (const [ty, pct, k, R] of [['diamond', 60, 1, 48], ['gyroid', 80, 2, 64]]) {
      const stlPath = path.join(S6, `cyl-${ty}-k${k}-R${R}.stl`);
      const mr = run(CLI, ['mesh', '--type', ty, '--porosity', String(pct / 100), '--periods', String(k), '--resolution', String(R), '--container', 'cylinder', '--out', stlPath, '--json'], S6);
      assert.equal(mr.status, 0, `${ty} 圆柱 CLI mesh 应退出 0：${mr.stderr}`);
      const stlBuf = readFileSync(stlPath);
      const memVerts = mr.json.vertCount;
      const env = (Math.PI * k ** 3) / 4;
      const p = packageParts({ type: ty, pct, periods: k, stl: stlBuf, envelope: env, state: { containerShape: 'cylinder' }, prov: { containerShape: 'cylinder', resolution: R, meshHash: `cyl-${memVerts}` } });
      const j = expectZip(save(`圆柱C1-${ty}`, buildStoredZip(membersOf(p))), 0, [['stl.mesh_hash', 'pass'], ['stl.topology', 'pass'], ['stl.cross_section', 'pass'], ['stl.porosity_manifest', 'pass'], ['zip.metrics_claim', 'pass']]);
      assert.equal(j.facts.stl.vertexCount, memVerts, `${ty}: STL 重建顶点 ${j.facts.stl.vertexCount} ≠ 内存顶点 ${memVerts}`);
    }
  });
}

// ══ 汇总 ══
console.log(`\nCHECK-DELIVERY ${pass} PASS / ${failures.length} FAIL`);
if (failures.length) { for (const f of failures) console.error('  ✗ ' + f); process.exitCode = 1; }
